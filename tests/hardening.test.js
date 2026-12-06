const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnv } = require('./helpers/gasMock');

function setupReadyEnv(extraOpts = {}) {
  const env = createGasEnv(extraOpts);
  const { ctx } = env;
  ctx.ConfigManager.saveConfig({
    enabled: true,
    checkIntervalHours: 1,
    language: 'zh-CN',
    api: {
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      useJsonMode: true
    }
  });
  ctx.Security.setPrimaryApiKey('sk-hardening-1234567890', 'https://api.openai.com/v1');
  ctx.ConfigManager.recordAiDataConsent(true, 'api.openai.com');
  const plan = ctx.LabelManager.buildInitializationPlan('default', 'zh', 'zh-CN');
  ctx.LabelManager.applyInitializationPlan(plan, 'ALL', []);
  ctx.Scheduler.initializeBaseline();
  return env;
}

test('H1: History API pagination does NOT advance historyId while nextPageToken remains; commits only after final page', () => {
  const env = setupReadyEnv({ profileHistoryId: '1000' });
  const ordersLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'orders');

  env.makeMessage({ id: 'p1_m1', subject: 'Order 1', bodyText: 'Order 1 shipped' });
  env.makeMessage({ id: 'p2_m2', subject: 'Order 2', bodyText: 'Order 2 shipped' });

  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [ordersLabel.gmailLabelId],
        priority: 'normal',
        requires_action: false,
        requires_reply: false,
        requires_attention: false,
        uncertain: false,
        reason: '订单物流'
      }) } }],
      usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 }
    }
  });

  // Simulate 2-page history response with maxHistoryPages=1 so Run 1 stops after page 1
  env.state.historyListHandler = (opts) => {
    if (!opts.pageToken) {
      return {
        historyId: '2000',
        nextPageToken: 'tok_page_2',
        history: [{ messagesAdded: [{ message: { id: 'p1_m1' } }] }]
      };
    }
    assert.equal(opts.pageToken, 'tok_page_2');
    return {
      historyId: '2000',
      history: [{ messagesAdded: [{ message: { id: 'p2_m2' } }] }]
    };
  };

  // Run 1: fetches page 1 ONLY -> MUST NOT commit historyId=2000 yet!
  const run1 = env.ctx.Scheduler.runScheduledCheck({ maxHistoryPages: 1 });
  assert.equal(env.ctx.StateManager.getLastHistoryId(), '1000');
  assert.equal(env.ctx.StateManager.getHistoryResumeState().nextPageToken, 'tok_page_2');
  assert.equal(run1.classified, 1);

  // Run 2: resumes from tok_page_2, completes pagination -> NOW commits historyId=2000!
  const run2 = env.ctx.Scheduler.runScheduledCheck({ maxHistoryPages: 1 });
  assert.equal(env.ctx.StateManager.getLastHistoryId(), '2000');
  assert.equal(env.ctx.StateManager.getHistoryResumeState(), null);
  assert.equal(run2.classified, 1);
  assert.ok(env.state.messages.p1_m1.labelIds.includes(ordersLabel.gmailLabelId));
  assert.ok(env.state.messages.p2_m2.labelIds.includes(ordersLabel.gmailLabelId));
});

test('H2: Pending queue backpressure NEVER silently drops older emails and holds historyId uncommitted', () => {
  const env = setupReadyEnv({ profileHistoryId: '1000' });
  // Pre-fill 2 pending messages, set maxPendingItems=2 so incoming msg triggers backpressure
  env.ctx.StateManager.enqueuePendingMessages(['old_a', 'old_b'], Date.now(), { maxItems: 2 });
  env.makeMessage({ id: 'old_a', subject: 'A', bodyText: 'text A', labelIds: ['INBOX', 'UNREAD'] });
  env.makeMessage({ id: 'old_b', subject: 'B', bodyText: 'text B', labelIds: ['INBOX', 'UNREAD'] });
  env.makeMessage({ id: 'new_c', subject: 'C', bodyText: 'text C', labelIds: ['INBOX', 'UNREAD'] });

  env.state.historyListHandler = () => ({
    historyId: '3000',
    history: [{ messagesAdded: [{ message: { id: 'new_c' } }] }]
  });

  // Pause via tiny time budget so we inspect queue + cursor right after ingestion
  env.ctx.Scheduler.runScheduledCheck({ maxPendingItems: 2, maxDurationMs: -1 });
  const queueIds = env.ctx.StateManager.getPendingQueue().map((x) => x.messageId);
  assert.deepEqual(Array.from(queueIds), ['old_a', 'old_b']); // Older emails were NOT dropped!
  assert.equal(env.ctx.StateManager.getLastHistoryId(), '1000'); // Cursor was NOT advanced!
});

test('H3: Recovery on token_budget_exceeded, auth_error 401, and unexpected exception preserves unprocessed messages', () => {
  const env = setupReadyEnv();
  env.makeMessage({ id: 'm_budget', subject: 'News', bodyText: 'Weekly news', labelIds: ['INBOX', 'UNREAD'] });
  env.makeMessage({ id: 'm_auth', subject: 'Order', bodyText: 'Order shipped', labelIds: ['INBOX', 'UNREAD'] });

  // 1) Token budget exceeded -> defers to next day in pendingQueue, 0 AI calls
  env.ctx.ConfigManager.saveConfig({ dailyTokenBudget: 100 });
  env.ctx.UsageManager.recordApiUsage({ source: 'exact', promptTokens: 80, completionTokens: 30, totalTokens: 110 });
  env.state.historyRecords = [{ messagesAdded: [{ message: { id: 'm_budget' } }] }];

  const rBudget = env.ctx.runScheduledCheck();
  assert.equal(env.state.urlFetchCalls.length, 0);
  assert.equal(rBudget.deferred, 1);
  const qAfterBudget = env.ctx.StateManager.getPendingQueue();
  assert.equal(qAfterBudget.length, 1);
  assert.equal(qAfterBudget[0].messageId, 'm_budget');
  assert.ok(qAfterBudget[0].notBeforeMs > Date.now());

  // 2) Auth error 401 -> aborts remaining loop and preserves message in pendingQueue for recovery
  env.ctx.ConfigManager.saveConfig({ dailyTokenBudget: 0 });
  env.ctx.StateManager.setPendingQueue([]);
  env.state.urlFetchHandler = () => ({ statusCode: 401, body: 'Invalid API key sk-secret123456789' });
  env.state.historyRecords = [{ messagesAdded: [{ message: { id: 'm_auth' } }] }];

  const rAuth = env.ctx.runScheduledCheck();
  assert.equal(rAuth.errors, 1);
  assert.ok(env.ctx.StateManager.getPendingQueue().some((i) => i.messageId === 'm_auth'));
  assert.equal(env.ctx.ConfigManager.getConfig().apiHealth.lastErrorCode, 'auth_error');
});

test('H4: Strict AI JSON validation forbids auto-read/auto-archive on missing/wrong-type safety fields or unknown labels', () => {
  const env = setupReadyEnv();
  const promoLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions');
  env.ctx.LabelManager.updateLabelSetting(promoLabel.gmailLabelId, { automationLevel: 'auto_archive' });

  // Case A: Missing requires_action & string requires_reply -> MUST force label_only!
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [promoLabel.gmailLabelId],
        priority: 'low',
        requires_reply: 'false', // wrong type!
        requires_attention: false,
        uncertain: false,
        reason: 'promo'
      }) } }]
    }
  });
  env.makeMessage({ id: 'm_schema_bad', subject: 'Sale', bodyText: '20% off today', labelIds: ['INBOX', 'UNREAD'] });
  const resA = env.ctx.Scheduler.processSingleMessage('m_schema_bad');
  assert.equal(resA.appliedLevel, 'label_only');
  assert.deepEqual(Array.from(resA.removeLabelIds), []);
  assert.ok(env.state.messages.m_schema_bad.labelIds.includes('INBOX'));
  assert.ok(env.state.messages.m_schema_bad.labelIds.includes('UNREAD'));

  // Case B: Mixed 1 valid auto_archive label + 1 unknown label -> MUST force label_only!
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [promoLabel.gmailLabelId, 'Label_NON_EXISTENT'],
        priority: 'low',
        requires_action: false,
        requires_reply: false,
        requires_attention: false,
        uncertain: false,
        reason: 'promo'
      }) } }]
    }
  });
  env.makeMessage({ id: 'm_mixed_unknown', subject: 'Deals', bodyText: 'Deals inside', labelIds: ['INBOX', 'UNREAD'] });
  const resB = env.ctx.Scheduler.processSingleMessage('m_mixed_unknown');
  assert.equal(resB.appliedLevel, 'label_only');
  assert.deepEqual(Array.from(resB.removeLabelIds), []);
  assert.ok(env.state.messages.m_mixed_unknown.labelIds.includes(promoLabel.gmailLabelId));
  assert.ok(!env.state.messages.m_mixed_unknown.labelIds.includes('Label_NON_EXISTENT'));
});

