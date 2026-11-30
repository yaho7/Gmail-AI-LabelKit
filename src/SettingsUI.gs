/**
 * AI LabelKit - SettingsUI.gs
 * Polished native Gmail Add-on CardService views for:
 * - Basic Settings with clean dividers, colored key status, and FixedFooter
 * - Collapsible Advanced Settings (collapsed by default)
 * - Historical Batch Classification, Execution Logs, Backup API, Safe Import/Export
 */

var SettingsUI = (function () {
  function makeToggleRow(label, fieldName, selected) {
    return CardService.newDecoratedText()
      .setText(UITheme.esc(label))
      .setWrapText(true)
      .setSwitchControl(CardService.newSwitch()
        .setFieldName(fieldName)
        .setValue('true')
        .setSelected(Boolean(selected)));
  }

  function buildSettingsCard(lang, noticeText) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var secrets = Security.getSecretStatus();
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

    var keyStatusHtml = secrets.hasPrimaryApiKey
      ? UITheme.colorText('✓ ' + t('apiKeyStatusConfigured', { masked: secrets.maskedPrimaryApiKey }), UITheme.COLORS.SUCCESS, true)
      : UITheme.colorText('! ' + t('apiKeyStatusMissing'), UITheme.COLORS.WARNING, true);

    var basicSection = CardService.newCardSection()
      .setHeader(t('settingsTitle'));

    if (noticeText) {
      var isOk = noticeText.indexOf('✅') === 0;
      basicSection.addWidget(CardService.newTextParagraph()
        .setText(UITheme.colorText(noticeText, isOk ? UITheme.COLORS.SUCCESS : UITheme.COLORS.WARNING, true)));
    }

    basicSection
      .addWidget(langInput)
      .addWidget(providerInput)
      .addWidget(CardService.newDivider())
      .addWidget(CardService.newTextInput()
        .setFieldName('baseUrl')
        .setTitle(t('baseUrlField'))
        .setValue(cfg.api.baseUrl || ''))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.MEMBERSHIP))
        .setTopLabel('API Key')
        .setText(keyStatusHtml)
        .setButton(CardService.newTextButton()
          .setText(lang === 'en' ? 'Clear' : '清除')
          .setOnClickAction(CardService.newAction().setFunctionName('onClearApiKeyAction'))))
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
      .addWidget(intervalInput);

    // Collapsible Advanced Settings (collapsed by default)
    var advSection = CardService.newCardSection()
      .setHeader(t('advancedSection'))
      .setCollapsible(true)
      .setNumUncollapsibleWidgets(0)
      .addWidget(makeToggleRow(t('dryRunField'), 'dryRun', cfg.dryRun))
      .addWidget(makeToggleRow(t('useJsonModeField'), 'useJsonMode', cfg.api.useJsonMode))
      .addWidget(makeToggleRow(t('multiLabelField'), 'allowMultiLabel', cfg.allowMultiLabel))
      .addWidget(makeToggleRow(t('skipAlreadyLabeledField'), 'skipAlreadyLabeled', cfg.skipAlreadyLabeled))
      .addWidget(makeToggleRow(t('skipArchivedField'), 'skipArchived', cfg.skipArchived))
      .addWidget(makeToggleRow(t('skipReadField'), 'skipRead', cfg.skipRead))
      .addWidget(makeToggleRow(t('sensitiveExclusionField'), 'sensitiveEmailExclusion', cfg.sensitiveEmailExclusion))
      .addWidget(makeToggleRow(t('needsReviewField'), 'addNeedsReviewLabel', cfg.addNeedsReviewLabel))
      .addWidget(makeToggleRow(t('shortReplyField'), 'shortReplyContextEnabled', cfg.shortReplyContextEnabled))
      .addWidget(CardService.newDivider())
      .addWidget(CardService.newTextInput()
        .setFieldName('maxBodyChars')
        .setTitle(t('maxBodyCharsField'))
        .setValue(String(cfg.maxBodyChars || 3000)))
      .addWidget(CardService.newTextInput()
        .setFieldName('bufferSeconds')
        .setTitle(t('bufferSecondsField'))
        .setValue(String(cfg.bufferSeconds !== undefined ? cfg.bufferSeconds : 60)))
      .addWidget(CardService.newTextInput()
        .setFieldName('dailyTokenBudget')
        .setTitle(t('dailyTokenBudgetField'))
        .setValue(String(cfg.dailyTokenBudget || 0)))
      .addWidget(CardService.newTextInput()
        .setFieldName('excludedSenders')
        .setTitle(t('excludedSendersField'))
        .setValue((cfg.excludedSenders || []).join(', ')))
      .addWidget(CardService.newTextInput()
        .setFieldName('customPrompt')
        .setTitle(t('customPromptField'))
        .setMultiline(true)
        .setValue(cfg.customPrompt || ''))
      .addWidget(CardService.newTextButton()
        .setText(t('btnSaveAdvanced'))
        .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
        .setBackgroundColor(UITheme.COLORS.PRIMARY)
        .setOnClickAction(CardService.newAction().setFunctionName('onSaveAdvancedSettingsAction')))
      .addWidget(CardService.newDivider())
      .addWidget(CardService.newButtonSet()
        .addButton(CardService.newTextButton()
          .setText(t('btnOpenBatch'))
          .setOnClickAction(CardService.newAction().setFunctionName('onOpenBatchAction')))
        .addButton(CardService.newTextButton()
          .setText(t('btnOpenLogs'))
          .setOnClickAction(CardService.newAction().setFunctionName('onOpenLogsAction'))))
      .addWidget(CardService.newButtonSet()
        .addButton(CardService.newTextButton()
          .setText(t('btnOpenBackupApi'))
          .setOnClickAction(CardService.newAction().setFunctionName('onOpenBackupApiAction')))
        .addButton(CardService.newTextButton()
          .setText(t('btnOpenImportExport'))
          .setOnClickAction(CardService.newAction().setFunctionName('onOpenImportExportAction'))))
      .addWidget(CardService.newTextParagraph().setText(UITheme.muted(t('privacyNotice'))));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnSaveSettings'))
        .setOnClickAction(CardService.newAction().setFunctionName('onSaveBasicSettingsAction')),
      CardService.newTextButton()
        .setText(t('btnTestConnection'))
        .setOnClickAction(CardService.newAction().setFunctionName('onTestConnectionAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('appName'), t('settingsTitle')))
      .addSection(HomeUI.buildNavSection('settings', lang))
      .addSection(basicSection)
      .addSection(advSection)
      .setFixedFooter(footer)
      .build();
  }

  // --- Historical Batch Classification Card ---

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
      .addWidget(CardService.newTextParagraph().setText(UITheme.muted(t('batchNote'))))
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
      .addWidget(makeToggleRow(t('batchDryRunField'), 'batchDryRun', state.dryRun !== false));

    var statusColor = state.status === 'completed' ? UITheme.COLORS.SUCCESS
      : (state.status === 'running' ? UITheme.COLORS.PRIMARY : UITheme.COLORS.MUTED);

    var progressText = UITheme.badge(state.status.toUpperCase(), statusColor) + '<br>' +
      (lang === 'en'
        ? 'Processed ' + UITheme.bold(state.processed + '/' + state.maxCount) +
          ' · AI ' + UITheme.colorText(state.classified, UITheme.COLORS.SUCCESS, true) +
          ' · Skip ' + state.skipped + ' · Err ' + state.errors
        : '进度 ' + UITheme.bold(state.processed + '/' + state.maxCount) +
          ' · 分类 ' + UITheme.colorText(state.classified, UITheme.COLORS.SUCCESS, true) +
          ' · 跳过 ' + state.skipped + ' · 错误 ' + state.errors);

    var statusSection = CardService.newCardSection()
      .setHeader(lang === 'en' ? 'Progress' : '任务进度')
      .addWidget(CardService.newDecoratedText()
        .setTopLabel(state.query || '-')
        .setText(progressText)
        .setBottomLabel(state.lastMessage || '')
        .setWrapText(true));

    var controls = CardService.newButtonSet();
    if (state.status === 'running') {
      controls.addButton(CardService.newTextButton()
        .setText(t('btnBatchNext'))
        .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
        .setBackgroundColor(UITheme.COLORS.PRIMARY)
        .setOnClickAction(CardService.newAction().setFunctionName('onBatchNextStepAction')));
      controls.addButton(CardService.newTextButton()
        .setText(t('btnBatchPause'))
        .setOnClickAction(CardService.newAction().setFunctionName('onBatchPauseAction')));
    } else if (state.status === 'paused') {
      controls.addButton(CardService.newTextButton()
        .setText(t('btnBatchResume'))
        .setTextButtonStyle(CardService.TextButtonStyle.FILLED)
        .setBackgroundColor(UITheme.COLORS.PRIMARY)
        .setOnClickAction(CardService.newAction().setFunctionName('onBatchResumeAction')));
    }
    if (state.failedIds && state.failedIds.length > 0) {
      controls.addButton(CardService.newTextButton()
        .setText(t('btnBatchRetry'))
        .setOnClickAction(CardService.newAction().setFunctionName('onBatchRetryAction')));
    }
    if (state.status !== 'idle') {
      controls.addButton(CardService.newTextButton()
        .setText(t('btnBatchReset'))
        .setOnClickAction(CardService.newAction().setFunctionName('onBatchResetAction')));
      statusSection.addWidget(controls);
    }

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnBatchStart'))
        .setOnClickAction(CardService.newAction().setFunctionName('onStartBatchAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('batchTitle'), t('appName')))
      .addSection(formSection)
      .addSection(statusSection)
      .setFixedFooter(footer)
      .build();
  }

  // --- Execution Logs Card ---

  function buildLogsCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var logs = AppLogger.getRecentLogs(25);

    var section = CardService.newCardSection()
      .setHeader(t('logsTitle') + ' (' + logs.length + ')')
      .addWidget(CardService.newTextParagraph().setText(UITheme.muted(t('logsNote'))));

    if (logs.length === 0) {
      section.addWidget(CardService.newTextParagraph().setText(UITheme.muted(t('noRecentLogs'))));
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
      .setHeader(UITheme.header(t('logsTitle'), t('appName')))
      .addSection(section)
      .setFixedFooter(footer)
      .build();
  }

  // --- Backup API Card (Opt-in Only) ---

  function buildBackupApiCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var secrets = Security.getSecretStatus();

    var section = CardService.newCardSection()
      .addWidget(CardService.newTextParagraph()
        .setText(UITheme.colorText(t('backupWarn'), UITheme.COLORS.WARNING, false)))
      .addWidget(makeToggleRow(t('backupAuthorizeField'), 'backupAuthorized', cfg.backupApi.authorizedByUser))
      .addWidget(makeToggleRow(t('backupEnableField'), 'backupEnabled', cfg.backupApi.enabled))
      .addWidget(CardService.newDivider())
      .addWidget(CardService.newTextInput()
        .setFieldName('backupBaseUrl')
        .setTitle(t('baseUrlField'))
        .setValue(cfg.backupApi.baseUrl || ''))
      .addWidget(CardService.newTextInput()
        .setFieldName('backupApiKey')
        .setTitle(t('backupApiKeyField'))
        .setHint(secrets.hasBackupApiKey
          ? t('apiKeyStatusConfigured', { masked: secrets.maskedBackupApiKey })
          : t('apiKeyStatusMissing')))
      .addWidget(CardService.newTextInput()
        .setFieldName('backupModel')
        .setTitle(t('modelField'))
        .setValue(cfg.backupApi.model || ''));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnSaveBackup'))
        .setOnClickAction(CardService.newAction().setFunctionName('onSaveBackupApiAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('backupTitle'), t('appName')))
      .addSection(section)
      .setFixedFooter(footer)
      .build();
  }

  // --- Safe Config Import / Export Card ---

  function buildImportExportCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var exportedJson = JSON.stringify(ConfigManager.exportSafeConfig(), null, 2);

    var section = CardService.newCardSection()
      .addWidget(CardService.newTextParagraph().setText(UITheme.muted(t('exportNote'))))
      .addWidget(CardService.newTextInput()
        .setFieldName('exportedPreview')
        .setTitle('Exported JSON (No Secrets)')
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
      .setHeader(UITheme.header(t('importExportTitle'), t('appName')))
      .addSection(section)
      .setFixedFooter(footer)
      .build();
  }

  return {
    buildSettingsCard: buildSettingsCard,
    buildBatchCard: buildBatchCard,
    buildLogsCard: buildLogsCard,
    buildBackupApiCard: buildBackupApiCard,
    buildImportExportCard: buildImportExportCard
  };
})();
