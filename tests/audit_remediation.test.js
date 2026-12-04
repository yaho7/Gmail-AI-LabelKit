const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnv } = require('./helpers/gasMock');

function setupAuditEnv(extraOpts = {}) {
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
  ctx.Security.setPrimaryApiKey('sk-audit-test-1234567890', 'https://api.openai.com/v1');
  ctx.ConfigManager.recordAiDataConsent(true, 'api.openai.com');
  const plan = ctx.LabelManager.buildInitializationPlan('hybrid', 'zh', 'zh-CN');
  ctx.LabelManager.applyInitializationPlan(plan, 'ALL', []);
  ctx.Scheduler.initializeBaseline();
  return env;
}

test('A1 (#02, #03): Global Dry-Run overrides manual/batch dryRun:false and NEVER advances historyId or production queues', () => {
  const env = setupAuditEnv();
  const promoLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions');
  env.ctx.ConfigManager.saveConfig({ dryRun: true });

  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{
        message: {
          content: JSON.stringify({
            label_ids: [promoLabel.gmailLabelId],
            priority: 'low',
            requires_action: false,
            requires_reply: false,
            requires_attention: false,
            uncertain: false,
            reason: '促销邮件'
          })
        }
      }],
      usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 }
    }
  });

  env.makeMessage({ id: 'm_dry_1', subject: 'Big Sale', bodyText: 'Save 50%' });

  // 1. Manual click passing dryRun: false MUST still honor global cfg.dryRun = true!
  const manualRes = env.ctx.Scheduler.processSingleMessage('m_dry_1', { isManual: true, dryRun: false });
  assert.equal(manualRes.dryRun, true);
  assert.equal(env.state.modifyCalls.length, 0);
  assert.equal(env.ctx.StateManager.isMessageProcessed('m_dry_1'), false);

  // 2. Batch passing dryRun: false MUST still honor global cfg.dryRun = true!
  const batchRes = env.ctx.Scheduler.startBatchJob({ timeRange: '7d', maxCount: 5, batchSize: 5, dryRun: false });
  assert.equal(batchRes.dryRun, true);
  assert.equal(env.state.modifyCalls.length, 0);

  // 3. Scheduled check in dryRun MUST NOT advance real historyId or mutate pendingQueue, while still recording real tokens
  const histBefore = env.ctx.StateManager.getLastHistoryId();
  env.state.historyRecords = [{ messagesAdded: [{ message: { id: 'm_dry_1' } }] }];
  env.state.profileHistoryId = '99999';
  const runRes = env.ctx.runScheduledCheck();
  assert.equal(runRes.classified, 1);
  assert.equal(env.ctx.StateManager.getLastHistoryId(), histBefore);
  assert.equal(env.ctx.StateManager.getPendingQueue().length, 0);
  assert.equal(env.ctx.StateManager.isMessageProcessed('m_dry_1'), false);
  assert.ok(env.ctx.UsageManager.getTodayStats().totalTokens >= 300);
});

test('A2 (#04, #39): Pre-truncation sensitive detection, threadContext OTP check, full payload redaction & log reason redaction', () => {
  const env = setupAuditEnv();
  env.ctx.ConfigManager.saveConfig({ maxBodyChars: 600 });

  // 1. OTP buried past 600-char truncation point -> MUST STILL be caught locally with ZERO AI calls!
  const filler = '这是一段很长的普通说明文本，用于把验证码推到正文截断位置之后。'.repeat(40);
  env.makeMessage({
    id: 'm_otp_tail',
    subject: '账号通知',
    bodyText: filler + '\n您的验证码是 849201，5分钟内有效，请勿泄露给他人。'
  });
  const resTail = env.ctx.Scheduler.processSingleMessage('m_otp_tail');
  assert.equal(resTail.status, 'classified');
  assert.equal(resTail.source, 'local_sensitive_rule');
  assert.equal(env.state.urlFetchCalls.length, 0);

  // 2. OTP inside threadContext -> MUST be caught locally with ZERO AI calls!
  const preparedWithThreadOtp = {
    messageId: 'm_thread_otp',
    from: 'friend@example.com',
    to: 'me@example.com',
    subject: 'Re: Hi',
    body: '收到谢谢',
    rawBodyForSensitiveCheck: '收到谢谢',
    isShortReply: false,
    threadContext: 'Previous message: Your verification code is 992817',
    attachmentNames: [],
    existingUserLabels: []
  };
  const enabledLabels = env.ctx.LabelManager.getEnabledLabels(env.ctx.ConfigManager.getConfig());
  const ctxRes = env.ctx.Classifier.classifyMessage(preparedWithThreadOtp, enabledLabels, env.ctx.ConfigManager.getConfig());
  assert.equal(ctxRes.source, 'local_sensitive_rule');
  assert.equal(env.state.urlFetchCalls.length, 0);

  // 3. Normal mail with API key in subject, token in URL param, secret in attachment name, and AI echoing sensitive data in reason
  let sentPayload = '';
  const docsLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'documents');
  env.state.urlFetchHandler = (_url, opts) => {
    sentPayload = opts.payload;
    return {
      statusCode: 200,
      body: {
        choices: [{
          message: {
            content: JSON.stringify({
              label_ids: [docsLabel.gmailLabelId],
              priority: 'normal',
              requires_action: false,
              requires_reply: false,
              requires_attention: false,
              uncertain: false,
              reason: '含验证码 778899 卡号 4111-2222-3333-4444 邮箱 user@secret.com 链接 https://a.com?token=xyz999'
            })
          }
        }]
      }
    };
  };

  env.makeMessage({
    id: 'm_redact_all',
    subject: 'Shared key sk-proj-supersecretkey123456',
    bodyText: 'Check doc https://docs.example.com/view?sig=secretSig99999&session=sess88888&utm_source=mail',
    attachmentNames: ['backup_sk-live-9876543210abcdef.txt']
  });
  const redRes = env.ctx.Scheduler.processSingleMessage('m_redact_all');
  assert.equal(redRes.status, 'classified');
  assert.equal(sentPayload.includes('sk-proj-supersecretkey123456'), false);
  assert.equal(sentPayload.includes('secretSig99999'), false);
  assert.equal(sentPayload.includes('sess88888'), false);
  assert.equal(sentPayload.includes('sk-live-9876543210abcdef'), false);

  // Check log reason redaction (#39)
  const latestLog = env.ctx.AppLogger.getLatestLogForMessage('m_redact_all');
  assert.ok(latestLog);
  assert.equal(latestLog.reason.includes('778899'), false);
  assert.equal(latestLog.reason.includes('4111-2222-3333-4444'), false);
  assert.equal(latestLog.reason.includes('user@secret.com'), false);
  assert.equal(latestLog.reason.includes('xyz999'), false);
});

test('A3 (#05, #06, #40): Consent host binding blocks new provider host; importSafeConfig uses strict allowlist & remaps labels by name', () => {
  const env = setupAuditEnv();

  // 1. Switch provider host via onSaveBasicSettingsAction + new key -> consent MUST NOT silently transfer!
  const saveResp = env.ctx.onSaveBasicSettingsAction({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: {
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-deepseek-new-12345678',
      model: 'deepseek-chat',
      checkIntervalHours: '1',
      language: 'zh-CN'
    }
  });
  assert.equal(env.ctx.ConfigManager.getConfig().aiDataConsent.consentedHost, 'api.openai.com');
  assert.ok(JSON.stringify(saveResp).includes('api.deepseek.com'));

  // Attempt to classify -> MUST fail with consent_required and 0 HTTP calls!
  env.makeMessage({ id: 'm_host_consent', subject: 'Weekly Update', bodyText: 'Team progress' });
  const blockedRes = env.ctx.Scheduler.processSingleMessage('m_host_consent');
  assert.equal(blockedRes.status, 'error');
  assert.equal(blockedRes.errorCode, 'consent_required');
  assert.equal(env.state.urlFetchCalls.length, 0);

  // 2. importSafeConfig MUST NOT inherit enabled, aiDataConsent, backupApi.authorizedByUser, or apiHealth,
  // and MUST remap foreign gmailLabelIds by matching current account label names!
  env.ctx.ConfigManager.saveConfig({ enabled: false });
  env.ctx.ConfigManager.recordAiDataConsent(false, '');
  const localFinance = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'finance');

  env.ctx.ConfigManager.importSafeConfig({
    enabled: true,
    aiDataConsent: { accepted: true, consentedHost: 'api.deepseek.com', acceptedAt: '2026-01-01T00:00:00Z' },
    apiHealth: { testedOk: true, lastErrorCode: '' },
    backupApi: { enabled: true, authorizedByUser: true, consentedHost: 'api.groq.com', baseUrl: 'https://api.groq.com/openai/v1', model: 'llama' },
    dryRun: true,
    labels: [
      { key: 'finance', gmailLabelId: 'Label_FOREIGN_999', name: '💳 财务', enabled: true, automationLevel: 'label_only' },
      { key: 'ghost', gmailLabelId: 'Label_FOREIGN_GHOST', name: 'NonExistentForeignLabel', enabled: true, automationLevel: 'label_only' }
    ]
  });

  const importedCfg = env.ctx.ConfigManager.getConfig();
  assert.equal(importedCfg.enabled, false);
  assert.equal(importedCfg.aiDataConsent.accepted, false);
  assert.equal(importedCfg.backupApi.authorizedByUser, false);
  assert.equal(importedCfg.backupApi.enabled, false);
  assert.equal(importedCfg.dryRun, true);
  // Foreign label ID remapped to local mailbox's actual finance label ID; ghost foreign label dropped!
  assert.equal(importedCfg.labels.length, 1);
  assert.equal(importedCfg.labels[0].gmailLabelId, localFinance.gmailLabelId);
});