test('H5: Interactive Check Now enforces interactive message/time cap distinct from trigger budget', () => {
  const env = setupReadyEnv();
  assert.equal(env.ctx.Scheduler.INTERACTIVE_MAX_DURATION_MS, 18000);
  assert.equal(env.ctx.Scheduler.TRIGGER_MAX_DURATION_MS, 240000);

  const ids = [];
  for (let i = 1; i <= 8; i++) {
    const id = 'interactive_' + i;
    ids.push({ message: { id } });
    env.makeMessage({ id, subject: 'Promo ' + i, bodyText: 'Discount offer ' + i });
  }
  env.state.historyRecords = [{ messagesAdded: ids }];

  const res = env.ctx.Scheduler.runScheduledCheck({ manualTrigger: true });
  assert.equal(res.checked, env.ctx.Scheduler.INTERACTIVE_MAX_MESSAGES); // Capped at 5 for sidebar responsiveness!
  assert.equal(env.ctx.StateManager.getPendingQueue().length, 3); // Remaining 3 preserved safely!
});

test('H6: Historical batch early exit mid-page preserves unprocessed page IDs in pendingBatchIds', () => {
  const env = setupReadyEnv();
  const promoLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions');
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [promoLabel.gmailLabelId],
        priority: 'low',
        requires_action: false,
        requires_reply: false,
        requires_attention: false,
        uncertain: false,
        reason: 'promo'
      }) } }]
    }
  });

  env.makeMessage({ id: 'b1', subject: 'S1', bodyText: 'B1' });
  env.makeMessage({ id: 'b2', subject: 'S2', bodyText: 'B2' });
  env.makeMessage({ id: 'b3', subject: 'S3', bodyText: 'B3' });

  // Simulate immediate timeout on first step after fetching page of 3 items -> 0 processed, ALL 3 kept in pendingBatchIds!
  const s1 = env.ctx.Scheduler.startBatchJob(
    { timeRange: '7d', maxCount: 3, batchSize: 3, dryRun: false },
    { maxDurationMs: -1 }
  );
  assert.equal(s1.status, 'running');
  assert.equal(s1.processed, 0);
  assert.deepEqual(Array.from(s1.pendingBatchIds), ['b1', 'b2', 'b3']);

  // Next step with normal time budget processes all 3 without skipping a single message!
  const s2 = env.ctx.Scheduler.runNextBatchStep();
  assert.equal(s2.status, 'completed');
  assert.equal(s2.processed, 3);
  assert.equal(s2.classified, 3);
  assert.deepEqual(Array.from(s2.pendingBatchIds), []);
});

test('H7: Unified user lock protects manual classify, scheduled check, and batch steps', () => {
  const env = setupReadyEnv();
  env.makeMessage({ id: 'lock_m1', subject: 'Hello', bodyText: 'Body' });
  env.setLocked(true);

  const manualRes = env.ctx.Scheduler.processSingleMessage('lock_m1', { isManual: true });
  assert.equal(manualRes.status, 'locked');
  assert.equal(env.state.urlFetchCalls.length, 0);

  const schedRes = env.ctx.runScheduledCheck();
  assert.equal(schedRes.status, 'locked');
});

test('H8: API Key host binding prevents sending old provider key when Base URL domain changes', () => {
  const env = setupReadyEnv();
  // Key is bound to api.openai.com. Now user/import changes baseUrl to api.deepseek.com WITHOUT re-entering key!
  env.ctx.ConfigManager.importSafeConfig({
    api: { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }
  });

  const testRes = env.ctx.AIService.testConnection();
  assert.equal(testRes.ok, false);
  assert.equal(testRes.code, 'api_key_host_mismatch');
  assert.equal(env.state.urlFetchCalls.length, 0); // Key was NEVER transmitted to deepseek!

  // After user explicitly re-confirms API Key for new domain -> succeeds!
  env.ctx.Security.setPrimaryApiKey('sk-deepseek-confirmed-9999', 'https://api.deepseek.com/v1');
  const testRes2 = env.ctx.AIService.testConnection();
  assert.equal(testRes2.ok, true);
  assert.equal(env.state.urlFetchCalls.length, 1);
});

test('H9: Unverified HTTP redirects are blocked (followRedirects:false), bad URLs rejected, logs redacted', () => {
  const env = setupReadyEnv();
  let capturedOpts = null;
  env.state.urlFetchHandler = (_url, opts) => {
    capturedOpts = opts;
    return { statusCode: 302, body: 'Redirecting to https://other.example.com' };
  };

  const res = env.ctx.AIService.testConnection();
  assert.equal(capturedOpts.followRedirects, false);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'redirect_blocked');

  // Strict URL checks
  assert.throws(() => env.ctx.Security.assertHttpsUrl('https://user:pass@api.openai.com/v1'));
  assert.throws(() => env.ctx.Security.assertHttpsUrl('https://100.64.0.1/v1'));
  assert.throws(() => env.ctx.Security.assertHttpsUrl('https://[fe80::1]/v1'));
  assert.throws(() => env.ctx.Security.assertHttpsUrl('https://service.local/v1'));

  // Expanded log sanitization
  const sanitized = env.ctx.AppLogger.sanitizeText(
    'Failed Bearer tok123 gsk_abc123456789 sk-or-v1-abcdef123456 ?api_key=secret999&token=xyz789'
  );
  assert.equal(sanitized.includes('tok123'), false);
  assert.equal(sanitized.includes('gsk_abc123456789'), false);
  assert.equal(sanitized.includes('sk-or-v1-abcdef123456'), false);
  assert.equal(sanitized.includes('secret999'), false);
  assert.equal(sanitized.includes('xyz789'), false);
});

test('H10: Explicit third-party AI data consent blocks AI upload until accepted (local OTP still works)', () => {
  const env = setupReadyEnv();
  env.ctx.ConfigManager.recordAiDataConsent(false, '');

  env.makeMessage({ id: 'm_need_consent', subject: 'Newsletter', bodyText: 'Tech digest' });
  const r1 = env.ctx.Scheduler.processSingleMessage('m_need_consent');
  assert.equal(r1.status, 'error');
  assert.equal(r1.errorCode, 'consent_required');
  assert.equal(env.state.urlFetchCalls.length, 0);

  // Local sensitive OTP mail does not upload to third-party AI so it still classifies locally
  env.makeMessage({ id: 'm_otp_no_consent', subject: '您的验证码 123456', bodyText: '验证码 123456，5分钟内有效' });
  const r2 = env.ctx.Scheduler.processSingleMessage('m_otp_no_consent');
  assert.equal(r2.status, 'classified');
  assert.equal(r2.source, 'local_sensitive_rule');
  assert.equal(env.state.urlFetchCalls.length, 0);
});

test('H11: Stop automation, clear keys, reset config, and wipe all plugin data leave 0 triggers & 0 ALK_* props', () => {
  const env = setupReadyEnv();
  env.ctx.Scheduler.syncTrigger(true, 1);
  assert.equal(env.triggers.length, 1);

  // Stop automation
  env.ctx.Scheduler.stopAutomationAndDeleteTriggers();
  assert.equal(env.triggers.length, 0);
  assert.equal(env.ctx.ConfigManager.getConfig().enabled, false);

  // Danger confirmation required in UI action
  const denied = env.ctx.onWipeAllDataAction({ formInput: { confirmDanger: 'false' } });
  assert.ok(env.ctx.Security.hasPrimaryApiKey()); // Not wiped without confirmation!
  assert.ok(denied.notification.text.length > 0);

  // Confirmed wipe
  env.ctx.onWipeAllDataAction({ formInput: { confirmDanger: 'true' } });
  assert.equal(env.triggers.length, 0);
  assert.equal(env.ctx.Security.hasPrimaryApiKey(), false);
  const remainingAlkKeys = Object.keys(env.userPropsStore).filter((k) => k.startsWith('ALK_'));
  assert.deepEqual(remainingAlkKeys, []);
});

test('H12: Dry-run mode NEVER creates Gmail labels (even with addNeedsReviewLabel=true) or modifies Gmail', () => {
  const env = setupReadyEnv();
  env.ctx.ConfigManager.saveConfig({ addNeedsReviewLabel: true, dryRun: false });
  const createsBefore = env.state.labelCreateCalls.length;

  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [],
        priority: 'normal',
        requires_action: false,
        requires_reply: false,
        requires_attention: true,
        uncertain: true,
        reason: 'Cannot determine'
      }) } }]
    }
  });

  env.makeMessage({ id: 'm_dry_uncertain', subject: 'Ambiguous', bodyText: 'See attached note' });

  // Interactive Dry-Run preview (opts.dryRun=true while config.dryRun=false)
  const res = env.ctx.Scheduler.processSingleMessage('m_dry_uncertain', { isManual: true, dryRun: true });
  assert.equal(res.dryRun, true);
  assert.equal(env.state.labelCreateCalls.length, createsBefore); // ZERO labels created!
  assert.equal(env.state.modifyCalls.length, 0); // ZERO Gmail modifications!
});

