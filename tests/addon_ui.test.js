const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnv } = require('./helpers/gasMock');

test('Gmail Add-on UI: 3-step onboarding flow -> Home -> Labels -> Settings -> Contextual manual classify', () => {
  const env = createGasEnv({ userLocale: 'zh-CN', profileHistoryId: '2000' });
  const { ctx } = env;

  // 1. Fresh user opens Gmail Add-on homepage -> sees Onboarding Step 1
  const step1Card = ctx.onGmailHomepage({ commonEventObject: { userLocale: 'zh-CN' } });
  assert.equal(step1Card._type, 'Card');
  assert.ok(step1Card.header.title.includes('欢迎使用'));

  // 2. Submit Step 1 with API Key & test connection -> navigates to Step 2 Label Plan
  env.state.urlFetchHandler = () => ({
    statusCode: 200,
    body: { choices: [{ message: { content: '{"status":"ok"}' } }] }
  });
  const step1Resp = ctx.onOnboardingStep1Submit({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { testConnection: 'true' },
    formInput: {
      language: 'zh-CN',
      provider: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-onboard-secret-9999',
      model: 'gpt-4o-mini'
    }
  });
  assert.equal(ctx.Security.hasPrimaryApiKey(), true);
  assert.equal(ctx.Security.getSecretStatus().maskedPrimaryApiKey, 'sk-on****9999');
  assert.ok(step1Resp.navigation.updateCard.sections.length >= 2);

  // 3. Confirm labels in Step 2 -> navigates to Step 3
  const step2Resp = ctx.onConfirmInitPlanAction({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { mode: 'hybrid', namingStyle: 'zh', fromOnboarding: 'true' },
    formInputs: { confirmedCreateKeys: ['finance', 'orders', 'security'], confirmedExtraIds: [] }
  });
  assert.equal(ctx.ConfigManager.getConfig().labels.length, 3);
  const step3Card = step2Resp.navigation.updateCard;
  assert.ok(step3Card.sections.some((s) => s.header && s.header.includes('第 3 步')));
  assert.ok(step3Card.fixedFooter && step3Card.fixedFooter.primaryButton);

  // 4. Complete Step 3 -> initializes baseline, enables hourly trigger, renders Home
  const step3Resp = ctx.onOnboardingComplete({ commonEventObject: { userLocale: 'zh-CN' } });
  assert.equal(ctx.StateManager.isInitialized(), true);
  assert.equal(ctx.ConfigManager.getConfig().enabled, true);
  assert.equal(env.triggers.length, 1);
  assert.equal(env.triggers[0].intervalHours, 1);
  assert.ok(step3Resp.notification.text.includes('每 1 小时'));
  assert.ok(step3Resp.navigation.updateCard.fixedFooter.primaryButton);

  // 5. Open Labels, Label Detail, Settings, Batch, Logs, Backup, Import/Export, Universal Actions
  const labelsResp = ctx.onOpenLabelsAction({ commonEventObject: { userLocale: 'zh-CN' } });
  assert.equal(labelsResp.navigation.updateCard._type, 'Card');
  assert.ok(labelsResp.navigation.updateCard.fixedFooter.primaryButton);

  const firstLabelId = ctx.ConfigManager.getConfig().labels[0].gmailLabelId;
  const detailResp = ctx.onOpenLabelDetailAction({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { gmailLabelId: firstLabelId }
  });
  assert.ok(detailResp.navigation.pushCard.fixedFooter.primaryButton);

  const settingsResp = ctx.onOpenSettingsAction({ commonEventObject: { userLocale: 'zh-CN' } });
  const settingsCard = settingsResp.navigation.updateCard;
  const advSection = settingsCard.sections.find((s) => s.collapsible === true);
  assert.ok(advSection, 'Advanced Settings section must be collapsible');
  assert.equal(advSection.numUncollapsibleWidgets, 0, 'Advanced Settings must be collapsed by default');
  assert.ok(settingsCard.fixedFooter.primaryButton);

  assert.equal(ctx.onOpenBatchAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.pushCard._type, 'Card');
  assert.equal(ctx.onOpenLogsAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.pushCard._type, 'Card');
  assert.equal(ctx.onOpenBackupApiAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.pushCard._type, 'Card');
  assert.equal(ctx.onOpenImportExportAction({ commonEventObject: { userLocale: 'zh-CN' } }).navigation.pushCard._type, 'Card');
  assert.equal(ctx.onUniversalHomeAction({ commonEventObject: { userLocale: 'zh-CN' } })._type, 'UniversalActionResponse');

  // 6. Contextual trigger when opening an email -> manual classify immediately
  const financeLabel = ctx.ConfigManager.getConfig().labels.find((l) => l.key === 'finance');
  env.makeMessage({
    id: 'ctx_msg_1',
    from: 'billing@cloud.example.com',
    subject: '您的 11 月账单已出',
    bodyText: '本期账单金额 ¥88.00，已自动扣款。',
    labelIds: ['INBOX', 'UNREAD']
  });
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

  const ctxCard = ctx.onGmailMessageOpen({
    commonEventObject: { userLocale: 'zh-CN' },
    gmail: { messageId: 'ctx_msg_1' }
  });
  assert.equal(ctxCard._type, 'Card');

  const manualResp = ctx.onManualClassifyMessage({
    commonEventObject: { userLocale: 'zh-CN' },
    parameters: { messageId: 'ctx_msg_1', dryRun: 'false' }
  });
  assert.ok(env.state.messages.ctx_msg_1.labelIds.includes(financeLabel.gmailLabelId));
  assert.ok(manualResp.notification.text.includes('财务账单'));
});

test('Gmail Add-on UI: English locale renders English interface cleanly', () => {
  const env = createGasEnv({ userLocale: 'en-US' });
  const card = env.ctx.onGmailHomepage({ commonEventObject: { userLocale: 'en-US' } });
  assert.equal(card.header.title, 'Welcome to AI LabelKit');
});