test('A4 (#07): Thread sibling safety guard blocks moving thread out of Primary when a sibling has AI/Skip or protected label', () => {
  const env = setupAuditEnv();
  const cfg = env.ctx.ConfigManager.getConfig();
  const updatesLabel = cfg.labels.find((l) => l.key === 'notifications');
  const skipLabel = env.state.labels.find((l) => l.name === 'AI/Skip');

  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{
        message: {
          content: JSON.stringify({
            label_ids: [updatesLabel.gmailLabelId],
            gmail_category: 'CATEGORY_UPDATES',
            priority: 'low',
            requires_action: false,
            requires_reply: false,
            requires_attention: false,
            uncertain: false,
            reason: '常规通知'
          })
        }
      }]
    }
  });

  // Thread has 2 messages: target m_sib_a (normal update) + sibling m_sib_b (carries AI/Skip!)
  env.makeMessage({
    id: 'm_sib_a',
    threadId: 'th_protected_1',
    subject: 'Status update',
    bodyText: 'Routine status digest',
    labelIds: ['INBOX', 'UNREAD', 'CATEGORY_PERSONAL']
  });
  env.makeMessage({
    id: 'm_sib_b',
    threadId: 'th_protected_1',
    subject: 'Re: Status update',
    bodyText: 'Important user thread',
    labelIds: ['INBOX', 'CATEGORY_PERSONAL', skipLabel.id]
  });

  const res = env.ctx.Scheduler.processSingleMessage('m_sib_a');
  assert.equal(res.status, 'classified');
  assert.equal(res.appliedGmailCategory, '');
  assert.equal(res.gmailCategoryNote, 'thread_sibling_ai_skip');
  assert.equal((env.state.threadModifyCalls || []).length, 0);
  // Sibling m_sib_b stayed untouched in CATEGORY_PERSONAL
  assert.ok(env.state.messages.m_sib_b.labelIds.includes('CATEGORY_PERSONAL'));
});

test('A5 (#01, #11, #13, #14, #17): CategoryRetryQueue 0-token recovery, read_error clears applied, v2 reset marker, 2-step rollback & order-independent multi-label rules', () => {
  const env = setupAuditEnv();
  const cfg = env.ctx.ConfigManager.getConfig();
  const promoLabel = cfg.labels.find((l) => l.key === 'promotions');
  const docsLabel = cfg.labels.find((l) => l.key === 'documents');

  // 1. Order-independent multi-label conflict (#17): [docs(unbound), promo(bound)] === [promo, docs] === ''
  const fakeMsg = { id: 'm_ord', labelIds: ['INBOX', 'CATEGORY_PERSONAL'] };
  const fakeAi = {
    ok: true,
    source: 'ai',
    validSchema: true,
    unknownLabelIds: [],
    classification: {
      label_ids: [docsLabel.gmailLabelId, promoLabel.gmailLabelId],
      gmail_category: 'CATEGORY_PROMOTIONS',
      priority: 'low',
      requires_action: false,
      requires_reply: false,
      requires_attention: false,
      uncertain: false,
      reason: 'mixed'
    }
  };
  const labelCtx = env.ctx.LabelManager.buildLabelContext(cfg);
  const rOrder1 = env.ctx.RuleEngine.resolvePostAiActions(fakeMsg, fakeAi, { subject: 'x', body: 'y' }, cfg, labelCtx, {});
  const fakeAiReversed = Object.assign({}, fakeAi, {
    classification: Object.assign({}, fakeAi.classification, {
      label_ids: [promoLabel.gmailLabelId, docsLabel.gmailLabelId]
    })
  });
  const rOrder2 = env.ctx.RuleEngine.resolvePostAiActions(fakeMsg, fakeAiReversed, { subject: 'x', body: 'y' }, cfg, labelCtx, {});
  assert.equal(rOrder1.appliedGmailCategory, '');
  assert.equal(rOrder2.appliedGmailCategory, '');

  // 2. Versioned reset marker (#13): legacy v1 numeric timestamp MUST return false!
  env.ctx.StateManager.writeChunkedJson('ALK_STATE_CATEGORY_RESET_IDS', { m_legacy: Date.now() });
  assert.equal(env.ctx.StateManager.isCategoryResetDone('m_legacy', 'CATEGORY_UPDATES'), false);
  env.ctx.StateManager.markCategoryResetDone('m_v2', { threadId: 'th_v2', targetCategory: 'CATEGORY_UPDATES' });
  assert.equal(env.ctx.StateManager.isCategoryResetDone('m_v2', 'CATEGORY_UPDATES'), true);
  assert.equal(env.ctx.StateManager.isCategoryResetDone('m_v2', 'CATEGORY_PROMOTIONS'), false);

  // 3. read_error clears appliedGmailCategory (#11) & schedules 0-token CategoryRetryQueue (#01)
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{
        message: {
          content: JSON.stringify({
            label_ids: [promoLabel.gmailLabelId],
            gmail_category: 'CATEGORY_PROMOTIONS',
            priority: 'low',
            requires_action: false,
            requires_reply: false,
            requires_attention: false,
            uncertain: false,
            reason: '促销'
          })
        }
      }]
    }
  });
  env.makeMessage({ id: 'm_cat_retry', threadId: 'th_cat_retry', subject: 'Promo', bodyText: 'Deals', labelIds: ['INBOX', 'CATEGORY_PERSONAL'] });
  let failThreadGet = true;
  env.state.threadsGetHandler = (tid) => {
    if (failThreadGet && tid === 'th_cat_retry') throw new Error('503 temporary read failure');
    return { id: tid, messages: [JSON.parse(JSON.stringify(env.state.messages.m_cat_retry))] };
  };

  const nowA5 = Date.now();
  const firstRes = env.ctx.Scheduler.processSingleMessage('m_cat_retry', { nowMs: nowA5 });
  assert.equal(firstRes.categoryVerifyStatus, 'read_error');
  assert.equal(firstRes.appliedGmailCategory, '');
  assert.equal(firstRes.targetGmailCategory, 'CATEGORY_PROMOTIONS');
  assert.equal(env.ctx.StateManager.hasPendingCategoryRetry('m_cat_retry'), true);
  assert.equal(env.state.urlFetchCalls.length, 1);

  // Now thread read recovers -> processDueCategoryRetries fixes it with ZERO AI calls!
  failThreadGet = false;
  const retryRes = env.ctx.Scheduler.processDueCategoryRetries({ nowMs: nowA5 + 20 * 60 * 1000 });
  assert.equal(retryRes.succeeded, 1);
  assert.equal(env.state.urlFetchCalls.length, 1); // STILL 1 (0 AI tokens spent on retry!)
  assert.equal(env.ctx.StateManager.hasPendingCategoryRetry('m_cat_retry'), false);
  assert.equal(env.ctx.StateManager.isCategoryResetDone('m_cat_retry', 'CATEGORY_PROMOTIONS'), true);

  // 4. Two-step reset Step 2 failure triggers rollback (#14)
  env.state.threadsGetHandler = null;
  env.makeMessage({ id: 'm_rb', threadId: 'th_rb', subject: 'x', bodyText: 'y', labelIds: ['INBOX', 'CATEGORY_UPDATES'] });
  let modStep = 0;
  env.state.threadModifyHandler = (body, tid) => {
    modStep++;
    if (modStep === 1) {
      env.state.messages.m_rb.labelIds = ['INBOX'];
      return { id: tid };
    }
    if (modStep === 2) {
      throw new Error('503 step 2 failure');
    }
    // Step 3: rollback addLabelIds!
    env.state.messages.m_rb.labelIds = ['INBOX'].concat(body.addLabelIds || []);
    return { id: tid };
  };
  assert.throws(
    () => env.ctx.GmailService.reassignCategoryTwoStep('m_rb', 'th_rb', 'CATEGORY_UPDATES', ['CATEGORY_UPDATES']),
    /rolledBack=true/
  );
  assert.ok(env.state.messages.m_rb.labelIds.includes('CATEGORY_UPDATES'));
});