test('H13: Gmail official label colors & per-category distinct icons work cleanly', () => {
  const env = setupReadyEnv();
  const cfg = env.ctx.ConfigManager.getConfig();
  const finance = cfg.labels.find((l) => l.key === 'finance');
  const security = cfg.labels.find((l) => l.key === 'security');

  // Default labels created with official Gmail palette colors
  assert.equal(finance.colorBg, '#16a766');
  assert.equal(security.colorBg, '#fb4c2f');

  // Changing label color via detail action updates Gmail label color
  env.ctx.onSaveLabelDetailAction({
    parameters: { gmailLabelId: finance.gmailLabelId },
    formInput: { label_enabled: 'true', description: 'Billing', automationLevel: 'label_only', colorPresetId: 'purple' }
  });
  const liveFinance = env.state.labels.find((l) => l.id === finance.gmailLabelId);
  assert.equal(liveFinance.color.backgroundColor, '#a479e2');

  // One-click apply recommended colors restores default curated colors
  const applied = env.ctx.LabelManager.applyRecommendedColorsToDefaults();
  assert.equal(applied.updatedCount, 10);
  assert.equal(liveFinance.color.backgroundColor, '#16a766');

  // Distinct icons per semantic category in sidebar UI
  assert.equal(env.ctx.UITheme.labelIcon(finance).icon, 'DOLLAR');
  assert.equal(env.ctx.UITheme.labelIcon(security).icon, 'MEMBERSHIP');
  assert.equal(env.ctx.UITheme.labelIcon({ key: 'orders' }).icon, 'STORE');
  assert.equal(env.ctx.UITheme.labelIcon({ key: 'promotions' }).icon, 'OFFER');
  assert.equal(env.ctx.UITheme.labelIcon({ key: 'custom_1' }).icon, 'STAR');

  // Verify syncLabelsWithGmail fetches real colors via labels.get even though labels.list omits color,
  // and recognizes previously added labels (even with emoji prefix!)
  liveFinance.name = '💰 财务账单';
  liveFinance.color = { backgroundColor: '#fad165', textColor: '#000000' };
  const syncRes = env.ctx.LabelManager.syncLabelsWithGmail();
  assert.equal(syncRes.renamedCount, 1);
  assert.equal(syncRes.colorSyncedCount, 1);
  const syncedFinance = env.ctx.ConfigManager.getConfig().labels.find((l) => l.gmailLabelId === finance.gmailLabelId);
  assert.equal(syncedFinance.name, '💰 财务账单');
  assert.equal(syncedFinance.colorBg, '#fad165');
  assert.equal(syncedFinance.key, 'finance');

  // Custom labels created without explicit colorPresetId automatically get an official Gmail color
  env.ctx.LabelManager.addCustomLabel('项目/核心客户', 'VIP clients', 'label_only');
  const customCfg = env.ctx.ConfigManager.getConfig().labels.find((l) => l.name === '项目/核心客户');
  assert.ok(customCfg && /^#[0-9a-f]{6}$/i.test(customCfg.colorBg), 'Custom label must get default Gmail color');
  const liveCustom = env.state.labels.find((l) => l.id === customCfg.gmailLabelId);
  assert.equal(liveCustom.color.backgroundColor, customCfg.colorBg);

  // Mapped existing uncolored labels & existing-mode labels automatically receive colors on init & sync
  const env2 = createGasEnv({
    userLocale: 'zh-CN',
    labels: [
      { id: 'INBOX', name: 'INBOX', type: 'system' },
      { id: 'UNREAD', name: 'UNREAD', type: 'system' },
      { id: 'Label_old_fin', name: '财务账单', type: 'user' },
      { id: 'Label_old_work', name: '工作/重要项目', type: 'user' }
    ]
  });
  const hybridPlan = env2.ctx.LabelManager.buildInitializationPlan('hybrid', 'zh', 'zh-CN');
  env2.ctx.LabelManager.applyInitializationPlan(hybridPlan, 'ALL', ['Label_old_work']);
  const mappedFin = env2.ctx.ConfigManager.getConfig().labels.find((l) => l.gmailLabelId === 'Label_old_fin');
  const mappedWork = env2.ctx.ConfigManager.getConfig().labels.find((l) => l.gmailLabelId === 'Label_old_work');
  assert.equal(mappedFin.name, '💳 财务');
  assert.equal(mappedFin.colorBg, '#16a766');
  assert.ok(/^#[0-9a-f]{6}$/i.test(mappedWork.colorBg));

  // Creating custom label via UI action prepends chosen icon (including nested label leaf!)
  env2.ctx.onCreateCustomLabelAction({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: {
      iconPresetId: 'work',
      newLabelName: '客户/报价单',
      newLabelDesc: 'Client quotes',
      automationLevel: 'label_only',
      colorPresetId: 'teal'
    }
  });
  const createdWithIcon = env2.ctx.ConfigManager.getConfig().labels.find((l) => l.name === '客户/💼 报价单');
  assert.ok(createdWithIcon && createdWithIcon.colorBg === '#2da2bb');

  // Uncolored existing label enabled later gets auto-colored during syncLabelsWithGmail
  const liveWork = env2.state.labels.find((l) => l.id === 'Label_old_work');
  delete liveWork.color;
  env2.ctx.LabelManager.updateLabelSetting('Label_old_work', { colorBg: '', colorText: '', colorExplicitNone: false });
  env2.ctx.LabelManager.syncLabelsWithGmail();
  assert.ok(liveWork.color && /^#[0-9a-f]{6}$/i.test(liveWork.color.backgroundColor));

  // Explicit 'none' choice is respected and NOT overridden by sync
  env2.ctx.LabelManager.applyColorPresetToLabel('Label_old_work', 'none');
  env2.ctx.LabelManager.syncLabelsWithGmail();
  assert.equal(liveWork.color, undefined);

  // Optional label icons toggle: turning OFF restores built-in defaults to plain text, turning ON restores icons
  env2.ctx.onToggleLabelIconsAction({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: { labelIconsEnabled: 'false' }
  });
  const finPlain = env2.ctx.ConfigManager.getConfig().labels.find((l) => l.gmailLabelId === 'Label_old_fin');
  assert.equal(finPlain.name, '财务');
  assert.equal(env2.ctx.ConfigManager.getConfig().labelIconsEnabled, false);

  env2.ctx.onToggleLabelIconsAction({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: { labelIconsEnabled: 'true' }
  });
  const finIconAgain = env2.ctx.ConfigManager.getConfig().labels.find((l) => l.gmailLabelId === 'Label_old_fin');
  assert.equal(finIconAgain.name, '💳 财务');
  assert.equal(env2.ctx.ConfigManager.getConfig().labelIconsEnabled, true);

  // Editing an existing custom label: add icon, swap icon, rename, and remove icon cleanly
  env2.ctx.onSaveLabelDetailAction({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { gmailLabelId: 'Label_old_work', filter: 'all', page: '0' },
    formInput: {
      label_enabled: 'true',
      iconPresetId: 'project',
      labelName: '工作/重要项目',
      description: 'Key projects',
      automationLevel: 'label_only',
      colorPresetId: 'keep'
    }
  });
  assert.equal(env2.state.labels.find((l) => l.id === 'Label_old_work').name, '工作/🚀 重要项目');

  env2.ctx.onSaveLabelDetailAction({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { gmailLabelId: 'Label_old_work', filter: 'all', page: '0' },
    formInput: {
      label_enabled: 'true',
      iconPresetId: 'none',
      labelName: '工作/核心项目',
      description: 'Core projects',
      automationLevel: 'label_only',
      colorPresetId: 'keep'
    }
  });
  assert.equal(env2.state.labels.find((l) => l.id === 'Label_old_work').name, '工作/核心项目');
});

test('H14: Gmail category filter skips Promotions/Social by default while preserving Updates (Cloudflare/bills in Primary), and cleans up JSON/log UX', () => {
  const env = setupReadyEnv();
  const financeLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'finance');
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: '<think>Analyzing Cloudflare pricing notice...</think>\n' + JSON.stringify({
        label_ids: [financeLabel.gmailLabelId],
        priority: 'normal',
        requires_action: false,
        requires_reply: false,
        requires_attention: false,
        uncertain: false,
        reason: 'Cloudflare pricing update'
      }) } }]
    }
  });

  // Default state: onlyPrimaryCategory=true, all 4 Gmail native category tabs checked by default
  assert.equal(env.ctx.ConfigManager.getConfig().onlyPrimaryCategory, true);
  assert.deepEqual(
    Array.from(env.ctx.ConfigManager.getConfig().enabledGmailCategoryTabs),
    ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS']
  );

  // Batch query excludes Promotions/Social/Forums by default, while KEEPING Updates (since Gmail shows many Updates in Primary!)
  const q = env.ctx.Scheduler.buildBatchQuery({ timeRange: '7d', customQuery: 'in:inbox' });
  assert.ok(q.includes('-category:promotions'));
  assert.ok(q.includes('-category:social'));
  assert.ok(!q.includes('-category:updates'));
  assert.ok(q.includes('-category:forums'));

  // 1. Promotions email -> skipped by default with ZERO AI calls
  env.makeMessage({
    id: 'm_promo_tab',
    subject: '50% off sale',
    bodyText: 'Big promo',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PROMOTIONS']
  });
  const promoRes = env.ctx.Scheduler.processSingleMessage('m_promo_tab');
  assert.equal(promoRes.status, 'skipped');
  assert.equal(promoRes.reason, 'skipped_category_promotions');
  assert.equal(env.state.urlFetchCalls.length, 0);

  // 2. CATEGORY_UPDATES email (e.g. Cloudflare/bills shown in Primary) is NOT skipped by default!
  env.makeMessage({
    id: 'm_cloudflare_updates',
    from: 'Cloudflare <noreply@cloudflare.com>',
    subject: '[通知] Cloudflare Observability 定价变更',
    bodyText: 'Pricing update effective Dec 1',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_UPDATES']
  });
  const cfRes = env.ctx.Scheduler.processSingleMessage('m_cloudflare_updates');
  assert.equal(cfRes.status, 'classified');
  assert.equal(env.state.urlFetchCalls.length, 1);

  // Only when user explicitly opts in via skipUpdatesCategory=true does CATEGORY_UPDATES auto-skip
  env.ctx.ConfigManager.saveConfig({ skipUpdatesCategory: true });
  env.makeMessage({
    id: 'm_updates_opt_in_skip',
    subject: 'Routine update',
    bodyText: 'Status notice',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_UPDATES']
  });
  const skipUpdRes = env.ctx.Scheduler.processSingleMessage('m_updates_opt_in_skip');
  assert.equal(skipUpdRes.status, 'skipped');
  assert.equal(skipUpdRes.reason, 'skipped_category_updates');
  assert.equal(env.state.urlFetchCalls.length, 1);
  env.ctx.ConfigManager.saveConfig({ skipUpdatesCategory: false });

  // 3. Manual classify on Promotions email still works when user explicitly triggers it
  const manualPromo = env.ctx.Scheduler.processSingleMessage('m_promo_tab', { isManual: true });
  assert.equal(manualPromo.status, 'classified');
  assert.equal(env.state.urlFetchCalls.length, 2);

  // 4. Turning onlyPrimaryCategory OFF allows Promotions emails to be auto-classified too
  env.ctx.ConfigManager.saveConfig({ onlyPrimaryCategory: false });
  env.makeMessage({
    id: 'm_promo_allowed',
    subject: 'Flash sale 70% off',
    bodyText: 'Coupon inside',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PROMOTIONS']
  });
  const allowedRes = env.ctx.Scheduler.processSingleMessage('m_promo_allowed');
  assert.equal(allowedRes.status, 'classified');
  assert.equal(env.state.urlFetchCalls.length, 3);

  // 6. No raw internal slugs in UI & spam skips filtered out of Home recent activity
  assert.ok(!env.ctx.I18n.formatSkipReason('schema_guard_label_only', 'zh-CN').includes('schema_guard'));
  env.ctx.AppLogger.info('message_skipped', { skipReason: 'skipped_spam' });
  const homeCard = env.ctx.HomeUI.buildHomeCard('zh-CN');
  const recentWidgets = homeCard.sections[3].widgets;
  assert.ok(!recentWidgets.some((w) => w.text && w.text.includes('垃圾邮件跳过')));
});

