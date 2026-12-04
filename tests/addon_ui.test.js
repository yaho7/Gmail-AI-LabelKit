const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createGasEnv } = require('./helpers/gasMock');

test('UI 2.0: 3-step onboarding enforces consent + Test Connection, then renders Home, Labels (filter/pagination), Settings & 7 Advanced Tools', () => {
  const env = createGasEnv({ userLocale: 'zh-CN', profileHistoryId: '2000' });
  const { ctx } = env;

  // 1. Fresh user opens homepage -> Onboarding Step 1 (no redundant CardHeader)
  const step1Card = ctx.onGmailHomepage({ commonEventObject: { userLocale: 'zh-CN' } });
  assert.equal(step1Card._type, 'Card');
  assert.equal(step1Card.header, undefined);
  assert.ok(step1Card.sections.some((s) => s.header && s.header.includes('步骤 1')));

  // 1b. Submitting without consent is blocked
  const noConsentResp = ctx.onOnboardingStep1Submit({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: {
      language: 'zh-CN',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-onboard-secret-9999',
      model: 'gpt-4o-mini',
      aiDataConsent: 'false'
    }
  });
  assert.ok(noConsentResp.notification.text.includes('同意'));
  assert.equal(env.state.urlFetchCalls.length, 0);

  // 2. Submit Step 1 WITH consent & successful connection test -> navigates to Step 2
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: { choices: [{ message: { content: '{"status":"ok"}' } }] }
  });
  const step1Resp = ctx.onOnboardingStep1Submit({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: {
      language: 'zh-CN',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-onboard-secret-9999',
      model: 'gpt-4o-mini',
      aiDataConsent: 'true'
    }
  });
  assert.equal(ctx.Security.hasPrimaryApiKey(), true);
  assert.equal(ctx.Security.getSecretStatus().primaryBoundHost, 'api.openai.com');
  assert.equal(ctx.ConfigManager.getConfig().aiDataConsent.accepted, true);
  assert.ok(step1Resp.navigation.updateCard.sections.length >= 2);

  // 3. Confirm all 10 labels in Step 2 -> Step 3
  const step2Resp = ctx.onConfirmInitPlanAction({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { mode: 'default', namingStyle: 'zh', fromOnboarding: 'true' },
    formInputs: {
      confirmedCreateKeys: ['finance', 'orders', 'security', 'schedule', 'support', 'documents', 'personal', 'notifications', 'newsletters', 'promotions'],
      confirmedExtraIds: []
    }
  });
  assert.equal(ctx.ConfigManager.getConfig().labels.length, 10);
  const step3Card = step2Resp.navigation.updateCard;
  assert.ok(step3Card.sections.some((s) => s.header && s.header.includes('步骤 3')));
  assert.ok(step3Card.sections[1].widgets.some((w) => w.switchControl && w.switchControl.fieldName === 'onlyPrimaryCategory' && w.switchControl.selected === true));
  assert.ok(step3Card.sections[1].widgets.some((w) => w.switchControl && w.switchControl.fieldName === 'gmailCategoryFallbackEnabled' && w.switchControl.selected === true));
  assert.ok(step3Card.fixedFooter.primaryButton);

  // 4. Complete Step 3 -> Home card with Active status + FixedFooter + Primary-Only & Gmail category fallback enabled by default
  const step3Resp = ctx.onOnboardingComplete({ commonEventObject: { userLocale: 'zh-CN' } });
  assert.equal(ctx.StateManager.isInitialized(), true);
  assert.equal(ctx.ConfigManager.getConfig().enabled, true);
  assert.equal(ctx.ConfigManager.getConfig().onlyPrimaryCategory, true);
  assert.equal(ctx.ConfigManager.getConfig().gmailCategoryFallbackEnabled, true);
  assert.equal(env.triggers.length, 1);
  assert.ok(step3Resp.navigation.updateCard.fixedFooter.primaryButton);

  // 5. Labels pagination & filter test (add 2 extra labels -> 12 total > PAGE_SIZE=10)
  ctx.LabelManager.addCustomLabel('项目/A', 'Project A', 'label_only');
  ctx.LabelManager.addCustomLabel('项目/B', 'Project B', 'label_only');
  const labelsPage0 = ctx.onOpenLabelsAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.updateCard;
  assert.ok(labelsPage0.sections.some((s) => s.header && s.header.includes('1/2')));
  const labelsPage1 = ctx.onLabelsPageChange({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { filter: 'all', page: '1' }
  }).navigation.updateCard;
  assert.ok(labelsPage1.sections.some((s) => s.header && s.header.includes('2/2')));

  // Label detail & options secondary cards
  const firstLabelId = ctx.ConfigManager.getConfig().labels[0].gmailLabelId;
  assert.equal(ctx.onOpenLabelDetailAction({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { gmailLabelId: firstLabelId }
  }).navigation.pushCard._type, 'Card');
  assert.equal(ctx.onOpenLabelOptionsAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.pushCard._type, 'Card');

  // 6. Settings + all 7 Advanced Tool secondary cards
  const settingsCard = ctx.onOpenSettingsAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.updateCard;
  assert.ok(settingsCard.fixedFooter.primaryButton);
  assert.equal(ctx.onOpenBatchAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.pushCard._type, 'Card');
  assert.equal(ctx.onOpenUsageBudgetAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.pushCard._type, 'Card');
  assert.equal(ctx.onOpenPrivacySecurityAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.pushCard._type, 'Card');
  assert.equal(ctx.onOpenLogsAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.pushCard._type, 'Card');
  assert.equal(ctx.onOpenBackupApiAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.pushCard._type, 'Card');
  assert.equal(ctx.onOpenImportExportAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.pushCard._type, 'Card');
  assert.equal(ctx.onOpenResetDataAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.pushCard._type, 'Card');
  assert.equal(ctx.onUniversalHomeAction({ commonEventObject: { userLocale: 'zh-CN' } })._type, 'UniversalActionResponse');
  assert.equal(ctx.onUniversalLabelsAction({ commonEventObject: { userLocale: 'zh-CN' } })._type, 'UniversalActionResponse');
  assert.equal(ctx.onUniversalSettingsAction({ commonEventObject: { userLocale: 'zh-CN' } })._type, 'UniversalActionResponse');

  // 7. Contextual message open NEVER triggers AI automatically; supports Classify + AI/Skip
  const callsBeforeOpen = env.state.urlFetchCalls.length;
  const financeLabel = ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'finance');
  env.makeMessage({
    id: 'ctx_msg_1',
    from: 'billing@cloud.example.com',
    subject: '您的 11 月账单已出',
    bodyText: '本期账单金额 ¥88.00，已自动扣款。',
    labelIds: ['INBOX', 'UNREAD']
  });

  const ctxCard = ctx.onGmailMessageOpen({
    commonEventObject: { userLocale: 'zh-CN' },
    gmail: { messageId: 'ctx_msg_1' }
  });
  assert.equal(ctxCard._type, 'Card');
  assert.equal(env.state.urlFetchCalls.length, callsBeforeOpen); // ZERO AI calls on email open!

  // Manual classify
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [financeLabel.gmailLabelId],
        priority: 'normal',
        requires_action: false,
        requires_reply: false,
        requires_attention: false,
        uncertain: false,
        reason: '月度账单扣款通知'
      }) } }],
      usage: { prompt_tokens: 110, completion_tokens: 35, total_tokens: 145 }
    }
  });
  const manualResp = ctx.onManualClassifyMessage({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { messageId: 'ctx_msg_1', dryRun: 'false' }
  });
  assert.ok(env.state.messages.ctx_msg_1.labelIds.includes(financeLabel.gmailLabelId));
  // Result is rendered inline in the card instead of a bottom snackbar that covers the FixedFooter
  assert.equal(manualResp.notification, undefined);
  assert.ok(manualResp.navigation.updateCard.sections[2].widgets[0].text.includes('财务账单'));

  // Add AI/Skip label via contextual action
  ctx.onAddAiSkipLabelAction({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { messageId: 'ctx_msg_1' }
  });
  const skipLbl = env.state.labels.find((l) => l.name === 'AI/Skip');
  assert.ok(skipLbl && env.state.messages.ctx_msg_1.labelIds.includes(skipLbl.id));
});