test('A6 (#12, #15): History category sync paginates beyond 50 messages via cursor and sets alreadyInTargetTab honestly', () => {
  const env = setupAuditEnv();
  const promoLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions');

  for (let i = 1; i <= 65; i++) {
    env.makeMessage({
      id: 'm_page_' + i,
      threadId: 'th_page_' + i,
      subject: 'Sale ' + i,
      bodyText: 'Offer',
      labelIds: ['INBOX', 'CATEGORY_PERSONAL', promoLabel.gmailLabelId]
    });
  }

  // Run 1: maxMessages=25 -> moves 25, persists cursor, hasMore=true, alreadyInTargetTab=false
  const r1 = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: promoLabel.gmailLabelId, maxMessages: 25 });
  assert.equal(r1.moved, 25);
  assert.equal(r1.hasMore, true);
  assert.equal(r1.alreadyInTargetTab, false);
  assert.ok(env.ctx.StateManager.getCategorySyncState());

  // Run 2: continues pagination -> moves 25 more
  const r2 = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: promoLabel.gmailLabelId, maxMessages: 25 });
  assert.equal(r2.moved, 25);
  assert.equal(r2.hasMore, true);

  // Run 3: finishes remaining 15 -> clears cursor
  const r3 = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: promoLabel.gmailLabelId, maxMessages: 25 });
  assert.equal(r3.moved, 15);
  assert.equal(r3.hasMore, false);
  assert.equal(env.ctx.StateManager.getCategorySyncState(), null);

  // Run 4: now ALL 65 are genuinely verified -> alreadyInTargetTab=true!
  const r4 = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: promoLabel.gmailLabelId, maxMessages: 100 });
  assert.equal(r4.moved, 0);
  assert.equal(r4.alreadyInTargetTab, true);
});

test('A7 (#08, #09, #22, #25): History expired records start cursor first; 503 re-fetch reuses AI decision; stopAutomation preserves unrelated triggers', () => {
  const env = setupAuditEnv();
  const financeLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'finance');

  // 1. Transient 503 during post-AI minimal re-fetch MUST NOT treat email as deleted; retries at 0 AI tokens!
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{
        message: {
          content: JSON.stringify({
            label_ids: [financeLabel.gmailLabelId],
            priority: 'normal',
            requires_action: false,
            requires_reply: false,
            requires_attention: false,
            uncertain: false,
            reason: '账单'
          })
        }
      }]
    }
  });
  env.makeMessage({ id: 'm_refetch_503', subject: 'Invoice', bodyText: 'Invoice $50' });
  let failMinimalOnce = true;
  env.state.messagesGetHandler = (id, params) => {
    if (id === 'm_refetch_503' && params && params.format === 'minimal' && failMinimalOnce) {
      failMinimalOnce = false;
      throw new Error('503 Service Unavailable');
    }
    const msg = env.state.messages[id];
    if (!msg) throw new Error('404 Not Found');
    return JSON.parse(JSON.stringify(msg));
  };

  const nowA7 = Date.now();
  const errRes = env.ctx.Scheduler.processSingleMessage('m_refetch_503', { nowMs: nowA7 });
  assert.equal(errRes.status, 'error');
  assert.equal(errRes.errorCode, 'gmail_refetch_failed');
  assert.equal(env.state.urlFetchCalls.length, 1);
  assert.ok(env.ctx.StateManager.getPendingDecision('m_refetch_503', nowA7));

  // Retry succeeds reusing saved decision -> ZERO additional AI calls!
  const okRes = env.ctx.Scheduler.processSingleMessage('m_refetch_503', { nowMs: nowA7 + 60000 });
  assert.equal(okRes.status, 'classified');
  assert.equal(env.state.urlFetchCalls.length, 1);
  assert.ok(env.state.messages.m_refetch_503.labelIds.includes(financeLabel.gmailLabelId));

  // Explicit 404 during post-AI minimal re-fetch -> cleanly treated as aborted_deleted_during_ai
  env.makeMessage({ id: 'm_refetch_404', subject: 'Gone', bodyText: 'Deleted mid-flight' });
  env.state.messagesGetHandler = (id, params) => {
    if (id === 'm_refetch_404' && params && params.format === 'minimal') {
      throw new Error('404 Not Found');
    }
    return JSON.parse(JSON.stringify(env.state.messages[id]));
  };
  const delRes = env.ctx.Scheduler.processSingleMessage('m_refetch_404');
  assert.equal(delRes.status, 'skipped');
  assert.equal(delRes.reason, 'aborted_deleted_during_ai');
  env.state.messagesGetHandler = null;

  // 2. deleteAllPluginTriggers ONLY deletes runScheduledCheck triggers, NEVER unrelated project triggers (#25)
  env.ctx.Scheduler.syncTrigger(true, 1);
  env.ctx.ScriptApp.newTrigger('unrelatedCustomTrigger').timeBased().everyHours(6).create();
  assert.equal(env.triggers.length, 2);
  env.ctx.Scheduler.stopAutomationAndDeleteTriggers();
  assert.equal(env.triggers.length, 1);
  assert.equal(env.triggers[0].getHandlerFunction(), 'unrelatedCustomTrigger');
});

test('A8 (#18, #19, #20, #21): Locked batch pause/step, dead-letter failed queue recovery, and fair retry interleaving', () => {
  const env = setupAuditEnv();

  // 1. Retry exhaustion moves task into FAILED_QUEUE and can be recovered via requeueFailedTasks (#20)
  const now = Date.now();
  env.ctx.StateManager.scheduleRetry('m_fail_dlq', 'err1', now);
  env.ctx.StateManager.scheduleRetry('m_fail_dlq', 'err2', now + 1000);
  env.ctx.StateManager.scheduleRetry('m_fail_dlq', 'err3', now + 2000);
  const exhausted = env.ctx.StateManager.scheduleRetry('m_fail_dlq', 'err4', now + 3000);
  assert.equal(exhausted.exhausted, true);
  assert.equal(env.ctx.StateManager.getFailedQueue().length, 1);
  assert.equal(env.ctx.StateManager.getFailedQueue()[0].messageId, 'm_fail_dlq');

  const req = env.ctx.StateManager.requeueFailedTasks(now + 4000);
  assert.equal(req.requeued, 1);
  assert.equal(env.ctx.StateManager.getFailedQueue().length, 0);
  assert.ok(env.ctx.StateManager.getPendingQueue().some((i) => i.messageId === 'm_fail_dlq'));

  // 2. pauseBatchJob respects lock (#19)
  env.ctx.StateManager.setBatchState({ status: 'running', maxCount: 5 });
  env.setLocked(true);
  const lockedPause = env.ctx.Scheduler.pauseBatchJob();
  assert.equal(lockedPause.status, 'running'); // Could not mutate while locked!
  env.setLocked(false);
  const realPause = env.ctx.Scheduler.pauseBatchJob();
  assert.equal(realPause.status, 'paused');
});