test('H15: Stale maxTokens=300 auto-migrates to >=2048 and finish_reason=length auto-retries with 4096 tokens', () => {
  const env = setupReadyEnv();
  const financeLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'finance');

  // Simulate legacy v0.1/v0.2 saved UserProperties with maxTokens: 300
  const rawCfg = env.ctx.ConfigManager.getConfig();
  rawCfg.api.maxTokens = 300;
  env.ctx.StateManager.writeChunkedJson('ALK_CONFIG_V1', rawCfg);
  assert.equal(env.ctx.ConfigManager.getConfig().api.maxTokens, 2048);

  // First call hits finish_reason='length' with truncated JSON; automatic 1-shot retry with 4096 succeeds (even with trailing comma!)
  let callNum = 0;
  env.state.urlFetchHandler = (_url, opts) => {
    callNum++;
    const payload = JSON.parse(opts.payload);
    if (callNum === 1) {
      assert.ok(payload.max_tokens >= 2048);
      return {
        statusCode: 200,
        body: {
          choices: [{ finish_reason: 'length', message: { content: '{"label_ids": ["' + financeLabel.gmailLabelId } }]
        }
      };
    }
    assert.equal(payload.max_tokens, 4096);
    return {
      statusCode: 200,
      body: {
        choices: [{
          finish_reason: 'stop',
          message: {
            content: '{"label_ids":["' + financeLabel.gmailLabelId + '"],"priority":"normal","requires_action":false,"requires_reply":false,"requires_attention":false,"uncertain":false,"reason":"Cloudflare 定价通知",}'
          }
        }]
      }
    };
  };

  env.makeMessage({
    id: 'm_cf_truncated',
    from: 'Cloudflare <noreply@cloudflare.com>',
    subject: '[通知] Cloudflare Observability 定价变更',
    bodyText: 'Starting December 1, 2026, Cloudflare Observability will use volume-based pricing...',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
  });

  const res = env.ctx.Scheduler.processSingleMessage('m_cf_truncated');
  assert.equal(callNum, 2);
  assert.equal(res.status, 'classified');
  assert.ok(env.state.messages.m_cf_truncated.labelIds.includes(financeLabel.gmailLabelId));
});

test('H16: MailPreprocessor strips trailing promo/cross-sell blocks & verbose Markdown URLs while preserving main body and deadlines', () => {
  const env = createGasEnv();
  const sampleEmail = [
    '您好，您的订单 #20261201-8899 已发货，承运商：顺丰速运，预计明日送达。',
    '实付金额：¥268.00，点击 [查看物流详情](https://shop.example.com/track/8899?utm_source=email&token=abc1234567890) 跟踪包裹。',
    '',
    '猜你喜欢',
    '热销蓝牙耳机 限时特价 ¥199 立即抢购！',
    '爆款机械键盘 满300减50 全场折扣！',
    '关注我们',
    '扫码下载官方 App 领取 100 元新人优惠券！',
    '© 2026 Example Shop All Rights Reserved.'
  ].join('\n');

  const res = env.ctx.MailPreprocessor.cleanEmailBody(sampleEmail, 3000);
  assert.ok(res.cleanedBody.includes('#20261201-8899'));
  assert.ok(res.cleanedBody.includes('¥268.00'));
  assert.ok(res.cleanedBody.includes('查看物流详情'));
  assert.ok(!res.cleanedBody.includes('shop.example.com'));
  assert.ok(!res.cleanedBody.includes('热销蓝牙耳机'));
  assert.ok(!res.cleanedBody.includes('新人优惠券'));
  assert.ok(!res.cleanedBody.includes('All Rights Reserved'));

  // Head-biased truncation drops trailing ad fluff while extracting any critical due-date line
  const longBody = '您的 12 月云服务账单已生成，订单号 INV-9001。\n' +
    '正常服务说明内容。'.repeat(200) +
    '\n限时促销广告内容'.repeat(200) +
    '\n账单到期提醒：请于 2026-12-20 前完成待支付金额 $45.00。\n' +
    '更多推荐商品买一送一。'.repeat(100);
  const trunc = env.ctx.MailPreprocessor.cleanEmailBody(longBody, 600);
  assert.equal(trunc.wasTruncated, true);
  assert.ok(trunc.cleanedBody.includes('INV-9001'));
  assert.ok(trunc.cleanedBody.includes('2026-12-20'));
  assert.ok(!trunc.cleanedBody.includes('买一送一'));
});