test('UI 2.0: English locale renders clean English interface without redundant header', () => {
  const env = createGasEnv({ userLocale: 'en-US' });
  const card = env.ctx.onGmailHomepage({ commonEventObject: { userLocale: 'en-US' } });
  assert.equal(card.header, undefined);
  assert.ok(card.sections.some((s) => s.header === 'Step 1: Connect AI API'));
});

test('UI 2.0 Integrity: Every CardService callback and appsscript.json trigger function exists in Code.gs', () => {
  const env = createGasEnv();
  const srcDir = path.resolve(__dirname, '../src');
  const uiFiles = ['UITheme.gs', 'HomeUI.gs', 'LabelsUI.gs', 'SettingsUI.gs'];
  const referencedFns = new Set();

  for (const file of uiFiles) {
    const content = fs.readFileSync(path.join(srcDir, file), 'utf8');
    // Every CardService.newAction() must enable SPINNER load indicator for mobile & desktop feedback
    const rawActions = content.match(/CardService\.newAction\(\)/g) || [];
    const spinnerActions = content.match(/CardService\.newAction\(\)\.setLoadIndicator\(CardService\.LoadIndicator\.SPINNER\)/g) || [];
    assert.equal(spinnerActions.length, rawActions.length, `All CardService.newAction() in ${file} must set LoadIndicator.SPINNER`);

    const re = /setFunctionName\(\s*'([^']+)'\s*\)/g;
    let m;
    while ((m = re.exec(content)) !== null) {
      referencedFns.add(m[1]);
    }
    const navRe = /navListItem\([^)]*'([^']+Action)'/g;
    while ((m = navRe.exec(content)) !== null) {
      referencedFns.add(m[1]);
    }
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(srcDir, 'appsscript.json'), 'utf8'));
  referencedFns.add(manifest.addOns.common.homepageTrigger.runFunction);
  referencedFns.add(manifest.addOns.gmail.homepageTrigger.runFunction);
  for (const ua of manifest.addOns.common.universalActions) {
    if (ua.runFunction) referencedFns.add(ua.runFunction);
  }
  for (const ct of manifest.addOns.gmail.contextualTriggers) {
    if (ct.onTriggerFunction) referencedFns.add(ct.onTriggerFunction);
  }

  for (const fnName of referencedFns) {
    assert.equal(typeof env.ctx[fnName], 'function', 'Missing global callback function: ' + fnName);
  }
  assert.ok(referencedFns.size >= 29, 'Expected at least 29 wired UI callbacks, found ' + referencedFns.size);
});

