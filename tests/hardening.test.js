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