test('H17: One-way Gmail tab fallback skips Promotions/Social (0 tokens), moves missed Primary ads to Promotions, and respects safety guards', () => {
  const env = setupReadyEnv();
  const promoLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions');
  const financeLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'finance');

  // Default: Promotions/Social tabs are skipped BEFORE AI, and promotions label binds to CATEGORY_PROMOTIONS as Primary fallback
  assert.equal(env.ctx.ConfigManager.getConfig().onlyPrimaryCategory, true);
  assert.equal(promoLabel.gmailCategory, 'CATEGORY_PROMOTIONS');
  assert.equal(financeLabel.gmailCategory, '');
  assert.ok(!env.ctx.ConfigManager.ALLOWED_GMAIL_CATEGORIES.includes('CATEGORY_PERSONAL'));

  // 0. Email already placed in Promotions by Gmail -> skipped immediately with ZERO AI calls (saves tokens!)
  env.makeMessage({
    id: 'm_already_in_promo',
    subject: 'Daily Deals 80% OFF',
    bodyText: 'Massive sale!',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PROMOTIONS']
  });
  const skippedPromo = env.ctx.Scheduler.processSingleMessage('m_already_in_promo');
  assert.equal(skippedPromo.status, 'skipped');
  assert.equal(skippedPromo.reason, 'skipped_category_promotions');
  assert.equal(env.state.urlFetchCalls.length, 0);

  // 1. Promotional email slipped into Primary (CATEGORY_PERSONAL) -> gets Promotions label AND moves to CATEGORY_PROMOTIONS!
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [promoLabel.gmailLabelId],
        priority: 'low',
        requires_action: false,
        requires_reply: false,
        requires_attention: false,
        uncertain: false,
        reason: 'Marketing promo email'
      }) } }]
    }
  });
  env.makeMessage({
    id: 'm_missed_promo',
    subject: 'Spring Sale 60% OFF',
    bodyText: 'Limited time discount coupon!',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
  });
  const res1 = env.ctx.Scheduler.processSingleMessage('m_missed_promo');
  assert.equal(res1.status, 'classified');
  assert.equal(res1.appliedGmailCategory, 'CATEGORY_PROMOTIONS');
  assert.ok(env.state.messages.m_missed_promo.labelIds.includes(promoLabel.gmailLabelId));
  assert.ok(env.state.messages.m_missed_promo.labelIds.includes('CATEGORY_PROMOTIONS'));
  assert.ok(!env.state.messages.m_missed_promo.labelIds.includes('CATEGORY_PERSONAL'));

  // 2. Mixed Finance + Promotions email -> conservative rule keeps it in Primary!
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [financeLabel.gmailLabelId, promoLabel.gmailLabelId],
        priority: 'normal',
        requires_action: false,
        requires_reply: false,
        requires_attention: false,
        uncertain: false,
        reason: 'Billing notice with promo'
      }) } }]
    }
  });
  env.makeMessage({
    id: 'm_mixed_fin_promo',
    subject: 'Your receipt + bonus offer',
    bodyText: 'Payment received $15.',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
  });
  const res2 = env.ctx.Scheduler.processSingleMessage('m_mixed_fin_promo');
  assert.equal(res2.appliedGmailCategory, '');
  assert.ok(env.state.messages.m_mixed_fin_promo.labelIds.includes('CATEGORY_PERSONAL'));
  assert.ok(!env.state.messages.m_mixed_fin_promo.labelIds.includes('CATEGORY_PROMOTIONS'));

  // 3. AI fallback catches missed Social & Forums emails in Primary even without dedicated Social/Forums user labels!
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [],
        gmail_category: 'CATEGORY_SOCIAL',
        priority: 'low',
        requires_action: false,
        requires_reply: false,
        requires_attention: false,
        uncertain: false,
        reason: 'Social network like notification'
      }) } }]
    }
  });
  env.makeMessage({
    id: 'm_missed_social',
    subject: 'Alex liked your post',
    bodyText: 'See who reacted to your post on SocialApp.',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
  });
  const resSocial = env.ctx.Scheduler.processSingleMessage('m_missed_social');
  assert.equal(resSocial.appliedGmailCategory, 'CATEGORY_SOCIAL');
  assert.ok(env.state.messages.m_missed_social.labelIds.includes('CATEGORY_SOCIAL'));
  assert.ok(!env.state.messages.m_missed_social.labelIds.includes('CATEGORY_PERSONAL'));

  // Forums fallback: works out of the box (all 4 tabs checked by default!), and stops if user unchecks Forums
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [],
        gmail_category: 'CATEGORY_FORUMS',
        priority: 'low',
        requires_action: false,
        requires_reply: false,
        requires_attention: false,
        uncertain: false,
        reason: 'Mailing list forum thread'
      }) } }]
    }
  });
  env.makeMessage({
    id: 'm_missed_forum',
    subject: '[oss-dev] RFC discussion digest',
    bodyText: 'New replies in mailing list thread.',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
  });
  const resForum = env.ctx.Scheduler.processSingleMessage('m_missed_forum');
  assert.equal(resForum.appliedGmailCategory, 'CATEGORY_FORUMS');
  assert.ok(env.state.messages.m_missed_forum.labelIds.includes('CATEGORY_FORUMS'));
  assert.ok(!env.state.messages.m_missed_forum.labelIds.includes('CATEGORY_PERSONAL'));

  // If user unchecks Forums tab -> missed Primary forum thread stays in Primary
  env.ctx.ConfigManager.saveConfig({
    enabledGmailCategoryTabs: ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL']
  });
  env.makeMessage({
    id: 'm_missed_forum_disabled_tab',
    subject: '[oss-dev] RFC discussion 2',
    bodyText: 'New replies in mailing list thread.',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
  });
  const resForumNotEnabled = env.ctx.Scheduler.processSingleMessage('m_missed_forum_disabled_tab');
  assert.equal(resForumNotEnabled.appliedGmailCategory, '');

  // All 4 Gmail native-tab default labels are bound 1-to-1 with 2-char Chinese names
  const notifLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'notifications');
  const socialLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'social');
  const forumsLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'forums');
  assert.equal(promoLabel.name, '🏷️ 推广');
  assert.equal(notifLabel.name, '🔔 动态');
  assert.equal(notifLabel.gmailCategory, 'CATEGORY_UPDATES');
  assert.equal(socialLabel.name, '👥 社交');
  assert.equal(socialLabel.gmailCategory, 'CATEGORY_SOCIAL');
  assert.equal(forumsLabel.name, '🗨️ 论坛');
  assert.equal(forumsLabel.gmailCategory, 'CATEGORY_FORUMS');

  // 4. User can explicitly unbind Promotions (gmailCategory='') and it stays unbound (even if AI suggests CATEGORY_PROMOTIONS)
  env.ctx.onSaveLabelDetailAction({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { gmailLabelId: promoLabel.gmailLabelId, filter: 'all', page: '0' },
    formInput: {
      label_enabled: 'true',
      description: promoLabel.description,
      automationLevel: 'label_only',
      gmailCategory: '',
      colorPresetId: 'keep'
    }
  });
  assert.equal(env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions').gmailCategory, '');
});

