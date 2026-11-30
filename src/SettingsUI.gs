/**
 * AI LabelKit - SettingsUI.gs (UI/UX 2.0)
 * - Clean Basic Settings card (Base URL, masked API Key with host-binding warning,
 *   Model ID, Fetch Models, Test Connection, Check Frequency, Language, Save)
 * - Dedicated secondary cards for all 7 Advanced Tools:
 *   1. Historical Email Organizer
 *   2. Token Usage & Budget
 *   3. Privacy & Safety
 *   4. Activity Logs
 *   5. Backup API
 *   6. Import / Export Config
 *   7. Reset & Clear Plugin Data (with explicit danger confirmation)
 */

var SettingsUI = (function () {
  function buildSettingsCard(lang, banner) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var secrets = Security.getSecretStatus();
    var binding = Security.checkKeyHostBinding(cfg.api.baseUrl, false);
    var cachedModels = StateManager.getCachedModels();

    var langInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('languageField'))
      .setFieldName('language')
      .addItem('简体中文', 'zh-CN', cfg.language === 'zh-CN')
      .addItem('English', 'en', cfg.language === 'en');

    var providerInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('providerField'))
      .setFieldName('provider')
      .setOnChangeAction(CardService.newAction().setFunctionName('onSettingsProviderChange'));
    for (var i = 0; i < ConfigManager.PROVIDER_PRESETS.length; i++) {
      var p = ConfigManager.PROVIDER_PRESETS[i];
      providerInput.addItem(p.name, p.id, cfg.api.provider === p.id);
    }

    var intervalInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('intervalField'))
      .setFieldName('checkIntervalHours');
    for (var h = 0; h < ConfigManager.ALLOWED_INTERVAL_HOURS.length; h++) {
      var hrs = ConfigManager.ALLOWED_INTERVAL_HOURS[h];
      intervalInput.addItem(t('everyNHours', { n: hrs }), String(hrs), cfg.checkIntervalHours === hrs);
    }

    var basicSection = CardService.newCardSection().setHeader(t('settingsSubtitle'));

    if (banner && banner.text) {
      basicSection.addWidget(UITheme.noticeBanner(banner.kind || 'warning', banner.text));
    }

    if (secrets.hasPrimaryApiKey && binding.hostMismatch) {
      basicSection.addWidget(UITheme.noticeBanner('warning', t('apiKeyHostChangedWarn', {
        newHost: binding.targetHost || '-',
        oldHost: binding.boundHost || '-'
      })));
    }

    var keyStatusHtml = secrets.hasPrimaryApiKey
      ? UITheme.statusBadge(binding.hostMismatch ? 'warning' : 'success', t('apiKeySaved', {
        masked: secrets.maskedPrimaryApiKey,
        host: secrets.primaryBoundHost || '-'
      }))
      : UITheme.statusBadge('warning', t('apiKeyMissing'));

    basicSection
      .addWidget(providerInput)
      .addWidget(CardService.newTextInput()
        .setFieldName('baseUrl')
        .setTitle(t('baseUrlField'))
        .setValue(cfg.api.baseUrl || ''))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.MEMBERSHIP))
        .setTopLabel('API Key')
        .setText(keyStatusHtml)
        .setWrapText(true))
      .addWidget(CardService.newTextInput()
        .setFieldName('apiKey')
        .setTitle(t('apiKeyField'))
        .setHint(secrets.hasPrimaryApiKey ? secrets.maskedPrimaryApiKey : 'sk-...'))
      .addWidget(CardService.newTextInput()
        .setFieldName('model')
        .setTitle(t('modelField'))
        .setValue(cfg.api.model || ''));

    if (cachedModels.length > 0) {
      var modelPicker = CardService.newSelectionInput()
        .setType(CardService.SelectionInputType.DROPDOWN)
        .setTitle(t('cachedModelsField'))
        .setFieldName('pickedModel')
        .addItem('--', '', true);
      for (var m = 0; m < Math.min(cachedModels.length, 30); m++) {
        modelPicker.addItem(cachedModels[m], cachedModels[m], false);
      }
      basicSection.addWidget(modelPicker);
    }

    basicSection
      .addWidget(CardService.newTextButton()
        .setText(t('btnFetchModels'))
        .setOnClickAction(CardService.newAction().setFunctionName('onFetchModelsAction')))
      .addWidget(CardService.newDivider())
      .addWidget(intervalInput)
      .addWidget(langInput);

    // Advanced Tools directory (clean secondary cards, zero inline form bloat)
    var toolsSection = CardService.newCardSection()
      .setHeader(t('advancedToolsHeader'))
      .addWidget(UITheme.navListItem(t('toolBatchTitle'), t('toolBatchSub'), CardService.Icon.EMAIL, 'onOpenBatchAction'))
      .addWidget(UITheme.navListItem(t('toolUsageTitle'), t('toolUsageSub'), CardService.Icon.DOLLAR, 'onOpenUsageBudgetAction'))
      .addWidget(UITheme.navListItem(t('toolPrivacyTitle'), t('toolPrivacySub'), CardService.Icon.STAR, 'onOpenPrivacySecurityAction'))
      .addWidget(UITheme.navListItem(t('toolLogsTitle'), t('toolLogsSub'), CardService.Icon.DESCRIPTION, 'onOpenLogsAction'))
      .addWidget(UITheme.navListItem(t('toolBackupTitle'), t('toolBackupSub'), CardService.Icon.MEMBERSHIP, 'onOpenBackupApiAction'))
      .addWidget(UITheme.navListItem(t('toolImportExportTitle'), t('toolImportExportSub'), CardService.Icon.BOOKMARK, 'onOpenImportExportAction'))
      .addWidget(UITheme.navListItem(t('toolResetTitle'), t('toolResetSub'), CardService.Icon.CLOCK, 'onOpenResetDataAction'));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnSaveSettings'))
        .setOnClickAction(CardService.newAction().setFunctionName('onSaveBasicSettingsAction')),
      CardService.newTextButton()
        .setText(t('btnTestConnection'))
        .setOnClickAction(CardService.newAction().setFunctionName('onTestConnectionAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('brandName'), t('settingsSubtitle')))
      .addSection(HomeUI.buildNavSection('settings', lang))
      .addSection(basicSection)
      .addSection(toolsSection)
      .setFixedFooter(footer)
      .build();
  }

  // --- Secondary Card 1: Historical Email Organizer ---

  function buildBatchCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var state = StateManager.getBatchState();

    var rangeInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('batchRangeField'))
      .setFieldName('timeRange')
      .addItem(t('batchRange7d'), '7d', state.timeRange === '7d')
      .addItem(t('batchRange30d'), '30d', state.timeRange === '30d')
      .addItem(t('batchRange90d'), '90d', state.timeRange === '90d');

    var formSection = CardService.newCardSection()
      .addWidget(UITheme.emptyState(t('batchNote')))
      .addWidget(rangeInput)
      .addWidget(CardService.newTextInput()
        .setFieldName('labelFilter')
        .setTitle(t('batchLabelField'))
        .setValue(state.labelFilter || ''))
      .addWidget(CardService.newTextInput()
        .setFieldName('customQuery')
        .setTitle(t('batchQueryField'))
        .setValue(state.query ? '' : 'in:inbox'))
      .addWidget(CardService.newTextInput()
        .setFieldName('maxCount')
        .setTitle(t('batchMaxCountField'))
        .setValue(String(state.maxCount || 30)))
      .addWidget(UITheme.toggleRow(t('batchDryRunField'), 'batchDryRun', state.dryRun !== false));

    var statusLevel = state.status === 'completed' ? 'success'
      : (state.status === 'running' ? 'primary' : 'muted');

    var progressLine = UITheme.statusBadge(statusLevel, state.status.toUpperCase()) + '<br>' +
      (lang === 'en'
        ? 'Progress ' + UITheme.bold(state.processed + '/' + state.maxCount) +
          ' · AI ' + state.classified + ' · Skip ' + state.skipped + ' · Err ' + state.errors
        : '进度 ' + UITheme.bold(state.processed + '/' + state.maxCount) +
          ' · 分类 ' + state.classified + ' · 跳过 ' + state.skipped + ' · 错误 ' + state.errors);

    var statusSection = CardService.newCardSection()
      .setHeader(lang === 'en' ? 'Progress' : '当前进度')
      .addWidget(CardService.newDecoratedText()
        .setText(progressLine)
        .setBottomLabel(state.lastMessage || '')
        .setWrapText(true));

    var controls = CardService.newButtonSet();
    var hasControls = false;
    if (state.status === 'running') {
      hasControls = true;
      controls.addButton(CardService.newTextButton()
        .setText(t('btnBatchNext'))
        .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
        .setBackgroundColor(UITheme.COLORS.PRIMARY)
        .setOnClickAction(CardService.newAction().setFunctionName('onBatchNextStepAction')));
      controls.addButton(CardService.newTextButton()
        .setText(t('btnBatchPause'))
        .setOnClickAction(CardService.newAction().setFunctionName('onBatchPauseAction')));
    } else if (state.status === 'paused') {
      hasControls = true;
      controls.addButton(CardService.newTextButton()
        .setText(t('btnBatchResume'))
        .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
        .setBackgroundColor(UITheme.COLORS.PRIMARY)
        .setOnClickAction(CardService.newAction().setFunctionName('onBatchResumeAction')));
    }
    if (state.failedIds && state.failedIds.length > 0) {
      hasControls = true;
      controls.addButton(CardService.newTextButton()
        .setText(t('btnBatchRetry'))
        .setOnClickAction(CardService.newAction().setFunctionName('onBatchRetryAction')));
    }
    if (state.status !== 'idle') {
      hasControls = true;
      controls.addButton(CardService.newTextButton()
        .setText(t('btnBatchReset'))
        .setOnClickAction(CardService.newAction().setFunctionName('onBatchResetAction')));
    }
    if (hasControls) {
      statusSection.addWidget(controls);
    }

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnBatchStart'))
        .setOnClickAction(CardService.newAction().setFunctionName('onStartBatchAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('toolBatchTitle'), t('brandName')))
      .addSection(formSection)
      .addSection(statusSection)
      .setFixedFooter(footer)
      .build();
  }

  // --- Secondary Card 2: Token Usage & Budget ---

  function buildUsageBudgetCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var today = UsageManager.getTodayStats();
    var total = UsageManager.getCumulativeStats();

    var overviewSection = CardService.newCardSection()
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.DOLLAR))
        .setTopLabel(t('todayTokenLabel'))
        .setText(UITheme.bold(String(today.totalTokens || 0)) + ' ' + UITheme.muted('(' + (lang === 'en' ? 'calls: ' : '调用：') + (today.apiCalls || 0) + ')'))
        .setBottomLabel(today.hasUnknownUsage ? t('tokensUnknown') : (lang === 'en' ? 'In ' + today.promptTokens + ' / Out ' + today.completionTokens : '输入 ' + today.promptTokens + ' / 输出 ' + today.completionTokens))
        .setWrapText(true))
      .addWidget(CardService.newDecoratedText()
        .setTopLabel(lang === 'en' ? 'Cumulative (' + (total.daysTracked || 0) + 'd)' : '累计统计（近 ' + (total.daysTracked || 0) + ' 天）')
        .setText(UITheme.bold(String(total.totalTokens || 0)) + ' tokens · ' + (total.apiCalls || 0) + (lang === 'en' ? ' calls' : ' 次调用'))
        .setWrapText(true));

    var budgetSection = CardService.newCardSection()
      .addWidget(CardService.newTextInput()
        .setFieldName('dailyTokenBudget')
        .setTitle(t('usageDailyBudgetField'))
        .setValue(String(cfg.dailyTokenBudget || 0)))
      .addWidget(CardService.newTextInput()
        .setFieldName('maxBodyChars')
        .setTitle(t('usageMaxBodyField'))
        .setValue(String(cfg.maxBodyChars || 3000)))
      .addWidget(CardService.newTextInput()
        .setFieldName('bufferSeconds')
        .setTitle(t('usageBufferField'))
        .setValue(String(cfg.bufferSeconds !== undefined ? cfg.bufferSeconds : 60)));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnSaveSettings'))
        .setOnClickAction(CardService.newAction().setFunctionName('onSaveUsageBudgetAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('toolUsageTitle'), t('brandName')))
      .addSection(overviewSection)
      .addSection(budgetSection)
      .setFixedFooter(footer)
      .build();
  }

  // --- Secondary Card 3: Privacy & Safety ---

  function buildPrivacySecurityCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();

    var sec1 = CardService.newCardSection()
      .addWidget(UITheme.toggleRow(t('privacyConsentToggle'), 'aiDataConsent', Boolean(cfg.aiDataConsent && cfg.aiDataConsent.accepted)))
      .addWidget(UITheme.toggleRow(t('privacyDryRunToggle'), 'dryRun', cfg.dryRun))
      .addWidget(UITheme.toggleRow(t('privacySensitiveToggle'), 'sensitiveEmailExclusion', cfg.sensitiveEmailExclusion))
      .addWidget(CardService.newDivider())
      .addWidget(UITheme.toggleRow(t('privacySkipLabeledToggle'), 'skipAlreadyLabeled', cfg.skipAlreadyLabeled))
      .addWidget(UITheme.toggleRow(t('privacySkipArchivedToggle'), 'skipArchived', cfg.skipArchived))
      .addWidget(UITheme.toggleRow(t('privacySkipReadToggle'), 'skipRead', cfg.skipRead))
      .addWidget(UITheme.toggleRow(t('privacyMultiLabelToggle'), 'allowMultiLabel', cfg.allowMultiLabel))
      .addWidget(UITheme.toggleRow(t('privacyJsonModeToggle'), 'useJsonMode', cfg.api.useJsonMode))
      .addWidget(UITheme.toggleRow(t('privacyNeedsReviewToggle'), 'addNeedsReviewLabel', cfg.addNeedsReviewLabel))
      .addWidget(UITheme.toggleRow(t('privacyShortReplyToggle'), 'shortReplyContextEnabled', cfg.shortReplyContextEnabled))
      .addWidget(CardService.newDivider())
      .addWidget(CardService.newTextInput()
        .setFieldName('excludedSenders')
        .setTitle(t('privacyExcludedSenders'))
        .setValue((cfg.excludedSenders || []).join(', ')))
      .addWidget(CardService.newTextInput()
        .setFieldName('customPrompt')
        .setTitle(t('privacyCustomPrompt'))
        .setMultiline(true)
        .setValue(cfg.customPrompt || ''));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnSaveSettings'))
        .setOnClickAction(CardService.newAction().setFunctionName('onSavePrivacySecurityAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('toolPrivacyTitle'), t('brandName')))
      .addSection(sec1)
      .setFixedFooter(footer)
      .build();
  }

  // --- Secondary Card 4: Activity Logs ---

  function buildLogsCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var logs = AppLogger.getRecentLogs(25);

    var section = CardService.newCardSection()
      .setHeader(t('toolLogsTitle') + ' (' + logs.length + ')')
      .addWidget(UITheme.emptyState(t('logsNote')));

    if (logs.length === 0) {
      section.addWidget(UITheme.emptyState(t('recentEmpty')));
    } else {
      for (var i = 0; i < logs.length; i++) {
        var entry = logs[i];
        var detailHtml;
        if (entry.error) {
          detailHtml = UITheme.colorText(entry.error, UITheme.COLORS.DANGER, false);
        } else if (entry.labelNames && entry.labelNames.length > 0) {
          detailHtml = UITheme.colorText(entry.labelNames.join(' · '), UITheme.COLORS.PRIMARY, true) +
            ' ' + UITheme.muted(entry.outcome || '');
        } else if (entry.skipReason) {
          detailHtml = UITheme.muted(I18n.formatSkipReason(entry.skipReason, lang));
        } else {
          detailHtml = UITheme.esc(entry.outcome || entry.event);
        }
        var meta = entry.ts.replace('T', ' ').slice(5, 19) + ' · ' + entry.level +
          (entry.tokens !== null ? ' · ' + entry.tokens + ' tok' : '') +
          (entry.durationMs ? ' · ' + entry.durationMs + 'ms' : '');

        section.addWidget(CardService.newDecoratedText()
          .setTopLabel(meta)
          .setText(detailHtml)
          .setWrapText(true));
      }
    }

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnClearLogs'))
        .setOnClickAction(CardService.newAction().setFunctionName('onClearLogsAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('toolLogsTitle'), t('brandName')))
      .addSection(section)
      .setFixedFooter(footer)
      .build();
  }

  // --- Secondary Card 5: Backup API ---

  function buildBackupApiCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var secrets = Security.getSecretStatus();

    var section = CardService.newCardSection()
      .addWidget(UITheme.noticeBanner('warning', t('backupWarn')))
      .addWidget(UITheme.toggleRow(t('backupAuthToggle'), 'backupAuthorized', cfg.backupApi.authorizedByUser))
      .addWidget(UITheme.toggleRow(t('backupEnableToggle'), 'backupEnabled', cfg.backupApi.enabled))
      .addWidget(CardService.newDivider())
      .addWidget(CardService.newTextInput()
        .setFieldName('backupBaseUrl')
        .setTitle(t('baseUrlField'))
        .setValue(cfg.backupApi.baseUrl || ''))
      .addWidget(CardService.newTextInput()
        .setFieldName('backupApiKey')
        .setTitle(t('backupApiKeyField'))
        .setHint(secrets.hasBackupApiKey ? secrets.maskedBackupApiKey : t('apiKeyMissing')))
      .addWidget(CardService.newTextInput()
        .setFieldName('backupModel')
        .setTitle(t('modelField'))
        .setValue(cfg.backupApi.model || ''));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnSaveSettings'))
        .setOnClickAction(CardService.newAction().setFunctionName('onSaveBackupApiAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('toolBackupTitle'), t('brandName')))
      .addSection(section)
      .setFixedFooter(footer)
      .build();
  }

  // --- Secondary Card 6: Import / Export Config ---

  function buildImportExportCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var exportedJson = JSON.stringify(ConfigManager.exportSafeConfig(), null, 2);

    var section = CardService.newCardSection()
      .addWidget(UITheme.emptyState(t('exportNote')))
      .addWidget(CardService.newTextInput()
        .setFieldName('exportedPreview')
        .setTitle('Exported JSON')
        .setMultiline(true)
        .setValue(exportedJson))
      .addWidget(CardService.newDivider())
      .addWidget(CardService.newTextInput()
        .setFieldName('importJson')
        .setTitle(t('importField'))
        .setMultiline(true));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnImportConfig'))
        .setOnClickAction(CardService.newAction().setFunctionName('onImportConfigAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('toolImportExportTitle'), t('brandName')))
      .addSection(section)
      .setFixedFooter(footer)
      .build();
  }

  // --- Secondary Card 7: Reset & Clear Plugin Data (with explicit danger confirmation) ---

  function buildResetDataCard(lang, banner) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var triggerCount = Scheduler.getActiveTriggerCount();

    var safeSection = CardService.newCardSection()
      .addWidget(UITheme.emptyState(t('resetNote')));

    if (banner && banner.text) {
      safeSection.addWidget(UITheme.noticeBanner(banner.kind || 'success', banner.text));
    }

    safeSection
      .addWidget(CardService.newDecoratedText()
        .setTopLabel(lang === 'en' ? 'Active Triggers' : '当前后台触发器')
        .setText(UITheme.bold(String(triggerCount)))
        .setButton(CardService.newTextButton()
          .setText(lang === 'en' ? 'Stop' : '停止')
          .setOnClickAction(CardService.newAction().setFunctionName('onStopAutomationAction'))))
      .addWidget(CardService.newTextButton()
        .setText(t('btnClearKeys'))
        .setOnClickAction(CardService.newAction().setFunctionName('onClearAllApiKeysAction')));

    var dangerSection = CardService.newCardSection()
      .setHeader(lang === 'en' ? 'Reset / Wipe Data' : '重置与清除')
      .addWidget(UITheme.toggleRow(t('confirmDangerToggle'), 'confirmDanger', false))
      .addWidget(CardService.newTextButton()
        .setText(t('btnResetConfig'))
        .setOnClickAction(CardService.newAction().setFunctionName('onResetConfigAction')));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnWipeAllData'))
        .setOnClickAction(CardService.newAction().setFunctionName('onWipeAllDataAction')),
      null,
      true
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('toolResetTitle'), t('brandName')))
      .addSection(safeSection)
      .addSection(dangerSection)
      .setFixedFooter(footer)
      .build();
  }

  return {
    buildSettingsCard: buildSettingsCard,
    buildBatchCard: buildBatchCard,
    buildUsageBudgetCard: buildUsageBudgetCard,
    buildPrivacySecurityCard: buildPrivacySecurityCard,
    buildLogsCard: buildLogsCard,
    buildBackupApiCard: buildBackupApiCard,
    buildImportExportCard: buildImportExportCard,
    buildResetDataCard: buildResetDataCard
  };
})();