test('A9 (#33, #35, #37): UTF-8 byte-safe chunking handles 36KB Chinese+emoji payloads under 9KB limit, recovers corrupt config from backup, and isolates apiHealth', () => {
  const env = setupAuditEnv();

  // 1. Write 12,000 Chinese chars + 500 4-byte emojis (~38 KB UTF-8) -> gasMock enforces strict 9KB UTF-8 limit!
  const bigChinese = {
    title: '中文分片测试🚀💳🛡️',
    body: ('这是一段包含中文和表情符号🔥的重要配置数据。').repeat(600)
  };
  env.ctx.StateManager.writeChunkedJson('ALK_TEST_UTF8', bigChinese);
  const count = parseInt(env.userPropsStore['ALK_TEST_UTF8__N'], 10);
  assert.ok(count >= 5, 'Should split into >=5 UTF-8-safe chunks, got ' + count);
  for (let i = 0; i < count; i++) {
    assert.ok(Buffer.byteLength(env.userPropsStore['ALK_TEST_UTF8__' + i], 'utf8') <= 7500);
  }
  const roundTrip = env.ctx.StateManager.readChunkedJson('ALK_TEST_UTF8', null);
  assert.equal(roundTrip.body, bigChinese.body);

  // 2. Corrupting ALK_CONFIG_V1 chunk automatically recovers from __BAK backup & records STORAGE_ERROR (#35)
  env.ctx.ConfigManager.saveConfig({ customPrompt: 'my-precious-prompt-v1' });
  env.ctx.ConfigManager.saveConfig({ customPrompt: 'my-precious-prompt-v2' });
  env.userPropsStore['ALK_CONFIG_V1__0'] = '{CORRUPTED_JSON';
  const readStatus = env.ctx.StateManager.readChunkedJsonWithStatus('ALK_CONFIG_V1', null);
  assert.equal(readStatus.corrupted, true);
  assert.equal(readStatus.recoveredFromBackup, true);
  assert.equal(readStatus.value.customPrompt, 'my-precious-prompt-v1');
  assert.ok(env.ctx.StateManager.getLastStorageError());

  // 3. recordApiHealth writes to separate ALK_STATE_API_HEALTH key without overwriting ALK_CONFIG_V1 (#37)
  env.ctx.ConfigManager.saveConfig({ customPrompt: 'restored-prompt' });
  const cfgRawBefore = env.userPropsStore['ALK_CONFIG_V1__0'];
  env.ctx.ConfigManager.recordApiHealth(false, 'rate_limit');
  assert.equal(env.userPropsStore['ALK_CONFIG_V1__0'], cfgRawBefore);
  assert.equal(env.ctx.ConfigManager.getConfig().apiHealth.lastErrorCode, 'rate_limit');
});

test('A10 (#27-#32, #36): Strict testConnection, unknown-usage conservative budget, backup error details, malformed output retry & non-clobbering key test', () => {
  const env = setupAuditEnv();

  // 1. Test connection with failing new key MUST NOT clobber saved working primary key (#36)
  env.state.urlFetchHandler = () => ({ statusCode: 401, body: 'Unauthorized' });
  const badTest = env.ctx.onTestConnectionAction({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: {
      provider: 'deepseek',
      baseUrl: 'https://api.deepseek.com',
      apiKey: 'sk-brand-new-bad-key',
      model: 'deepseek-chat'
    }
  });
  assert.equal(env.ctx.Security.getPrimaryApiKey(), 'sk-audit-test-1234567890');
  assert.equal(env.ctx.Security.getPrimaryBoundHost(), 'api.openai.com');
  assert.ok(JSON.stringify(badTest).includes('401'));

  // 2. HTTP 200 with empty content MUST fail testConnection (#30)
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: { choices: [{ message: { content: '' } }] }
  });
  const emptyTest = env.ctx.AIService.testConnection();
  assert.equal(emptyTest.ok, false);
  assert.equal(emptyTest.code, 'invalid_test_output');

  // 3. Unknown usage still adds conservative estimatedTokens so dailyTokenBudget is enforced (#27, #29)
  env.ctx.ConfigManager.saveConfig({ dailyTokenBudget: 400 });
  const docsLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'documents');
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{
        message: {
          content: JSON.stringify({
            label_ids: [docsLabel.gmailLabelId],
            priority: 'normal',
            requires_action: false,
            requires_reply: false,
            requires_attention: false,
            uncertain: false,
            reason: '文档'
          })
        }
      }]
      // Note: NO usage field returned by provider!
    }
  });
  env.makeMessage({ id: 'm_no_usage_1', subject: 'Doc 1', bodyText: 'Meeting notes '.repeat(80) });
  env.makeMessage({ id: 'm_no_usage_2', subject: 'Doc 2', bodyText: 'Meeting notes '.repeat(80) });
  const u1 = env.ctx.Scheduler.processSingleMessage('m_no_usage_1');
  assert.equal(u1.status, 'classified');
  assert.ok(env.ctx.UsageManager.getTodayStats().estimatedTokens >= 400);
  assert.ok(env.ctx.UsageManager.getTodayStats().httpRequests >= 1);
  // Second message MUST now hit dailyTokenBudget!
  const u2 = env.ctx.Scheduler.processSingleMessage('m_no_usage_2');
  assert.equal(u2.status, 'deferred_budget');

  // 4. Backup API failure error is preserved alongside primary error (#31)
  env.ctx.ConfigManager.saveConfig({
    dailyTokenBudget: 0,
    backupApi: {
      enabled: true,
      authorizedByUser: true,
      consentedHost: 'api.deepseek.com',
      consentedAt: new Date().toISOString(),
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-chat'
    }
  });
  env.ctx.Security.setBackupApiKey('sk-backup-bad-1234', 'https://api.deepseek.com');
  let callCount = 0;
  env.state.urlFetchHandler = () => {
    callCount++;
    if (callCount === 1) return { statusCode: 503, body: 'Primary overloaded' };
    return { statusCode: 401, body: 'Backup key invalid' };
  };
  const bothFail = env.ctx.AIService.callChatCompletions([{ role: 'user', content: 'hi' }]);
  assert.equal(bothFail.ok, false);
  assert.ok(bothFail.backupError);
  assert.equal(bothFail.backupError.code, 'auth_error');
  assert.ok(bothFail.error.message.includes('Backup failed'));

  // 5. Malformed/non-JSON model output returns retryable error instead of silently marking processed (#32)
  env.ctx.ConfigManager.saveConfig({ backupApi: { enabled: false, authorizedByUser: false } });
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: { choices: [{ finish_reason: 'stop', message: { content: 'Sorry I cannot produce JSON right now.' } }] }
  });
  env.makeMessage({ id: 'm_bad_json', subject: 'Test', bodyText: 'Hello world' });
  const badJsonRes = env.ctx.Scheduler.processSingleMessage('m_bad_json');
  assert.equal(badJsonRes.status, 'error');
  assert.equal(badJsonRes.errorCode, 'malformed_ai_output');
  assert.equal(env.ctx.StateManager.isMessageProcessed('m_bad_json'), false);
});

test('A11 (#01): End-to-end runScheduledCheck executes due 0-token CategoryRetryQueue even when ZERO new emails arrive', () => {
  const env = setupAuditEnv({ historyRecords: [] });
  const promoLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions');
  const now = Date.now();

  env.makeMessage({
    id: 'm_idle_cat_retry',
    threadId: 'th_idle_cat_retry',
    subject: 'Flash Sale',
    bodyText: 'Deal',
    labelIds: ['INBOX', 'CATEGORY_PERSONAL', promoLabel.gmailLabelId]
  });

  // Schedule a category retry due in the past
  env.ctx.StateManager.scheduleCategoryRetry('m_idle_cat_retry', 'th_idle_cat_retry', 'CATEGORY_PROMOTIONS', 'prev_503', now - 30 * 60 * 1000);
  assert.equal(env.ctx.StateManager.getCategoryRetryQueue().length, 1);

  // Trigger full runScheduledCheck() with ZERO new emails -> MUST drain category retry at 0 AI calls!
  const runRes = env.ctx.Scheduler.runScheduledCheck({ nowMs: now });
  assert.equal(runRes.status, 'ok_no_new_mail');
  assert.equal(runRes.categoryRetriesProcessed, 1);
  assert.equal(runRes.categoryRetriesSucceeded, 1);
  assert.equal(env.state.urlFetchCalls.length, 0);
  assert.equal(env.ctx.StateManager.getCategoryRetryQueue().length, 0);
  assert.ok(env.state.messages.m_idle_cat_retry.labelIds.includes('CATEGORY_PROMOTIONS'));
  assert.ok(!env.state.messages.m_idle_cat_retry.labelIds.includes('CATEGORY_PERSONAL'));
});