test('UI 2.1 Interactions: draft preservation, model quick-pick, label filter/page retention, log filters, backup test & actionable home status', () => {
  const env = createGasEnv({ userLocale: 'zh-CN', profileHistoryId: '3000' });
  const { ctx } = env;

  // Bootstrap initialized state with 12 labels
  ctx.Security.setPrimaryApiKey('sk-primary-12345678', 'https://api.openai.com/v1');
  ctx.ConfigManager.recordAiDataConsent(true, 'api.openai.com');
  ctx.ConfigManager.saveConfig({
    enabled: true,
    dailyTokenBudget: 10000,
    api: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', useJsonMode: true }
  });
  const plan = ctx.LabelManager.buildInitializationPlan('default', 'zh', 'zh-CN');
  ctx.LabelManager.applyInitializationPlan(plan, 'ALL', []);
  ctx.LabelManager.addCustomLabel('项目/Alpha', 'Alpha', 'auto_archive');
  ctx.LabelManager.addCustomLabel('项目/Beta', 'Beta', 'silent_read');
  ctx.StateManager.markInitialized('3000');

  // 1. Settings: Test Connection preserves unsaved draft baseUrl & model instead of wiping form
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: { choices: [{ message: { content: '{"status":"ok"}' } }] }
  });
  const testResp = ctx.onTestConnectionAction({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: {
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4.1-mini',
      checkIntervalHours: '2',
      language: 'zh-CN'
    }
  });
  const settingsAfterTest = testResp.navigation.updateCard;
  const modelWidget = settingsAfterTest.sections[1].widgets.find((w) => w.fieldName === 'model');
  assert.equal(modelWidget.value, 'gpt-4.1-mini');

  // 2. Settings: Model quick-pick updates draft model immediately and clears cache on provider change
  ctx.StateManager.setCachedModels(['gpt-4o-mini', 'gpt-4.1-mini']);
  const pickResp = ctx.onSettingsModelPickAction({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: {
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      pickedModel: 'gpt-4.1-mini'
    }
  });
  const pickedModelWidget = pickResp.navigation.updateCard.sections[1].widgets.find((w) => w.fieldName === 'model');
  assert.equal(pickedModelWidget.value, 'gpt-4.1-mini');
  assert.equal(pickResp.notification, undefined);
  assert.ok(pickResp.navigation.updateCard.sections[1].widgets[0].text.includes('gpt-4.1-mini'));

  ctx.onSettingsProviderChange({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: { provider: 'deepseek' }
  });
  assert.deepEqual(ctx.StateManager.getCachedModels(), []);

  // 3. Labels: automated filter + filter/page retention after saving label detail
  const autoFilterCard = ctx.onLabelsFilterChange({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: { labelFilter: 'automated' }
  }).navigation.updateCard;
  assert.ok(autoFilterCard.sections[2].header.includes('(2)'));

  const page1Card = ctx.onLabelsPageChange({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { filter: 'all', page: '1' }
  }).navigation.updateCard;
  assert.ok(page1Card.sections[2].header.includes('2/2'));

  const targetLbl = ctx.ConfigManager.getConfig().labels[10];
  const saveDetailResp = ctx.onSaveLabelDetailAction({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { gmailLabelId: targetLbl.gmailLabelId, filter: 'all', page: '1' },
    formInput: { label_enabled: 'true', description: 'Updated Alpha', automationLevel: 'auto_archive', colorPresetId: 'keep' }
  });
  assert.ok(saveDetailResp.navigation.updateCard.sections[2].header.includes('2/2'));

  // 4. Protected label detail card displays safety notice
  const secLbl = ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'security');
  const secDetailCard = ctx.onOpenLabelDetailAction({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { gmailLabelId: secLbl.gmailLabelId, filter: 'all', page: '0' }
  }).navigation.pushCard;
  assert.ok(secDetailCard.sections[0].widgets.some((w) => w.text && w.text.includes('受保护')));

  // 5. Logs: filterable by errors / classified & Refresh is primary (not Clear Logs)
  ctx.AppLogger.info('message_classified', { messageId: 'm1', labelNames: ['财务账单'], outcome: 'label_only', reason: 'Invoice' });
  ctx.AppLogger.error('api_failed', { error: 'HTTP 500 timeout' });
  const errLogsCard = ctx.onLogsFilterChange({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: { logFilter: 'errors' }
  }).navigation.updateCard;
  assert.ok(errLogsCard.sections[1].header.includes('(1)'));
  assert.equal(errLogsCard.fixedFooter.primaryButton.onClickAction.functionName, 'onRefreshLogsAction');
  assert.equal(errLogsCard.fixedFooter.secondaryButton.onClickAction.functionName, 'onClearLogsAction');

  // 6. Backup API test connection does NOT clobber primary API health
  ctx.ConfigManager.recordApiHealth(true, '');
  env.state.urlFetchHandler = () => ({ statusCode: 401, body: { error: 'bad backup key' } });
  const backupTestResp = ctx.onTestBackupConnectionAction({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: {
      backupAuthorized: 'true',
      backupEnabled: 'true',
      backupBaseUrl: 'https://api.deepseek.com/v1',
      backupApiKey: 'sk-backup-bad-key',
      backupModel: 'deepseek-chat'
    }
  });
  assert.equal(backupTestResp.notification, undefined);
  assert.ok(backupTestResp.navigation.updateCard.sections[0].widgets.some((w) => w.text && w.text.includes('401')));
  assert.equal(ctx.ConfigManager.getConfig().apiHealth.lastErrorCode, '');

  // 7. Home dashboard: actionable quick-fix button when status has error + queue visibility
  ctx.StateManager.enqueuePendingMessage('m_pending_1', Date.now());
  ctx.ConfigManager.recordApiHealth(false, 'auth_error');
  const homeCard = ctx.HomeUI.buildHomeCard('zh-CN');
  const statusWidgets = homeCard.sections[1].widgets;
  assert.ok(statusWidgets.some((w) => w._type === 'ButtonSet' && w.buttons[0].onClickAction.functionName === 'onOpenSettingsAction'));
  assert.ok(statusWidgets.some((w) => w.topLabel === '待处理队列'));

  // 8. Contextual email card: no duplicate status text when already AI-classified
  env.makeMessage({
    id: 'ctx_dedup_1',
    from: 'billing@example.com',
    subject: 'Monthly Invoice',
    bodyText: 'Amount $20',
    labelIds: ['INBOX']
  });
  ctx.StateManager.markMessageProcessed('ctx_dedup_1');
  const ctxCard = ctx.HomeUI.buildMessageContextCard('ctx_dedup_1', 'zh-CN', null);
  const statusRow = ctxCard.sections[1].widgets.find((w) => w.topLabel === '处理状态');
  assert.ok(statusRow.text.includes('已由 AI 分类'));
  assert.notEqual(statusRow.bottomLabel, '已由 AI 分类');

  // 9. Historical batch: silent background auto-continue & no blocking bottom notification on batch UI actions
  ctx.ConfigManager.saveConfig({
    api: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini', useJsonMode: true }
  });
  ctx.ConfigManager.recordApiHealth(true, '');
  ctx.StateManager.removePendingMessage('m_pending_1');
  const promoLbl = ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'promotions');
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: {
      choices: [{ message: { content: JSON.stringify({
        label_ids: [promoLbl.gmailLabelId],
        priority: 'low',
        requires_action: false,
        requires_reply: false,
        requires_attention: false,
        uncertain: false,
        reason: 'promo'
      }) } }]
    }
  });
  env.makeMessage({ id: 'bg_h1', subject: 'Deal 1', bodyText: 'Sale', labelIds: ['INBOX'] });
  env.makeMessage({ id: 'bg_h2', subject: 'Deal 2', bodyText: 'Sale', labelIds: ['INBOX'] });
  env.makeMessage({ id: 'bg_h3', subject: 'Deal 3', bodyText: 'Sale', labelIds: ['INBOX'] });

  // Start batch with small interactive page (batchSize=1) + autoContinueInBackground=true
  const firstStep = ctx.Scheduler.startBatchJob({
    timeRange: '7d',
    maxCount: 3,
    batchSize: 1,
    dryRun: false,
    autoContinueInBackground: true
  });
  assert.equal(firstStep.status, 'running');
  assert.equal(firstStep.processed, 1);

  // Background trigger (runScheduledCheck) silently finishes the remaining 2 historical emails!
  env.state.historyRecords = [];
  ctx.Scheduler.runScheduledCheck({ manualTrigger: false });
  const afterBg = ctx.StateManager.getBatchState();
  assert.equal(afterBg.status, 'completed');
  assert.equal(afterBg.processed, 3);

  // Batch UI actions never pop a bottom toast over FixedFooter
  const batchUiResp = ctx.onStartBatchAction({
    commonEventObject: { userLocale: 'zh-CN' },
    formInput: { timeRange: '7d', maxCount: '2', batchDryRun: 'true', batchAutoContinue: 'true' }
  });
  assert.equal(batchUiResp.notification, undefined);
});
