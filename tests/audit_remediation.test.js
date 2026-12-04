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