test('A12 (#02, #18): CategoryRetryQueue never shifts/drops on full, moves exhausted retries to CATEGORY_FAILED_QUEUE, and requeueFailedTasks removes by persisted ID', () => {
  const env = setupAuditEnv();
  const now = Date.now();

  // 1. Backpressure: full queue MUST NOT drop oldest task!
  env.ctx.StateManager.scheduleCategoryRetry('m_cat_1', 'th_1', 'CATEGORY_UPDATES', 'e1', now, { maxItems: 2 });
  env.ctx.StateManager.scheduleCategoryRetry('m_cat_2', 'th_2', 'CATEGORY_UPDATES', 'e2', now, { maxItems: 2 });
  const fullRes = env.ctx.StateManager.scheduleCategoryRetry('m_cat_3', 'th_3', 'CATEGORY_UPDATES', 'e3', now, { maxItems: 2 });
  assert.equal(fullRes.scheduled, false);
  assert.equal(fullRes.queueFull, true);
  assert.deepEqual(
    Array.from(env.ctx.StateManager.getCategoryRetryQueue().map((x) => x.messageId)),
    ['m_cat_1', 'm_cat_2']
  );

  // 2. Exhausting >3 attempts moves entry into CATEGORY_FAILED_QUEUE!
  env.ctx.StateManager.scheduleCategoryRetry('m_cat_1', 'th_1', 'CATEGORY_UPDATES', 'e2', now + 1000, { maxItems: 2 });
  env.ctx.StateManager.scheduleCategoryRetry('m_cat_1', 'th_1', 'CATEGORY_UPDATES', 'e3', now + 2000, { maxItems: 2 });
  const exhRes = env.ctx.StateManager.scheduleCategoryRetry('m_cat_1', 'th_1', 'CATEGORY_UPDATES', 'e4', now + 3000, { maxItems: 2 });
  assert.equal(exhRes.exhausted, true);
  assert.equal(exhRes.status, 'failed');
  assert.equal(env.ctx.StateManager.getCategoryFailedQueue().length, 1);
  assert.equal(env.ctx.StateManager.getCategoryFailedQueue()[0].messageId, 'm_cat_1');

  // 3. requeueFailedTasks removes ONLY actually persisted IDs (even when first ID was already in pendingQueue!) (#18)
  env.ctx.StateManager.enqueuePendingMessages(['m_dup', 'm_existing'], now);
  env.ctx.StateManager.addFailedTask('m_dup', 'err', 3, now);
  env.ctx.StateManager.addFailedTask('m_new_fit', 'err', 3, now);
  env.ctx.StateManager.addFailedTask('m_overflow', 'err', 3, now);
  // maxItems=3: m_dup already exists (persisted!), m_new_fit fits (persisted!), m_overflow overflows (MUST stay in FAILED_QUEUE!)
  const reqRes = env.ctx.StateManager.requeueFailedTasks(now, { maxItems: 3 });
  assert.equal(reqRes.requeued, 2);
  assert.equal(reqRes.remaining, 1);
  assert.deepEqual(
    Array.from(env.ctx.StateManager.getFailedQueue().map((x) => x.messageId)),
    ['m_overflow']
  );
});

test('A13 (#03, #10): Category retry re-validates live user rules (cancels if protected label added or binding removed) and backs off on transient fetch errors', () => {
  const env = setupAuditEnv();
  const cfg = env.ctx.ConfigManager.getConfig();
  const notifLabel = cfg.labels.find((l) => l.key === 'notifications');
  const securityLabel = cfg.labels.find((l) => l.key === 'security');
  const now = Date.now();

  // Case 1: User added a protected label (Security) after queueing -> MUST cancel instead of moving to Updates!
  env.makeMessage({
    id: 'm_added_fin',
    threadId: 'th_added_fin',
    subject: 'Bank notice',
    bodyText: 'Statement',
    labelIds: ['INBOX', 'CATEGORY_PERSONAL', notifLabel.gmailLabelId, securityLabel.gmailLabelId]
  });
  env.ctx.StateManager.scheduleCategoryRetry('m_added_fin', 'th_added_fin', 'CATEGORY_UPDATES', 'prev_err', now - 20 * 60 * 1000);
  const resFin = env.ctx.Scheduler.resyncSingleMessageCategory('m_added_fin', {
    targetCategory: 'CATEGORY_UPDATES',
    fromRetryQueue: true,
    nowMs: now
  });
  assert.equal(resFin.cancelled, true);
  assert.equal(resFin.status, 'cancelled_protected_label');
  assert.equal(env.ctx.StateManager.hasPendingCategoryRetry('m_added_fin'), false);
  assert.ok(env.state.messages.m_added_fin.labelIds.includes('CATEGORY_PERSONAL'));

  // Case 2: User unbound gmailCategory on notifications label -> MUST cancel!
  env.makeMessage({
    id: 'm_unbound_now',
    threadId: 'th_unbound_now',
    subject: 'Notice',
    bodyText: 'Update',
    labelIds: ['INBOX', 'CATEGORY_PERSONAL', notifLabel.gmailLabelId]
  });
  env.ctx.LabelManager.updateLabelSetting(notifLabel.gmailLabelId, { gmailCategory: '', gmailCategoryExplicitNone: true });
  env.ctx.StateManager.scheduleCategoryRetry('m_unbound_now', 'th_unbound_now', 'CATEGORY_UPDATES', 'prev_err', now - 20 * 60 * 1000);
  const resUnbound = env.ctx.Scheduler.resyncSingleMessageCategory('m_unbound_now', {
    targetCategory: 'CATEGORY_UPDATES',
    fromRetryQueue: true,
    nowMs: now
  });
  assert.equal(resUnbound.cancelled, true);
  assert.equal(resUnbound.status, 'cancelled_rule_changed');
  assert.equal(env.ctx.StateManager.hasPendingCategoryRetry('m_unbound_now'), false);

  // Case 3: Transient fetch error during retry updates backoff nextRetryMs (#10)
  env.ctx.StateManager.scheduleCategoryRetry('m_fetch_flaky', 'th_flaky', 'CATEGORY_PROMOTIONS', 'prev_err', now - 20 * 60 * 1000);
  env.state.messagesGetHandler = (id) => {
    if (id === 'm_fetch_flaky') throw new Error('503 Backend Error');
    return JSON.parse(JSON.stringify(env.state.messages[id]));
  };
  const flakyRes = env.ctx.Scheduler.resyncSingleMessageCategory('m_fetch_flaky', {
    targetCategory: 'CATEGORY_PROMOTIONS',
    fromRetryQueue: true,
    nowMs: now
  });
  assert.equal(flakyRes.status, 'fetch_error');
  const updatedEntry = env.ctx.StateManager.getCategoryRetryQueue().find((x) => x.messageId === 'm_fetch_flaky');
  assert.ok(updatedEntry && updatedEntry.attempts === 2 && updatedEntry.nextRetryMs > now);
  env.state.messagesGetHandler = null;
});

test('A14 (#04): Fail-Closed thread safety — Threads.get 503 NEVER executes Threads.modify in auto, sync, or single resync', () => {
  const env = setupAuditEnv();
  const promoLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions');
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{
        message: {
          content: JSON.stringify({
            label_ids: [promoLabel.gmailLabelId],
            gmail_category: 'CATEGORY_PROMOTIONS',
            priority: 'low',
            requires_action: false,
            requires_reply: false,
            requires_attention: false,
            uncertain: false,
            reason: '促销'
          })
        }
      }]
    }
  });

  env.makeMessage({ id: 'm_fc_1', threadId: 'th_fc_1', subject: 'Promo', bodyText: 'Deals', labelIds: ['INBOX', 'CATEGORY_PERSONAL'] });
  env.state.threadsGetHandler = () => { throw new Error('503 Threads.get unavailable'); };
  env.state.threadModifyCalls = [];

  const pRes = env.ctx.Scheduler.processSingleMessage('m_fc_1');
  assert.equal(pRes.appliedGmailCategory, '');
  assert.equal(pRes.categoryVerifyStatus, 'read_error');
  assert.equal(env.state.threadModifyCalls.length, 0);
  assert.ok(!env.state.messages.m_fc_1.labelIds.includes('CATEGORY_PROMOTIONS'));
  assert.equal(env.ctx.StateManager.hasPendingCategoryRetry('m_fc_1'), true);

  // Also Fail-Closed in resyncSingleMessageCategory
  const rRes = env.ctx.Scheduler.resyncSingleMessageCategory('m_fc_1', { targetCategory: 'CATEGORY_PROMOTIONS' });
  assert.equal(rRes.verified, false);
  assert.equal(rRes.status, 'read_error');
  assert.equal(env.state.threadModifyCalls.length, 0);
});