test('H18: Promotions tab move works in batch mode, with promo deadlines/requires_attention, with CATEGORY_UPDATES, and syncs thread', () => {
  const env = setupReadyEnv();
  const promoLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions');
  assert.equal(promoLabel.gmailCategory, 'CATEGORY_PROMOTIONS');

  // 1. Batch mode + promo offer deadline + requires_attention=true + CATEGORY_UPDATES alongside CATEGORY_PERSONAL -> STILL moves to Promotions!
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [promoLabel.gmailLabelId],
        gmail_category: 'CATEGORY_PROMOTIONS',
        priority: 'low',
        requires_action: false,
        requires_reply: false,
        requires_attention: true,
        uncertain: false,
        reason: '双十二限时促销广告'
      }) } }]
    }
  });
  env.makeMessage({
    id: 'm_promo_deadline_1',
    threadId: 'th_promo_1',
    subject: '双十二限时5折优惠',
    bodyText: '全场低至5折，优惠券请于 2026-12-12 前领取，Offer expires on 2026-12-12！',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL', 'CATEGORY_UPDATES']
  });
  env.makeMessage({
    id: 'm_promo_deadline_old',
    threadId: 'th_promo_1',
    subject: '双十二预热',
    bodyText: '预热活动',
    labelIds: ['INBOX', 'CATEGORY_PERSONAL']
  });

  const res = env.ctx.Scheduler.processSingleMessage('m_promo_deadline_1', { isBatch: true });
  assert.equal(res.status, 'classified');
  assert.equal(res.appliedLevel, 'label_only'); // Batch mode still keeps INBOX + UNREAD
  assert.equal(res.appliedGmailCategory, 'CATEGORY_PROMOTIONS');
  assert.ok(env.state.messages.m_promo_deadline_1.labelIds.includes('INBOX'));
  assert.ok(env.state.messages.m_promo_deadline_1.labelIds.includes('UNREAD'));
  assert.ok(env.state.messages.m_promo_deadline_1.labelIds.includes('CATEGORY_PROMOTIONS'));
  assert.ok(!env.state.messages.m_promo_deadline_1.labelIds.includes('CATEGORY_PERSONAL'));
  assert.ok(!env.state.messages.m_promo_deadline_1.labelIds.includes('CATEGORY_UPDATES'));
  // Thread-level category sync moved the whole conversation out of Primary!
  assert.ok(env.state.threadModifyCalls && env.state.threadModifyCalls.length === 1);
  assert.equal(env.state.threadModifyCalls[0].threadId, 'th_promo_1');
  assert.ok(env.state.messages.m_promo_deadline_old.labelIds.includes('CATEGORY_PROMOTIONS'));
  assert.ok(!env.state.messages.m_promo_deadline_old.labelIds.includes('CATEGORY_PERSONAL'));

  // Latest log persists appliedGmailCategory
  const latestLog = env.ctx.AppLogger.getLatestLogForMessage('m_promo_deadline_1');
  assert.equal(latestLog.appliedGmailCategory, 'CATEGORY_PROMOTIONS');

  // 2. Manual classify on a promo email tagged ONLY CATEGORY_UPDATES (without CATEGORY_PERSONAL) -> moves to CATEGORY_PROMOTIONS
  env.makeMessage({
    id: 'm_promo_updates_manual',
    threadId: 'th_promo_2',
    subject: 'Black Friday Flash Sale',
    bodyText: 'Huge discounts all week!',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_UPDATES']
  });
  const manualRes = env.ctx.Scheduler.processSingleMessage('m_promo_updates_manual', { isManual: true });
  assert.equal(manualRes.appliedGmailCategory, 'CATEGORY_PROMOTIONS');
  assert.ok(env.state.messages.m_promo_updates_manual.labelIds.includes('CATEGORY_PROMOTIONS'));
  assert.ok(!env.state.messages.m_promo_updates_manual.labelIds.includes('CATEGORY_UPDATES'));

  // 3. Hard safety guard: payment due / security risk NEVER moves to Promotions even if AI tagged promotions!
  env.makeMessage({
    id: 'm_promo_payment_guard',
    threadId: 'th_promo_3',
    subject: '您的会员账单待支付提醒',
    bodyText: '您的自动续费提醒：账单到期即将扣款，请支付。',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
  });
  const guardedRes = env.ctx.Scheduler.processSingleMessage('m_promo_payment_guard');
  assert.equal(guardedRes.appliedGmailCategory, '');
  assert.ok(env.state.messages.m_promo_payment_guard.labelIds.includes('CATEGORY_PERSONAL'));
  assert.ok(!env.state.messages.m_promo_payment_guard.labelIds.includes('CATEGORY_PROMOTIONS'));

  // 4. Unified rule applies identically to Social, Updates, and Forums too (not just Promotions!)
  const notifLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'notifications');
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [],
        gmail_category: 'CATEGORY_SOCIAL',
        priority: 'low',
        requires_action: false,
        requires_reply: false,
        requires_attention: true,
        uncertain: false,
        reason: '社交互动提醒'
      }) } }]
    }
  });
  env.makeMessage({
    id: 'm_social_batch_1',
    threadId: 'th_social_1',
    subject: '有人评论了你的帖子',
    bodyText: '活动截止日期 2026-12-20，快来看看评论',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
  });
  const socialRes = env.ctx.Scheduler.processSingleMessage('m_social_batch_1', { isBatch: true });
  assert.equal(socialRes.appliedGmailCategory, 'CATEGORY_SOCIAL');
  assert.ok(env.state.messages.m_social_batch_1.labelIds.includes('CATEGORY_SOCIAL'));
  assert.ok(!env.state.messages.m_social_batch_1.labelIds.includes('CATEGORY_PERSONAL'));

  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [notifLabel.gmailLabelId],
        gmail_category: 'CATEGORY_UPDATES',
        priority: 'low',
        requires_action: false,
        requires_reply: false,
        requires_attention: true,
        uncertain: false,
        reason: '常规系统状态更新'
      }) } }]
    }
  });
  env.makeMessage({
    id: 'm_updates_batch_1',
    threadId: 'th_updates_1',
    subject: '周报汇总已生成',
    bodyText: '请于 2026-12-20 前查看常规周报摘要',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
  });
  const updatesRes = env.ctx.Scheduler.processSingleMessage('m_updates_batch_1', { isBatch: true });
  assert.equal(updatesRes.appliedGmailCategory, 'CATEGORY_UPDATES');
  assert.ok(env.state.messages.m_updates_batch_1.labelIds.includes('CATEGORY_UPDATES'));
  assert.ok(!env.state.messages.m_updates_batch_1.labelIds.includes('CATEGORY_PERSONAL'));

  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [],
        gmail_category: 'CATEGORY_FORUMS',
        priority: 'low',
        requires_action: false,
        requires_reply: false,
        requires_attention: true,
        uncertain: false,
        reason: '开源邮件列表讨论'
      }) } }]
    }
  });
  env.makeMessage({
    id: 'm_forums_batch_1',
    threadId: 'th_forums_1',
    subject: '[dev-list] RFC thread summary',
    bodyText: 'Community digest, expires on 2026-12-20',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
  });
  const forumsRes = env.ctx.Scheduler.processSingleMessage('m_forums_batch_1', { isBatch: true });
  assert.equal(forumsRes.appliedGmailCategory, 'CATEGORY_FORUMS');
  assert.ok(env.state.messages.m_forums_batch_1.labelIds.includes('CATEGORY_FORUMS'));
  assert.ok(!env.state.messages.m_forums_batch_1.labelIds.includes('CATEGORY_PERSONAL'));
});

