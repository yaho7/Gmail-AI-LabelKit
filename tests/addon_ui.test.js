const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createGasEnv } = require('./helpers/gasMock');

test('UI 2.0: 3-step onboarding enforces consent + Test Connection, then renders Home, Labels (filter/pagination), Settings & 7 Advanced Tools', () => {
  const env = createGasEnv({ userLocale: 'zh-CN', profileHistoryId: '2000' });
  const { ctx } = env;

  // 1. Fresh user opens homepage -> Onboarding Step 1
  const step1Card = ctx.onGmailHomepage({ commonEventObject: { userLocale: 'zh-CN' } });
  assert.equal(step1Card._type, 'Card');
  assert.equal(step1Card.header.title, '欢迎使用 AI LabelKit');
  assert.equal(step1Card.header.subtitle, 'Smart Labels. Clean Inbox.');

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
  assert.ok(step3Card.fixedFooter.primaryButton);

  // 4. Complete Step 3 -> Home card with Active status + FixedFooter
  const step3Resp = ctx.onOnboardingComplete({ commonEventObject: { userLocale: 'zh-CN' } });
  assert.equal(ctx.StateManager.isInitialized(), true);
  assert.equal(ctx.ConfigManager.getConfig().enabled, true);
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
  assert.ok(manualResp.notification.text.includes('财务账单'));

  // Add AI/Skip label via contextual action
  ctx.onAddAiSkipLabelAction({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { messageId: 'ctx_msg_1' }
  });
  const skipLbl = env.state.labels.find((l) => l.name === 'AI/Skip');
  assert.ok(skipLbl && env.state.messages.ctx_msg_1.labelIds.includes(skipLbl.id));
});

test('UI 2.0: English locale renders clean English interface', () => {
  const env = createGasEnv({ userLocale: 'en-US' });
  const card = env.ctx.onGmailHomepage({ commonEventObject: { userLocale: 'en-US' } });
  assert.equal(card.header.title, 'Welcome to AI LabelKit');
  assert.equal(card.header.subtitle, 'Smart Labels. Clean Inbox.');
});

test('UI 2.0 Integrity: Every CardService callback and appsscript.json trigger function exists in Code.gs', () => {
  const env = createGasEnv();
  const srcDir = path.resolve(__dirname, '../src');
  const uiFiles = ['UITheme.gs', 'HomeUI.gs', 'LabelsUI.gs', 'SettingsUI.gs'];
  const referencedFns = new Set();

  for (const file of uiFiles) {
    const content = fs.readFileSync(path.join(srcDir, file), 'utf8');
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
  assert.ok(referencedFns.size >= 25, 'Expected at least 25 wired UI callbacks, found ' + referencedFns.size);
});