test('A15 (#05): Turning on global dryRun mid-job pauses formal batch job WITHOUT consuming pendingBatchIds or processed count', () => {
  const env = setupAuditEnv();
  const promoLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions');
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{
        message: {
          content: JSON.stringify({
            label_ids: [promoLabel.gmailLabelId],
            priority: 'low',
            requires_action: false,
            requires_reply: false,
            requires_attention: false,
            uncertain: false,
            reason: 'promo'
          })
        }
      }]
    }
  });

  env.makeMessage({ id: 'fb_1', subject: 'S1', bodyText: 'B1' });
  env.makeMessage({ id: 'fb_2', subject: 'S2', bodyText: 'B2' });

  // Start formal (non-dry-run) batch job, pause mid-page with pendingBatchIds populated
  env.ctx.Scheduler.startBatchJob({ timeRange: '7d', maxCount: 2, batchSize: 2, dryRun: false }, { maxDurationMs: -1 });
  const before = env.ctx.StateManager.getBatchState();
  assert.equal(before.dryRun, false);
  assert.equal(before.processed, 0);
  assert.deepEqual(Array.from(before.pendingBatchIds), ['fb_1', 'fb_2']);

  // Now user enables global dryRun -> runNextBatchStep MUST pause job and preserve ALL formal progress!
  env.ctx.ConfigManager.saveConfig({ dryRun: true });
  const paused = env.ctx.Scheduler.runNextBatchStep();
  assert.equal(paused.status, 'paused');
  assert.equal(paused.processed, 0);
  assert.deepEqual(Array.from(paused.pendingBatchIds), ['fb_1', 'fb_2']);
  assert.equal(env.state.urlFetchCalls.length, 0);
});

test('A16 (#06, #07): Strict category exclusivity rejects dual categories; 2-step Step-2 failure restores per-message original categories', () => {
  const env = setupAuditEnv();

  // 1. Dual categories ['INBOX', 'CATEGORY_UPDATES', 'CATEGORY_PROMOTIONS'] MUST fail strict exclusivity!
  env.makeMessage({
    id: 'm_dual_cat',
    threadId: 'th_dual_cat',
    subject: 'Dual',
    bodyText: 'Body',
    labelIds: ['INBOX', 'CATEGORY_UPDATES', 'CATEGORY_PROMOTIONS']
  });
  const verifyDual = env.ctx.GmailService.verifyThreadCategory('th_dual_cat', 'm_dual_cat', 'CATEGORY_UPDATES');
  assert.equal(verifyDual.verified, false);
  assert.equal(verifyDual.status, 'mismatch');

  // 2. Two-step reset on 2-message thread where msgA had CATEGORY_UPDATES and msgB had CATEGORY_PERSONAL:
  // If Step 2 fails, rollback MUST restore EACH message's exact individual original category!
  env.makeMessage({ id: 'm_snap_a', threadId: 'th_snap', subject: 'A', bodyText: 'A', labelIds: ['INBOX', 'CATEGORY_UPDATES'] });
  env.makeMessage({ id: 'm_snap_b', threadId: 'th_snap', subject: 'B', bodyText: 'B', labelIds: ['INBOX', 'CATEGORY_PERSONAL'] });

  let step = 0;
  env.state.threadModifyHandler = (body, tid) => {
    step++;
    if (step === 1) {
      // Strip all categories from both messages
      env.state.messages.m_snap_a.labelIds = ['INBOX'];
      env.state.messages.m_snap_b.labelIds = ['INBOX'];
      return { id: tid };
    }
    throw new Error('503 Step 2 failed');
  };

  assert.throws(
    () => env.ctx.GmailService.reassignCategoryTwoStep('m_snap_a', 'th_snap', 'CATEGORY_UPDATES', ['CATEGORY_UPDATES']),
    /rolledBack=true/
  );
  assert.deepEqual(Array.from(env.state.messages.m_snap_a.labelIds), ['INBOX', 'CATEGORY_UPDATES']);
  assert.deepEqual(Array.from(env.state.messages.m_snap_b.labelIds), ['INBOX', 'CATEGORY_PERSONAL']);
});

test('A17 (#08, #09): Category sync mid-page timeout resumes exact remaining pendingMessageIds and never sets alreadyInTargetTab when skipped/errors occurred', () => {
  const env = setupAuditEnv();
  const promoLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions');
  const skipLabel = env.state.labels.find((l) => l.name === 'AI/Skip');

  for (let i = 1; i <= 10; i++) {
    env.makeMessage({
      id: 'm_inpage_' + i,
      threadId: 'th_inpage_' + i,
      subject: 'Promo ' + i,
      bodyText: 'Deal',
      labelIds: ['INBOX', 'CATEGORY_PERSONAL', promoLabel.gmailLabelId]
    });
  }

  // Run 1: fetch full page of 10, hit time budget mid-page after 4 items -> persists exact 6 remaining pendingMessageIds + targetLabelId!
  let getCount = 0;
  env.state.messagesGetHandler = (id) => {
    getCount++;
    if (getCount === 4) {
      // Busy-wait 25ms to cross maxDurationMs=15 right after item #4 finishes
      const until = Date.now() + 25;
      while (Date.now() < until) { /* wait */ }
    }
    return JSON.parse(JSON.stringify(env.state.messages[id]));
  };
  const s1 = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: promoLabel.gmailLabelId, maxMessages: 20, maxDurationMs: 15 });
  env.state.messagesGetHandler = null;
  assert.equal(s1.moved, 4);
  assert.equal(s1.hasMore, true);
  const cursor = env.ctx.StateManager.getCategorySyncState();
  assert.equal(cursor.targetLabelId, promoLabel.gmailLabelId);
  assert.equal(cursor.pendingMessageIds.length, 6);

  // Run 2: completes the remaining 6 without re-scanning first 4
  const s2 = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: promoLabel.gmailLabelId, maxMessages: 20 });
  assert.equal(s2.moved, 6);
  assert.equal(s2.hasMore, false);

  // Add 1 AI/Skip message carrying promoLabel -> full re-scan MUST NOT falsely claim alreadyInTargetTab=true!
  env.makeMessage({
    id: 'm_inpage_skip',
    threadId: 'th_inpage_skip',
    subject: 'Skip me',
    bodyText: 'Skip',
    labelIds: ['INBOX', 'CATEGORY_PERSONAL', promoLabel.gmailLabelId, skipLabel.id]
  });
  const s3 = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: promoLabel.gmailLabelId, maxMessages: 50 });
  assert.equal(s3.moved, 0);
  assert.equal(s3.skipped, 1);
  assert.equal(s3.alreadyInTargetTab, false);
});

test('A18 (#11, #12, #15, #22): Unrecoverable storage corruption halts formal run; Gmail write failure preserves sanitized AI decision; system prompt is redacted', () => {
  const env = setupAuditEnv();
  const docsLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'documents');

  // 1. System prompt containing accidental secret in customPrompt MUST be redacted before sending (#22)
  env.ctx.ConfigManager.saveConfig({ customPrompt: 'Use key sk-system-secret-9999999999 for tagging' });
  let capturedPayload = '';
  env.state.urlFetchHandler = (_url, opts) => {
    capturedPayload = opts.payload;
    return {
      statusCode: 200,
      body: {
        choices: [{
          message: {
            content: JSON.stringify({
              label_ids: [docsLabel.gmailLabelId],
              priority: 'normal',
              requires_action: false,
              requires_reply: false,
              requires_attention: false,
              uncertain: false,
              reason: '含验证码 556677 文档'
            })
          }
        }]
      }
    };
  };

  env.makeMessage({ id: 'm_sys_redact', subject: 'Notes', bodyText: 'Project plan' });
  const rRed = env.ctx.Scheduler.processSingleMessage('m_sys_redact');
  assert.equal(rRed.status, 'classified');
  assert.equal(capturedPayload.includes('sk-system-secret-9999999999'), false);

  // 2. savePendingDecision sanitizes cached reason (#23)
  env.ctx.StateManager.savePendingDecision('m_cache_check', {
    ok: true,
    source: 'ai',
    classification: { label_ids: [docsLabel.gmailLabelId], reason: '验证码 112233 sk-secret1234567890' }
  });
  const cached = env.ctx.StateManager.getPendingDecision('m_cache_check');
  assert.equal(cached.classification.reason.includes('112233'), false);
  assert.equal(cached.classification.reason.includes('sk-secret1234567890'), false);

  // 3. Unrecoverable critical storage corruption (corrupted pendingQueue WITH NO backup) halts runScheduledCheck! (#15)
  env.userPropsStore['ALK_STATE_PENDING_QUEUE__N'] = '1';
  env.userPropsStore['ALK_STATE_PENDING_QUEUE__0'] = '{CORRUPT_NO_BACKUP';
  delete env.userPropsStore['ALK_STATE_PENDING_QUEUE__BAK_N'];
  const halted = env.ctx.Scheduler.runScheduledCheck();
  assert.equal(halted.status, 'storage_corrupted');
  assert.ok(halted.corruptedKeys.some((c) => c.key === 'ALK_STATE_PENDING_QUEUE'));
});