test('H19: Manual 0-token sync moves previously labeled inbox emails to bound Gmail tabs while protecting conflicts & AI/Skip', () => {
  const env = setupReadyEnv();
  const promoLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions');
  const financeLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'finance');
  const notifLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'notifications');
  const skipLabel = env.ctx.LabelManager.ensureInternalLabel('AI/Skip');

  // 1. Pure previously labeled promo email in Primary -> should move to Promotions (0 tokens)
  env.makeMessage({
    id: 'm_old_promo_1',
    threadId: 'th_old_promo_1',
    subject: 'Old Newsletter Sale',
    bodyText: '50% off',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL', promoLabel.gmailLabelId]
  });
  // 2. Previously labeled promo email ALSO carrying Finance label -> MUST NOT move (conflict guard!)
  env.makeMessage({
    id: 'm_old_promo_conflict',
    threadId: 'th_old_promo_conflict',
    subject: 'Invoice + Coupon',
    bodyText: 'Paid $30',
    labelIds: ['INBOX', 'CATEGORY_PERSONAL', promoLabel.gmailLabelId, financeLabel.gmailLabelId]
  });
  // 3. Previously labeled promo email with AI/Skip -> MUST NOT move
  env.makeMessage({
    id: 'm_old_promo_skip',
    threadId: 'th_old_promo_skip',
    subject: 'Keep in Primary',
    bodyText: 'Pinned promo',
    labelIds: ['INBOX', 'CATEGORY_PERSONAL', promoLabel.gmailLabelId, skipLabel.id]
  });
  // 4. Previously labeled Notifications email in Primary -> should move to CATEGORY_UPDATES on Sync All
  env.makeMessage({
    id: 'm_old_notif_1',
    threadId: 'th_old_notif_1',
    subject: 'System Digest',
    bodyText: 'Weekly status',
    labelIds: ['INBOX', 'CATEGORY_PERSONAL', notifLabel.gmailLabelId]
  });

  // Dry-run check first: zero Gmail mutations
  const dryRes = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: promoLabel.gmailLabelId, dryRun: true });
  assert.equal(dryRes.status, 'ok');
  assert.equal(dryRes.dryRun, true);
  assert.equal(dryRes.moved, 1);
  assert.equal(dryRes.skippedConflict, 1);
  assert.equal(env.state.urlFetchCalls.length, 0);
  assert.ok(env.state.messages.m_old_promo_1.labelIds.includes('CATEGORY_PERSONAL'));

  // Click single-label sync button in Label Detail Card -> moves m_old_promo_1 only, leaves m_old_notif_1 untouched
  const detailResp = env.ctx.onSyncLabelGmailCategoryAction({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { gmailLabelId: promoLabel.gmailLabelId, filter: 'all', page: '0' }
  });
  assert.equal(detailResp.notification, undefined);
  assert.ok(detailResp.navigation.updateCard.sections[0].widgets[0].text.includes('1'));
  assert.equal(env.state.urlFetchCalls.length, 0);
  assert.ok(env.state.messages.m_old_promo_1.labelIds.includes('CATEGORY_PROMOTIONS'));
  assert.ok(!env.state.messages.m_old_promo_1.labelIds.includes('CATEGORY_PERSONAL'));
  assert.ok(env.state.messages.m_old_promo_conflict.labelIds.includes('CATEGORY_PERSONAL'));
  assert.ok(!env.state.messages.m_old_promo_conflict.labelIds.includes('CATEGORY_PROMOTIONS'));
  assert.ok(env.state.messages.m_old_promo_skip.labelIds.includes('CATEGORY_PERSONAL'));
  assert.ok(env.state.messages.m_old_notif_1.labelIds.includes('CATEGORY_PERSONAL'));

  // Click Sync All button in Privacy & Safety Card -> moves m_old_notif_1 to CATEGORY_UPDATES (0 tokens)
  const allResp = env.ctx.onSyncAllGmailCategoriesAction({
    commonEventObject: { userLocale: 'zh-CN' }
  });
  assert.equal(allResp.notification, undefined);
  assert.ok(allResp.navigation.updateCard.sections[0].widgets[0].text.includes('1'));
  assert.equal(env.state.urlFetchCalls.length, 0);
  assert.ok(env.state.messages.m_old_notif_1.labelIds.includes('CATEGORY_UPDATES'));
  assert.ok(!env.state.messages.m_old_notif_1.labelIds.includes('CATEGORY_PERSONAL'));

  // 5. Dual-category email carrying BOTH CATEGORY_PERSONAL and CATEGORY_UPDATES alongside Notifications -> still removes CATEGORY_PERSONAL!
  env.makeMessage({
    id: 'm_old_notif_dual',
    threadId: 'th_old_notif_dual',
    subject: 'Dual Category System Notice',
    bodyText: 'Status update',
    labelIds: ['INBOX', 'CATEGORY_PERSONAL', 'CATEGORY_UPDATES', notifLabel.gmailLabelId]
  });
  const dualRes = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: notifLabel.gmailLabelId });
  assert.equal(dualRes.moved, 1);
  assert.ok(env.state.messages.m_old_notif_dual.labelIds.includes('CATEGORY_UPDATES'));
  assert.ok(!env.state.messages.m_old_notif_dual.labelIds.includes('CATEGORY_PERSONAL'));

  // 6. Running sync again when all Notifications inbox emails already carry CATEGORY_UPDATES -> reports alreadyInTargetTab with helpful Gmail tab hint
  const againResp = env.ctx.onSyncLabelGmailCategoryAction({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { gmailLabelId: notifLabel.gmailLabelId, filter: 'all', page: '0' }
  });
  assert.ok(againResp.navigation.updateCard.sections[0].widgets[0].text.includes('动态'));
  assert.ok(againResp.navigation.updateCard.sections[0].widgets[0].text.includes('收件箱'));

  // 7. Legacy saved config where notifications had stale gmailCategory:'' (without gmailCategoryExplicitNone) auto-migrates to CATEGORY_UPDATES
  const rawCfg = env.ctx.StateManager.readChunkedJson('ALK_CONFIG_V1', {});
  rawCfg.labels = rawCfg.labels.map((l) => (l.key === 'notifications' ? { ...l, gmailCategory: '', gmailCategoryExplicitNone: false } : l));
  env.ctx.StateManager.writeChunkedJson('ALK_CONFIG_V1', rawCfg);
  const migratedNotif = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'notifications');
  assert.equal(migratedNotif.gmailCategory, 'CATEGORY_UPDATES');

  // 8. Readable protection reasons & gmailCategoryNote are surfaced clearly on contextual card
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [notifLabel.gmailLabelId],
        gmail_category: 'CATEGORY_UPDATES',
        priority: 'normal',
        requires_action: true,
        requires_reply: false,
        requires_attention: true,
        uncertain: false,
        reason: '需要用户确认的系统通知'
      }) } }]
    }
  });
  env.makeMessage({
    id: 'm_notif_reason_card',
    threadId: 'th_notif_reason_card',
    subject: '请确认您的账户设置',
    bodyText: '请在控制台确认新的回调设置',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
  });
  const ctxActionResp = env.ctx.onManualClassifyMessage({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { messageId: 'm_notif_reason_card', dryRun: 'false' }
  });
  const cardTexts = ctxActionResp.navigation.updateCard.sections.flatMap((s) => (s.widgets || []).map((w) => w.text || '')).join('\n');
  assert.ok(cardTexts.includes('需处理'), 'Warning banner should include readable protection reason');

  // 9. Stuck email already carrying CATEGORY_UPDATES (without CATEGORY_PERSONAL) triggers 2-step reset once on sync (remove all 5 -> add target), then skips on 2nd run
  env.state.threadModifyCalls = [];
  env.makeMessage({
    id: 'm_stuck_updates_1',
    threadId: 'th_stuck_updates_1',
    subject: 'Stuck Bank Statement',
    bodyText: 'Statement ready',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_UPDATES', notifLabel.gmailLabelId]
  });
  const firstReset = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: notifLabel.gmailLabelId });
  assert.equal(firstReset.moved, 2); // m_notif_reason_card (normal move) + m_stuck_updates_1 (2-step reset)
  const stuckCalls = env.state.threadModifyCalls.filter((c) => c.threadId === 'th_stuck_updates_1');
  assert.equal(stuckCalls.length, 2);
  assert.equal(stuckCalls[0].removeLabelIds.length, 5);
  assert.deepEqual(Array.from(stuckCalls[1].addLabelIds), ['CATEGORY_UPDATES']);
  assert.ok(env.state.messages.m_stuck_updates_1.labelIds.includes('CATEGORY_UPDATES'));
  assert.ok(env.state.messages.m_stuck_updates_1.labelIds.includes('INBOX'));
  assert.ok(env.state.messages.m_stuck_updates_1.labelIds.includes('UNREAD'));

  // Second click skips already-reset email (zero infinite loop!)
  env.state.threadModifyCalls = [];
  const secondReset = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: notifLabel.gmailLabelId });
  assert.equal(secondReset.moved, 0);
  assert.equal(secondReset.alreadyInTargetTab, true);
  assert.equal(env.state.threadModifyCalls.length, 0);
});

test('H20: Post-mutation thread verification catches partial inconsistency, write failure, and read error without prematurely marking reset done', () => {
  const env = setupReadyEnv();
  const notifLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'notifications');

  // 1. Multi-message thread where Gmail silently leaves 1 inbox message in CATEGORY_PERSONAL -> mismatch, NOT marked reset done, retryable!
  env.makeMessage({
    id: 'm_verify_1',
    threadId: 'th_verify_partial',
    subject: 'Monthly Statement',
    bodyText: 'Statement ready',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_UPDATES', notifLabel.gmailLabelId]
  });
  env.makeMessage({
    id: 'm_verify_2_sibling',
    threadId: 'th_verify_partial',
    subject: 'Re: Monthly Statement',
    bodyText: 'Followup',
    labelIds: ['INBOX', 'CATEGORY_PERSONAL']
  });

  // Simulate Gmail ignoring the thread modify on first attempt (sibling still holds CATEGORY_PERSONAL)
  env.state.threadModifyHandler = () => ({ id: 'th_verify_partial' });
  const failRun = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: notifLabel.gmailLabelId });
  assert.equal(failRun.moved, 0);
  assert.equal(failRun.unchangedByGmail, 1);
  assert.equal(env.ctx.StateManager.isCategoryResetDone('m_verify_1'), false, 'Failed verify must NOT mark reset done');

  // 2. Simulate Threads.get API read error -> cleanly distinguished as read_error (skipped, NOT unchangedByGmail, NOT marked reset done)
  env.state.threadsGetHandler = () => { throw new Error('Transient Gmail backend 503'); };
  const readErrRun = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: notifLabel.gmailLabelId });
  assert.equal(readErrRun.moved, 0);
  assert.equal(readErrRun.unchangedByGmail, 0);
  assert.equal(readErrRun.skipped, 1);
  assert.equal(env.ctx.StateManager.isCategoryResetDone('m_verify_1'), false, 'Read error must NOT mark reset done');

  // 3. Now Gmail succeeds on retry -> both inbox messages in thread become CATEGORY_UPDATES -> verified=true & marked reset done!
  env.state.threadModifyHandler = null;
  env.state.threadsGetHandler = null;
  const okRun = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: notifLabel.gmailLabelId });
  assert.equal(okRun.moved, 1);
  assert.equal(okRun.unchangedByGmail, 0);
  assert.equal(env.ctx.StateManager.isCategoryResetDone('m_verify_1'), true);
  assert.ok(env.state.messages.m_verify_2_sibling.labelIds.includes('CATEGORY_UPDATES'));
  assert.ok(!env.state.messages.m_verify_2_sibling.labelIds.includes('CATEGORY_PERSONAL'));

  // 4. processSingleMessage verifies final thread state and logs targetGmailCategory + categoryVerifyStatus
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [notifLabel.gmailLabelId],
        gmail_category: 'CATEGORY_UPDATES',
        priority: 'low',
        requires_action: false,
        requires_reply: false,
        requires_attention: false,
        uncertain: false,
        reason: 'Routine bank statement'
      }) } }]
    }
  });
  env.makeMessage({
    id: 'm_verify_ai_1',
    threadId: 'th_verify_ai_1',
    subject: 'CMB Statement',
    bodyText: 'Your monthly e-statement is ready.',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
  });
  const aiRes = env.ctx.Scheduler.processSingleMessage('m_verify_ai_1');
  assert.equal(aiRes.targetGmailCategory, 'CATEGORY_UPDATES');
  assert.equal(aiRes.appliedGmailCategory, 'CATEGORY_UPDATES');
  assert.equal(aiRes.categoryVerifyStatus, 'verified');
  const latestLog = env.ctx.AppLogger.getLatestLogForMessage('m_verify_ai_1');
  assert.equal(latestLog.targetGmailCategory, 'CATEGORY_UPDATES');
  assert.equal(latestLog.categoryVerifyStatus, 'verified');
});

test('Updates fallback reapplies an existing Updates category for safe bound and AI-only matches', () => {
  const env = setupReadyEnv();
  const cfg = env.ctx.ConfigManager.getConfig();
  const notifications = cfg.labels.find((label) => label.key === 'notifications');

  for (const scenario of [
    { id: 'bound', labelIds: [notifications.gmailLabelId], aiCategory: '', shouldReset: true },
    { id: 'ai_only', labelIds: [], aiCategory: 'CATEGORY_UPDATES', shouldReset: true },
    { id: 'needs_action', labelIds: [notifications.gmailLabelId], requiresAction: true, shouldReset: false }
  ]) {
    env.state.urlFetchHandler = () => ({
      statusCode: 200,
      body: { choices: [{ message: { content: JSON.stringify({
        label_ids: scenario.labelIds,
        gmail_category: scenario.aiCategory || '',
        priority: 'normal',
        requires_action: Boolean(scenario.requiresAction),
        requires_reply: false,
        requires_attention: false,
        uncertain: false,
        reason: 'System update'
      }) } }] }
    });
    const threadId = 'th_updates_' + scenario.id;
    env.makeMessage({
      id: scenario.id,
      threadId,
      subject: 'System update',
      bodyText: 'Your weekly account summary is available.',
      labelIds: ['INBOX', 'UNREAD', 'CATEGORY_UPDATES']
    });

    const result = env.ctx.Scheduler.processSingleMessage(scenario.id);
    assert.equal(result.status, 'classified');
    assert.equal(result.appliedGmailCategory, scenario.shouldReset ? 'CATEGORY_UPDATES' : '', scenario.id);
    const calls = (env.state.threadModifyCalls || []).filter((call) => call.threadId === threadId);
    if (scenario.shouldReset) {
      assert.equal(result.categoryVerifyStatus, 'verified');
      assert.equal(calls.length, 2);
      assert.ok(calls[0].removeLabelIds.includes('CATEGORY_UPDATES'));
      assert.deepEqual(Array.from(calls[1].addLabelIds), ['CATEGORY_UPDATES']);
    } else {
      assert.equal(result.gmailCategoryNote, 'blocked_by_safety');
      assert.equal(calls.length, 0);
    }
    assert.ok(env.state.messages[scenario.id].labelIds.includes('INBOX'));
    assert.ok(env.state.messages[scenario.id].labelIds.includes('UNREAD'));
  }
});

test('Updates reset failure retries the reset even if rollback restored the target label', () => {
  const env = setupReadyEnv();
  const notifications = env.ctx.ConfigManager.getConfig().labels.find((label) => label.key === 'notifications');
  const messageId = 'm_updates_retry';
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: { choices: [{ message: { content: JSON.stringify({
      label_ids: [notifications.gmailLabelId],
      priority: 'normal',
      requires_action: false,
      requires_reply: false,
      requires_attention: false,
      uncertain: false,
      reason: 'Routine update'
    }) } }] }
  });
  env.makeMessage({
    id: messageId,
    subject: 'Monthly statement',
    bodyText: 'Your statement is ready.',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_UPDATES']
  });
  env.state.threadModifyHandler = (body, threadId) => {
    if (body.addLabelIds) throw new Error('503 adding the category');
    env.state.messages[messageId].labelIds = env.state.messages[messageId].labelIds
      .filter((id) => !body.removeLabelIds.includes(id));
    return { id: threadId };
  };

  const nowMs = Date.now();
  const result = env.ctx.Scheduler.processSingleMessage(messageId, { nowMs });
  assert.equal(result.categoryVerifyStatus, 'write_error');
  assert.equal(result.appliedGmailCategory, '');
  assert.ok(env.state.messages[messageId].labelIds.includes('CATEGORY_UPDATES'));
  assert.equal(env.ctx.StateManager.isCategoryResetDone(messageId), false);
  assert.equal(env.ctx.StateManager.hasPendingCategoryRetry(messageId), true);

  env.state.threadModifyHandler = null;
  env.state.threadModifyCalls = [];
  const retries = env.ctx.Scheduler.processDueCategoryRetries({ nowMs: nowMs + 20 * 60 * 1000 });
  assert.equal(retries.succeeded, 1);
  assert.equal(env.state.threadModifyCalls.length, 2);
  assert.ok(env.state.threadModifyCalls[0].removeLabelIds.includes('CATEGORY_UPDATES'));
  assert.deepEqual(Array.from(env.state.threadModifyCalls[1].addLabelIds), ['CATEGORY_UPDATES']);
  assert.equal(env.state.urlFetchCalls.length, 1);
  assert.equal(env.ctx.StateManager.hasPendingCategoryRetry(messageId), false);
});

test('Updates label confirmation does not count as a move when Gmail search still finds the message in Primary', () => {
  const env = setupReadyEnv();
  const { ctx } = env;
  const notifications = ctx.ConfigManager.getConfig().labels.find((label) => label.key === 'notifications');
  const message = env.makeMessage({
    id: 'm_updates_primary',
    subject: 'Monthly statement',
    bodyText: 'Your statement is ready.',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_UPDATES']
  });
  message.payload.headers.push({ name: 'Message-ID', value: '<statement@example.com>' });
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: { choices: [{ message: { content: JSON.stringify({
      label_ids: [notifications.gmailLabelId],
      priority: 'normal',
      requires_action: false,
      requires_reply: false,
      requires_attention: false,
      uncertain: false,
      reason: 'Routine statement'
    }) } }] }
  });
  let stillInPrimary = true;
  const listMessages = ctx.Gmail.Users.Messages.list;
  ctx.Gmail.Users.Messages.list = (user, opts) => {
    if (!opts.q) return listMessages(user, opts);
    assert.equal(opts.q, 'category:primary rfc822msgid:statement@example.com');
    assert.deepEqual(Array.from(opts.labelIds), ['INBOX']);
    return { messages: stillInPrimary ? [{ id: message.id }] : [] };
  };

  const result = ctx.Scheduler.processSingleMessage(message.id);
  assert.equal(result.status, 'classified');
  assert.equal(result.targetGmailCategory, 'CATEGORY_UPDATES');
  assert.equal(result.appliedGmailCategory, '');
  assert.equal(result.categoryVerifyStatus, 'still_in_primary');
  assert.equal(ctx.StateManager.hasPendingCategoryRetry(message.id), false);
  assert.equal(ctx.StateManager.isCategoryResetDone(message.id), false);
  assert.ok(message.labelIds.includes('CATEGORY_UPDATES'));

  // A marker from an older deployment only confirms the system label.
  ctx.StateManager.markCategoryResetDone(message.id, {
    targetCategory: 'CATEGORY_UPDATES',
    threadMessageCount: 1
  });
  const sync = ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: notifications.gmailLabelId });
  assert.equal(sync.alreadyInTargetTab, false);
  assert.equal(sync.stillInPrimary, 1);
  assert.equal(sync.moved, 0);

  const resync = ctx.Scheduler.resyncSingleMessageCategory(message.id, { targetCategory: 'CATEGORY_UPDATES' });
  assert.equal(resync.status, 'still_in_primary');
  assert.equal(ctx.StateManager.hasPendingCategoryRetry(message.id), false);

  stillInPrimary = false;
  assert.equal(ctx.GmailService.verifyThreadCategory(message.threadId, message.id, 'CATEGORY_UPDATES').verified, true);
});