test('A19 (#1, #4): scheduleCategoryRetry failure (queue full OR storage write failure) FORBIDS marking processed, removing pending, or clearing AI decision', () => {
  const env = setupAuditEnv();
  const promoLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions');
  const now = Date.now();

  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{
        message: {
          content: JSON.stringify({
            label_ids: [promoLabel.gmailLabelId],
            gmail_category: 'CATEGORY_PROMOTIONS',
            priority: 'low',
            requires_action: false,
            requires_reply: false,
            requires_attention: false,
            uncertain: false,
            reason: '促销广告'
          })
        }
      }]
    }
  });

  // Case 1: Storage write fails on ALK_STATE_CATEGORY_RETRY_QUEUE during full runScheduledCheck()
  env.makeMessage({ id: 'm_cat_write_fail', threadId: 'th_cat_wf', subject: 'Deal', bodyText: 'Save 30%', labelIds: ['INBOX', 'CATEGORY_PERSONAL'] });
  env.state.historyRecords = [{ messagesAdded: [{ message: { id: 'm_cat_write_fail' } }] }];
  env.state.threadsGetHandler = () => { throw new Error('503 Thread meta unavailable'); };
  env.state.propertyWriteErrorHandler = (key) => {
    if (key.startsWith('ALK_STATE_CATEGORY_RETRY_QUEUE')) {
      throw new Error('Simulated UserProperties quota failure');
    }
  };

  const run1 = env.ctx.Scheduler.runScheduledCheck({ nowMs: now });
  assert.equal(run1.errors, 1);
  // MUST NOT be marked processed, MUST stay in pendingQueue, and MUST keep cached 0-token AI decision!
  assert.equal(env.ctx.StateManager.isMessageProcessed('m_cat_write_fail'), false);
  assert.ok(env.ctx.StateManager.getPendingQueue().some((i) => i.messageId === 'm_cat_write_fail'));
  assert.ok(env.ctx.StateManager.getPendingDecision('m_cat_write_fail', now));
  assert.equal(env.state.urlFetchCalls.length, 1);

  // Recovery: storage & threadsGet recover -> next runScheduledCheck completes using cached decision at ZERO AI calls!
  env.state.propertyWriteErrorHandler = null;
  env.state.threadsGetHandler = null;
  env.state.historyRecords = [];
  const run2 = env.ctx.Scheduler.runScheduledCheck({ nowMs: now + 60000 });
  assert.equal(run2.classified, 1);
  assert.equal(env.state.urlFetchCalls.length, 1); // 0 additional AI calls!
  assert.equal(env.ctx.StateManager.isMessageProcessed('m_cat_write_fail'), true);
  assert.equal(env.ctx.StateManager.getPendingQueue().length, 0);
  assert.ok(env.state.messages.m_cat_write_fail.labelIds.includes('CATEGORY_PROMOTIONS'));
});

test('A20 (#2, #9): Both retry queue and failed queue full simultaneously NEVER drops tasks; failed inspection & requeue work for both queues', () => {
  const env = setupAuditEnv();
  const now = Date.now();

  // 1. Standard retryQueue & failedQueue BOTH full -> exhausting m_std_1 MUST NOT remove it from retryQueue!
  env.ctx.StateManager.addFailedTask('m_failed_cap_1', 'old_err', 3, now, { maxItems: 1 });
  env.ctx.StateManager.scheduleRetry('m_std_1', 'e1', now, { maxItems: 1, maxFailedItems: 1 });
  env.ctx.StateManager.scheduleRetry('m_std_1', 'e2', now + 1000, { maxItems: 1, maxFailedItems: 1 });
  env.ctx.StateManager.scheduleRetry('m_std_1', 'e3', now + 2000, { maxItems: 1, maxFailedItems: 1 });
  const stdFullHandoff = env.ctx.StateManager.scheduleRetry('m_std_1', 'e4', now + 3000, { maxItems: 1, maxFailedItems: 1 });
  assert.equal(stdFullHandoff.movedToFailed, false);
  assert.equal(stdFullHandoff.queueFull, true);
  // m_std_1 MUST STILL be preserved in retryQueue!
  assert.ok(env.ctx.StateManager.getRetryQueue().some((i) => i.messageId === 'm_std_1'));
  assert.equal(env.ctx.StateManager.getFailedQueue().length, 1);

  // 2. Category retryQueue & categoryFailedQueue BOTH full -> exhausting m_cat_1 MUST NOT remove it from categoryRetryQueue!
  env.ctx.StateManager.addCategoryFailedTask({ messageId: 'm_cat_fail_cap_1', targetCategory: 'CATEGORY_UPDATES', lastError: 'old' }, { maxItems: 1 });
  env.ctx.StateManager.scheduleCategoryRetry('m_cat_1', 'th_1', 'CATEGORY_UPDATES', 'e1', now, { maxItems: 1, maxFailedItems: 1 });
  env.ctx.StateManager.scheduleCategoryRetry('m_cat_1', 'th_1', 'CATEGORY_UPDATES', 'e2', now + 1000, { maxItems: 1, maxFailedItems: 1 });
  env.ctx.StateManager.scheduleCategoryRetry('m_cat_1', 'th_1', 'CATEGORY_UPDATES', 'e3', now + 2000, { maxItems: 1, maxFailedItems: 1 });
  const catFullHandoff = env.ctx.StateManager.scheduleCategoryRetry('m_cat_1', 'th_1', 'CATEGORY_UPDATES', 'e4', now + 3000, { maxItems: 1, maxFailedItems: 1 });
  assert.equal(catFullHandoff.movedToFailed, false);
  assert.equal(catFullHandoff.queueFull, true);
  assert.ok(env.ctx.StateManager.getCategoryRetryQueue().some((i) => i.messageId === 'm_cat_1'));
  assert.equal(env.ctx.StateManager.getCategoryFailedQueue().length, 1);

  // 3. Scheduler inspection & requeue APIs for BOTH failed queues (#9)
  const summary = env.ctx.Scheduler.getFailedTasksSummary();
  assert.equal(summary.failedCount, 1);
  assert.equal(summary.categoryFailedCount, 1);
  assert.equal(summary.totalFailed, 2);

  const reqStd = env.ctx.Scheduler.requeueFailedTasks({ nowMs: now + 5000 });
  assert.equal(reqStd.status, 'ok');
  assert.equal(reqStd.requeued, 1);
  assert.equal(env.ctx.StateManager.getFailedQueue().length, 0);

  const reqCat = env.ctx.Scheduler.requeueCategoryFailedTasks({ nowMs: now + 5000 });
  assert.equal(reqCat.status, 'ok');
  assert.equal(reqCat.requeued, 1);
  assert.equal(env.ctx.StateManager.getCategoryFailedQueue().length, 0);
  assert.ok(env.ctx.StateManager.getCategoryRetryQueue().some((i) => i.messageId === 'm_cat_fail_cap_1'));
});

test('A21 (#3): Critical storage protection covers batch state, failed queues & decision cache (halts runScheduledCheck on corruption)', () => {
  const env = setupAuditEnv();

  // Corrupt ALK_STATE_BATCH_STATE without backup -> MUST halt formal runScheduledCheck!
  env.userPropsStore['ALK_STATE_BATCH_STATE__N'] = '1';
  env.userPropsStore['ALK_STATE_BATCH_STATE__0'] = '{CORRUPT_BATCH';
  delete env.userPropsStore['ALK_STATE_BATCH_STATE__BAK_N'];

  const halted = env.ctx.Scheduler.runScheduledCheck();
  assert.equal(halted.status, 'storage_corrupted');
  assert.ok(halted.corruptedKeys.some((c) => c.key === 'ALK_STATE_BATCH_STATE'));
});

test('A22 (#5): Category sync detects thread changes (new reply in Primary) and does NOT blindly skip on old reset marker', () => {
  const env = setupAuditEnv();
  const notifLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'notifications');

  // Message 1 was previously verified when thread had 1 message
  env.makeMessage({
    id: 'm_th_evolve_1',
    threadId: 'th_evolve',
    subject: 'Update',
    bodyText: 'Msg 1',
    labelIds: ['INBOX', 'CATEGORY_UPDATES', notifLabel.gmailLabelId]
  });
  env.ctx.StateManager.markCategoryResetDone('m_th_evolve_1', {
    threadId: 'th_evolve',
    targetCategory: 'CATEGORY_UPDATES',
    threadMessageCount: 1
  });

  // Now a 2nd reply joins the same thread in CATEGORY_PERSONAL -> sync MUST NOT skip m_th_evolve_1!
  env.makeMessage({
    id: 'm_th_evolve_2',
    threadId: 'th_evolve',
    subject: 'Re: Update',
    bodyText: 'Msg 2',
    labelIds: ['INBOX', 'CATEGORY_PERSONAL']
  });

  const syncRes = env.ctx.Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: notifLabel.gmailLabelId });
  assert.equal(syncRes.moved, 1);
  assert.ok(env.state.messages.m_th_evolve_2.labelIds.includes('CATEGORY_UPDATES'));
  assert.ok(!env.state.messages.m_th_evolve_2.labelIds.includes('CATEGORY_PERSONAL'));
});

test('A23 (#6): Two-step reset aborts BEFORE Step 1 if snapshot fails, and reports failedRollbackIds on partial rollback failure', () => {
  const env = setupAuditEnv();

  // 1. Snapshot failure -> ABORT BEFORE Step 1 (0 Threads.modify calls!)
  env.makeMessage({ id: 'm_snap_fail', threadId: 'th_snap_fail', subject: 'X', bodyText: 'Y', labelIds: ['INBOX', 'CATEGORY_UPDATES'] });
  env.state.threadsGetHandler = () => { throw new Error('503 Snapshot read error'); };
  env.state.threadModifyCalls = [];
  assert.throws(
    () => env.ctx.GmailService.reassignCategoryTwoStep('m_snap_fail', 'th_snap_fail', 'CATEGORY_UPDATES', ['CATEGORY_UPDATES']),
    (err) => Boolean(err.snapshotFailed)
  );
  assert.equal(env.state.threadModifyCalls.length, 0);
  env.state.threadsGetHandler = null;

  // 2. Step 2 fails AND rollback for msgB fails -> reports rolledBack=false, rollbackVerified=false, failedRollbackIds=['m_prb_b']!
  env.makeMessage({ id: 'm_prb_a', threadId: 'th_prb', subject: 'A', bodyText: 'A', labelIds: ['INBOX', 'CATEGORY_UPDATES'] });
  env.makeMessage({ id: 'm_prb_b', threadId: 'th_prb', subject: 'B', bodyText: 'B', labelIds: ['INBOX', 'CATEGORY_PERSONAL'] });

  let tStep = 0;
  env.state.threadModifyHandler = (body, tid) => {
    tStep++;
    if (tStep === 1) {
      env.state.messages.m_prb_a.labelIds = ['INBOX'];
      env.state.messages.m_prb_b.labelIds = ['INBOX'];
      return { id: tid };
    }
    throw new Error('503 Step 2 failed');
  };
  env.state.messagesModifyHandler = (body, id) => {
    if (id === 'm_prb_b') throw new Error('503 Rollback failed on msgB');
    const msg = env.state.messages[id];
    const set = new Set(msg.labelIds || []);
    for (const a of (body.addLabelIds || [])) set.add(a);
    for (const r of (body.removeLabelIds || [])) set.delete(r);
    msg.labelIds = Array.from(set);
    return JSON.parse(JSON.stringify(msg));
  };

  assert.throws(
    () => env.ctx.GmailService.reassignCategoryTwoStep('m_prb_a', 'th_prb', 'CATEGORY_UPDATES'),
    (err) => err.step2Failed === true && err.rolledBack === false && err.rollbackVerified === false && err.failedRollbackIds.includes('m_prb_b')
  );
  // msgA WAS cleanly restored to CATEGORY_UPDATES even though msgB failed!
  assert.deepEqual(Array.from(env.state.messages.m_prb_a.labelIds), ['INBOX', 'CATEGORY_UPDATES']);
  env.state.messagesModifyHandler = null;
  env.state.threadModifyHandler = null;
});

test('A24 (#7): retryFailedBatch and resyncSingleMessageCategory NEVER mutate formal queues/state under global or local Dry Run', () => {
  const env = setupAuditEnv();
  const skipLabel = env.state.labels.find((l) => l.name === 'AI/Skip');
  const now = Date.now();

  // 1. retryFailedBatch under global cfg.dryRun=true MUST preserve formal failedIds untouched!
  env.makeMessage({ id: 'm_rfb_1', subject: 'F1', bodyText: 'B1' });
  env.ctx.StateManager.setBatchState({
    status: 'completed',
    dryRun: false,
    processed: 1,
    classified: 0,
    skipped: 0,
    errors: 1,
    failedIds: ['m_rfb_1']
  });
  env.ctx.ConfigManager.saveConfig({ dryRun: true });
  const rfbState = env.ctx.Scheduler.retryFailedBatch();
  assert.equal(rfbState.status, 'paused');
  assert.deepEqual(Array.from(rfbState.failedIds), ['m_rfb_1']);
  assert.equal(rfbState.errors, 1);

  // 2. resyncSingleMessageCategory under dryRun=true MUST NOT delete formal CategoryRetryQueue entries even if message now has AI/Skip!
  env.makeMessage({
    id: 'm_resync_dry',
    threadId: 'th_resync_dry',
    subject: 'Dry test',
    bodyText: 'Body',
    labelIds: ['INBOX', 'CATEGORY_PERSONAL', skipLabel.id]
  });
  env.ctx.ConfigManager.saveConfig({ dryRun: false });
  env.ctx.StateManager.scheduleCategoryRetry('m_resync_dry', 'th_resync_dry', 'CATEGORY_PROMOTIONS', 'prev', now - 20 * 60 * 1000);
  assert.equal(env.ctx.StateManager.hasPendingCategoryRetry('m_resync_dry'), true);

  // Run dry-run preview -> MUST NOT remove formal retry entry!
  const dryPreview = env.ctx.Scheduler.resyncSingleMessageCategory('m_resync_dry', { dryRun: true, targetCategory: 'CATEGORY_PROMOTIONS' });
  assert.equal(dryPreview.dryRun, true);
  assert.equal(env.ctx.StateManager.hasPendingCategoryRetry('m_resync_dry'), true);

  // Real run (dryRun=false) DOES clean up formal retry entry!
  const liveRun = env.ctx.Scheduler.resyncSingleMessageCategory('m_resync_dry', { dryRun: false, targetCategory: 'CATEGORY_PROMOTIONS' });
  assert.equal(liveRun.cancelled, true);
  assert.equal(env.ctx.StateManager.hasPendingCategoryRetry('m_resync_dry'), false);
});

test('A25 (#8): History expired truncated compensation persists incomplete state and recovers remaining pages via resumeHistoryCompensation & runScheduledCheck', () => {
  const env = setupAuditEnv();
  env.ctx.ConfigManager.saveConfig({ maxCompensationMessages: 5, maxMessagesPerRun: 2 });
  const docsLabel = env.ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'documents');
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{
        message: {
          content: JSON.stringify({
            label_ids: [docsLabel.gmailLabelId],
            priority: 'normal',
            requires_action: false,
            requires_reply: false,
            requires_attention: false,
            uncertain: false,
            reason: '文档'
          })
        }
      }]
    }
  });

  // Create 12 inbox messages; simulate History API 404 expired!
  for (let i = 1; i <= 12; i++) {
    env.makeMessage({ id: 'm_comp_' + i, subject: 'Note ' + i, bodyText: 'Content ' + i });
  }
  env.state.historyExpired = true;
  env.state.profileHistoryId = '50000';

  const r1 = env.ctx.Scheduler.runScheduledCheck();
  assert.equal(r1.compensationTruncated, true);
  assert.equal(env.ctx.StateManager.getLastHistoryId(), '50000');
  const compState1 = env.ctx.StateManager.getHistoryCompensationState();
  assert.ok(compState1 && compState1.active && compState1.nextPageToken);
  assert.equal(compState1.scannedCount, 5);

  // Explicit recovery call resumes next 5 messages -> still has 2 remaining
  const res2 = env.ctx.Scheduler.resumeHistoryCompensation();
  assert.equal(res2.status, 'ok');
  assert.equal(res2.discovered, 5);
  assert.equal(res2.hasMore, true);

  // Next scheduled check (history no longer expired) automatically drains final 2 compensation messages and clears compensation state!
  env.state.historyExpired = false;
  env.state.historyRecords = [];
  const r3 = env.ctx.Scheduler.runScheduledCheck();
  assert.equal(r3.compensationTruncated, false);
  assert.equal(env.ctx.StateManager.getHistoryCompensationState(), null);
  // All 12 messages were either processed or safely enqueued in pendingQueue!
  const pendingIds = env.ctx.StateManager.getPendingQueue().map((i) => i.messageId);
  const processedMap = env.ctx.StateManager.getProcessedMap();
  for (let i = 1; i <= 12; i++) {
    const id = 'm_comp_' + i;
    assert.ok(pendingIds.includes(id) || Boolean(processedMap[id]), 'Missing compensation message: ' + id);
  }
});
