/**
 * AI LabelKit - SettingsUI.gs (UI/UX 2.1)
 * - Clean Basic Settings card split into API Connection & Schedule/Preferences
 *   (preserves unsaved form drafts on Test Connection / Fetch Models / Model Pick)
 * - Live dynamic status subtitles on all 7 Advanced Tool secondary cards:
 *   1. Historical Email Organizer (visual progress bar + context-aware footer)
 *   2. Token Usage & Budget (budget & runtime progress meters)
 *   3. Privacy & Safety (grouped into 3 clear sections with hints)
 *   4. Activity Logs (filterable + safe Refresh primary / Clear secondary footer)
 *   5. Backup API (status badge, host-binding check, Test Backup button)
 *   6. Import / Export Config (clean 2-section flow with inline feedback banner)
 *   7. Reset & Clear Plugin Data (explicit danger confirmation)
 */

var SettingsUI = (function () {
  function buildLiveToolSubtitles(cfg, lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var batch = StateManager.getBatchState();
    var today = UsageManager.getTodayStats();
    var recentLogs = AppLogger.getRecentLogs(50);
    var errCount = 0;
    for (var i = 0; i < recentLogs.length; i++) {
      if (recentLogs[i].level === 'ERROR' || recentLogs[i].level === 'WARN') errCount++;
    }
    var triggerCount = Scheduler.getActiveTriggerCount();

    var batchSub = (batch.status === 'running' || batch.status === 'paused')
      ? UITheme.formatBatchStatus(batch.status, lang).label + ' ' + batch.processed + '/' + batch.maxCount
      : t('toolBatchSub');

    var todayTok = UITheme.formatNumber((today.totalTokens || 0) + (today.estimatedTokens || 0));
    var usageSub = cfg.dailyTokenBudget > 0
      ? (lang === 'en'
        ? 'Today ' + todayTok + ' / ' + UITheme.formatNumber(cfg.dailyTokenBudget) + ' tokens'
        : '今日 ' + todayTok + ' / ' + UITheme.formatNumber(cfg.dailyTokenBudget) + ' tokens')
      : (lang === 'en'
        ? 'Today ' + todayTok + ' tokens · Unlimited budget'
        : '今日 ' + todayTok + ' tokens · 预算不限');

    var privacyFlags = [];
    if (cfg.dryRun) privacyFlags.push(lang === 'en' ? 'Dry-Run ON' : '试运行已开');
    if (cfg.onlyPrimaryCategory) privacyFlags.push(lang === 'en' ? 'Primary Only' : '仅主要邮件');
    if (cfg.sensitiveEmailExclusion) privacyFlags.push(lang === 'en' ? 'OTP Local' : '敏感本地保护');
    if (cfg.skipAlreadyLabeled) privacyFlags.push(lang === 'en' ? 'Native First' : '原生优先');
    var privacySub = privacyFlags.length > 0 ? privacyFlags.join(' · ') : t('toolPrivacySub');

    var logsSub = recentLogs.length > 0
      ? (lang === 'en'
        ? recentLogs.length + ' entries · ' + errCount + ' warn/err'
        : '近 ' + recentLogs.length + ' 条记录 · ' + errCount + ' 条警告/错误')
      : t('toolLogsSub');

    var backupSub = (cfg.backupApi && cfg.backupApi.enabled && cfg.backupApi.authorizedByUser)
      ? (lang === 'en' ? 'Active: ' + (cfg.backupApi.model || cfg.backupApi.baseUrl) : '已启用：' + (cfg.backupApi.model || cfg.backupApi.baseUrl))
      : t('toolBackupSub');

    var resetSub = lang === 'en'
      ? triggerCount + ' active trigger(s) · Stop, clear keys or wipe data'
      : '当前 ' + triggerCount + ' 个后台触发器 · 停止、清密钥或重置';

    return {
      batch: batchSub,
      usage: usageSub,
      privacy: privacySub,
      logs: logsSub,
      backup: backupSub,
      reset: resetSub
    };
  }

  function buildSettingsCard(lang, banner, draft) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var secrets = Security.getSecretStatus();
    var cachedModels = StateManager.getCachedModels();

    // Preserve unsaved form edits (e.g. after Test Connection, Fetch Models, or Quick-Pick Model)
    var effectiveProvider = (draft && draft.provider) ? draft.provider : cfg.api.provider;
    var effectiveBaseUrl = (draft && draft.baseUrl !== undefined) ? draft.baseUrl : (cfg.api.baseUrl || '');
    var effectiveModel = (draft && draft.model !== undefined) ? draft.model : (cfg.api.model || '');
    var effectiveInterval = (draft && draft.checkIntervalHours)
      ? (parseInt(draft.checkIntervalHours, 10) || cfg.checkIntervalHours)
      : cfg.checkIntervalHours;
    var effectiveLang = (draft && draft.language) ? draft.language : cfg.language;

    var binding = Security.checkKeyHostBinding(effectiveBaseUrl, false);

    var langInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('languageField'))
      .setFieldName('language')
      .addItem('简体中文', 'zh-CN', effectiveLang === 'zh-CN')
      .addItem('English', 'en', effectiveLang === 'en');

    var providerInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('providerField'))
      .setFieldName('provider')
      .setOnChangeAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onSettingsProviderChange'));
    for (var i = 0; i < ConfigManager.PROVIDER_PRESETS.length; i++) {
      var p = ConfigManager.PROVIDER_PRESETS[i];
      providerInput.addItem(p.name, p.id, effectiveProvider === p.id);
    }

    var intervalInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('intervalField'))
      .setFieldName('checkIntervalHours');
    for (var h = 0; h < ConfigManager.ALLOWED_INTERVAL_HOURS.length; h++) {
      var hrs = ConfigManager.ALLOWED_INTERVAL_HOURS[h];
      intervalInput.addItem(t('everyNHours', { n: hrs }), String(hrs), effectiveInterval === hrs);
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
        .setValue(effectiveBaseUrl))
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
        .setValue(effectiveModel));

    if (cachedModels.length > 0) {
      var modelPicker = CardService.newSelectionInput()
        .setType(CardService.SelectionInputType.DROPDOWN)
        .setTitle(t('cachedModelsField'))
        .setFieldName('pickedModel')
        .setOnChangeAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onSettingsModelPickAction'))
        .addItem('--', '', !effectiveModel || cachedModels.indexOf(effectiveModel) === -1);
      for (var m = 0; m < Math.min(cachedModels.length, 30); m++) {
        modelPicker.addItem(cachedModels[m], cachedModels[m], cachedModels[m] === effectiveModel);
      }
      basicSection.addWidget(modelPicker);
    }

    basicSection.addWidget(CardService.newButtonSet()
      .addButton(CardService.newTextButton()
        .setText(t('btnFetchModels'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onFetchModelsAction'))));

    var prefsSection = CardService.newCardSection()
      .setHeader(t('settingsPrefsHeader'))
      .addWidget(intervalInput)
      .addWidget(langInput);

    // Advanced Tools directory with live status subtitles
    var subs = buildLiveToolSubtitles(cfg, lang);
    var toolsSection = CardService.newCardSection()
      .setHeader(t('advancedToolsHeader'))
      .addWidget(UITheme.navListItem(t('toolBatchTitle'), subs.batch, CardService.Icon.EMAIL, 'onOpenBatchAction'))
      .addWidget(UITheme.navListItem(t('toolUsageTitle'), subs.usage, CardService.Icon.DOLLAR, 'onOpenUsageBudgetAction'))
      .addWidget(UITheme.navListItem(t('toolPrivacyTitle'), subs.privacy, CardService.Icon.STAR, 'onOpenPrivacySecurityAction'))
      .addWidget(UITheme.navListItem(t('toolLogsTitle'), subs.logs, CardService.Icon.DESCRIPTION, 'onOpenLogsAction'))
      .addWidget(UITheme.navListItem(t('toolBackupTitle'), subs.backup, CardService.Icon.MEMBERSHIP, 'onOpenBackupApiAction'))
      .addWidget(UITheme.navListItem(t('toolImportExportTitle'), t('toolImportExportSub'), CardService.Icon.BOOKMARK, 'onOpenImportExportAction'))
      .addWidget(UITheme.navListItem(t('toolResetTitle'), subs.reset, CardService.Icon.CLOCK, 'onOpenResetDataAction'));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnSaveSettings'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onSaveBasicSettingsAction')),
      CardService.newTextButton()
        .setText(t('btnTestConnection'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onTestConnectionAction'))
    );

    return CardService.newCardBuilder()
      .addSection(HomeUI.buildNavSection('settings', lang))
      .addSection(basicSection)
      .addSection(prefsSection)
      .addSection(toolsSection)
      .setFixedFooter(footer)
      .build();
  }

  // --- Secondary Card 1: Historical Email Organizer ---

  function buildBatchCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var state = StateManager.getBatchState();
    var batchMeta = UITheme.formatBatchStatus(state.status, lang);
    var ratio = (state.maxCount > 0) ? (state.processed / state.maxCount) : 0;

    var rangeInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('batchRangeField'))
      .setFieldName('timeRange')
      .addItem(t('batchRange7d'), '7d', state.timeRange === '7d')
      .addItem(t('batchRange30d'), '30d', state.timeRange === '30d')
      .addItem(t('batchRange90d'), '90d', state.timeRange === '90d');

    var progressLine = UITheme.statusBadge(batchMeta.level, batchMeta.label) +
      (state.dryRun ? '  ' + UITheme.colorText('[' + t('statusDryRunTag') + ']', UITheme.COLORS.WARNING, false) : '') +
      '<br>' + UITheme.progressBar(ratio, 10) +
      '<br>' +
      (lang === 'en'
        ? UITheme.bold(state.processed + '/' + state.maxCount) +
          ' · AI ' + state.classified + ' · Skip ' + state.skipped + ' · Err ' + state.errors
        : '已处理 ' + UITheme.bold(state.processed + '/' + state.maxCount) +
          ' · 分类 ' + state.classified + ' · 跳过 ' + state.skipped + ' · 错误 ' + state.errors);

    var statusSection = CardService.newCardSection()
      .setHeader(lang === 'en' ? 'Progress' : '当前进度')
      .addWidget(CardService.newDecoratedText()
        .setText(progressLine)
        .setBottomLabel(state.lastMessage || '')
        .setWrapText(true));

    if (state.status === 'running' && state.autoContinueInBackground !== false) {
      statusSection.addWidget(UITheme.noticeBanner(
        cfg.enabled ? 'info' : 'warning',
        cfg.enabled ? t('batchAutoContinueActiveNote') : t('batchAutoContinueNeedEnableNote')
      ));
    }

    if (state.query && state.status !== 'idle') {
      statusSection.addWidget(CardService.newDecoratedText()
        .setTopLabel(t('batchActiveQueryLabel'))
        .setText(UITheme.muted(state.query))
        .setWrapText(true));
    }

    var controls = CardService.newButtonSet();
    var hasControls = false;
    if (state.failedIds && state.failedIds.length > 0) {
      hasControls = true;
      controls.addButton(CardService.newTextButton()
        .setText(t('btnBatchRetry') + ' (' + state.failedIds.length + ')')
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onBatchRetryAction')));
    }
    if (state.status !== 'idle' && state.status !== 'paused') {
      hasControls = true;
      controls.addButton(CardService.newTextButton()
        .setText(t('btnBatchReset'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onBatchResetAction')));
    }
    if (hasControls) {
      statusSection.addWidget(controls);
    }

    var formSection = CardService.newCardSection()
      .setHeader(lang === 'en' ? 'Batch Scope' : '整理范围')
      .addWidget(UITheme.emptyState(t('batchNote')))
      .addWidget(rangeInput)
      .addWidget(CardService.newTextInput()
        .setFieldName('labelFilter')
        .setTitle(t('batchLabelField'))
        .setValue(state.labelFilter || ''))
      .addWidget(CardService.newTextInput()
        .setFieldName('customQuery')
        .setTitle(t('batchQueryField'))
        .setValue(state.status === 'idle' ? 'in:inbox' : ''))
      .addWidget(CardService.newTextInput()
        .setFieldName('maxCount')
        .setTitle(t('batchMaxCountField'))
        .setValue(String(state.maxCount || 30)))
      .addWidget(UITheme.toggleRow(t('batchDryRunField'), 'batchDryRun', state.dryRun !== false))
      .addWidget(UITheme.toggleRow(t('batchAutoContinueField'), 'batchAutoContinue', state.autoContinueInBackground !== false, t('batchAutoContinueHint')));

    // Context-aware fixed footer: one-click stepping when a batch is running or paused
    var footer;
    if (state.status === 'running') {
      footer = UITheme.fixedFooter(
        CardService.newTextButton()
          .setText(t('btnBatchNext'))
          .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onBatchNextStepAction')),
        CardService.newTextButton()
          .setText(t('btnBatchPause'))
          .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onBatchPauseAction'))
      );
    } else if (state.status === 'paused') {
      footer = UITheme.fixedFooter(
        CardService.newTextButton()
          .setText(t('btnBatchResume'))
          .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onBatchResumeAction')),
        CardService.newTextButton()
          .setText(t('btnBatchReset'))
          .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onBatchResetAction'))
      );
    } else {
      footer = UITheme.fixedFooter(
        CardService.newTextButton()
          .setText(t('btnBatchStart'))
          .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onStartBatchAction'))
      );
    }

    var builder = CardService.newCardBuilder()
      .setHeader(UITheme.subHeader(t('toolBatchTitle')));

    // Show progress first when a job is active, otherwise scope form first
    if (state.status === 'running' || state.status === 'paused') {
      builder.addSection(statusSection).addSection(formSection);
    } else {
      builder.addSection(formSection).addSection(statusSection);
    }

    return builder.setFixedFooter(footer).build();
  }

  // --- Secondary Card 2: Token Usage & Budget ---

  function buildUsageBudgetCard(lang, banner) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var today = UsageManager.getTodayStats();
    var total = UsageManager.getCumulativeStats();

    var overviewSection = CardService.newCardSection();
    if (banner && banner.text) {
      overviewSection.addWidget(UITheme.noticeBanner(banner.kind || 'success', banner.text));
    }

    overviewSection
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.DOLLAR))
        .setTopLabel(t('todayTokenLabel'))
        .setText(UITheme.bold(UITheme.formatNumber((today.totalTokens || 0) + (today.estimatedTokens || 0))) + ' ' +
          UITheme.muted('(' + (lang === 'en' ? 'HTTP: ' : '请求：') + UITheme.formatNumber(Math.max(today.httpRequests || 0, today.apiCalls || 0)) + ')'))
        .setBottomLabel(today.hasUnknownUsage
          ? (t('tokensUnknown') + ' · ~' + UITheme.formatNumber(today.estimatedTokens || 0) + ' est')
          : (lang === 'en'
            ? 'In ' + UITheme.formatNumber(today.promptTokens) + ' / Out ' + UITheme.formatNumber(today.completionTokens)
            : '输入 ' + UITheme.formatNumber(today.promptTokens) + ' / 输出 ' + UITheme.formatNumber(today.completionTokens)))
        .setWrapText(true));

    if (cfg.dailyTokenBudget > 0) {
      var usedTok = (today.totalTokens || 0) + (today.estimatedTokens || 0);
      var budgetRatio = usedTok / cfg.dailyTokenBudget;
      overviewSection.addWidget(CardService.newDecoratedText()
        .setTopLabel(t('usageBudgetStatusLabel'))
        .setText(UITheme.progressBar(budgetRatio, 10))
        .setBottomLabel(UITheme.formatNumber(usedTok) + ' / ' + UITheme.formatNumber(cfg.dailyTokenBudget) + ' tokens')
        .setWrapText(true));
    }

    overviewSection
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.CLOCK))
        .setTopLabel(t('usageRuntimeLabel'))
        .setText(UITheme.progressBar(today.runtimeRatio || 0, 10))
        .setBottomLabel((today.runtimeSeconds || 0) + 's / ' + (today.runtimeLimitSeconds || 4500) + 's')
        .setWrapText(true))
      .addWidget(CardService.newDecoratedText()
        .setTopLabel(lang === 'en' ? 'Last 30 Days (' + (total.daysTracked || 0) + 'd tracked)' : '近 30 天滚动统计（已记录 ' + (total.daysTracked || 0) + ' 天）')
        .setText(UITheme.bold(UITheme.formatNumber((total.totalTokens || 0) + (total.estimatedTokens || 0))) + ' tokens · ' +
          UITheme.formatNumber(Math.max(total.httpRequests || 0, total.apiCalls || 0)) + (lang === 'en' ? ' requests' : ' 次请求'))
        .setWrapText(true));

    var budgetSection = CardService.newCardSection()
      .setHeader(lang === 'en' ? 'Limits & Tuning' : '预算与限制')
      .addWidget(CardService.newTextInput()
        .setFieldName('dailyTokenBudget')
        .setTitle(t('usageDailyBudgetField'))
        .setValue(String(cfg.dailyTokenBudget || 0)))
      .addWidget(CardService.newTextInput()
        .setFieldName('dailyApiCallLimit')
        .setTitle(lang === 'en' ? 'Daily API Call Limit (0 = unlimited)' : '每日 API 调用次数上限（0 为不限）')
        .setValue(String(cfg.dailyApiCallLimit || 0)))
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
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onSaveUsageBudgetAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.subHeader(t('toolUsageTitle')))
      .addSection(overviewSection)
      .addSection(budgetSection)
      .setFixedFooter(footer)
      .build();
  }

  // --- Secondary Card 3: Privacy & Safety ---

  function buildPrivacySecurityCard(lang, banner) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();

    var guardSection = CardService.newCardSection()
      .setHeader(t('privacySectionGuard'));
    if (banner && banner.text) {
      guardSection.addWidget(UITheme.noticeBanner(banner.kind || 'success', banner.text));
    }
    guardSection
      .addWidget(UITheme.toggleRow(t('privacyConsentToggle'), 'aiDataConsent', Boolean(cfg.aiDataConsent && cfg.aiDataConsent.accepted)))
      .addWidget(UITheme.toggleRow(t('privacyDryRunToggle'), 'dryRun', cfg.dryRun, t('privacyDryRunHint')))
      .addWidget(UITheme.toggleRow(t('privacySensitiveToggle'), 'sensitiveEmailExclusion', cfg.sensitiveEmailExclusion));

    var activeTabs = Array.isArray(cfg.enabledGmailCategoryTabs)
      ? cfg.enabledGmailCategoryTabs
      : ConfigManager.DEFAULT_ENABLED_GMAIL_TABS;
    var tabsInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.CHECK_BOX)
      .setTitle(t('gmailEnabledTabsTitle'))
      .setFieldName('enabledGmailCategoryTabs')
      .addItem(t('gmailTabOptPromotions'), 'CATEGORY_PROMOTIONS', activeTabs.indexOf('CATEGORY_PROMOTIONS') !== -1)
      .addItem(t('gmailTabOptSocial'), 'CATEGORY_SOCIAL', activeTabs.indexOf('CATEGORY_SOCIAL') !== -1)
      .addItem(t('gmailTabOptUpdates'), 'CATEGORY_UPDATES', activeTabs.indexOf('CATEGORY_UPDATES') !== -1)
      .addItem(t('gmailTabOptForums'), 'CATEGORY_FORUMS', activeTabs.indexOf('CATEGORY_FORUMS') !== -1);

    var rulesSection = CardService.newCardSection()
      .setHeader(t('privacySectionRules'))
      .addWidget(UITheme.toggleRow(t('privacyOnlyPrimaryToggle'), 'onlyPrimaryCategory', cfg.onlyPrimaryCategory, t('privacyOnlyPrimaryHint')))
      .addWidget(UITheme.toggleRow(t('privacyGmailCatFallbackToggle'), 'gmailCategoryFallbackEnabled', cfg.gmailCategoryFallbackEnabled !== false, t('privacyGmailCatFallbackHint')))
      .addWidget(tabsInput)
      .addWidget(UITheme.emptyState(t('gmailEnabledTabsNote')))
      .addWidget(CardService.newTextButton()
        .setText(t('btnSyncAllToGmailCat'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onSyncAllGmailCategoriesAction')))
      .addWidget(CardService.newDivider())
      .addWidget(UITheme.toggleRow(t('privacySkipLabeledToggle'), 'skipAlreadyLabeled', cfg.skipAlreadyLabeled, t('privacySkipLabeledHint')))
      .addWidget(UITheme.toggleRow(t('privacySkipArchivedToggle'), 'skipArchived', cfg.skipArchived))
      .addWidget(UITheme.toggleRow(t('privacySkipReadToggle'), 'skipRead', cfg.skipRead))
      .addWidget(UITheme.toggleRow(t('privacyMultiLabelToggle'), 'allowMultiLabel', cfg.allowMultiLabel))
      .addWidget(UITheme.toggleRow(t('privacyNeedsReviewToggle'), 'addNeedsReviewLabel', cfg.addNeedsReviewLabel))
      .addWidget(UITheme.toggleRow(t('privacyShortReplyToggle'), 'shortReplyContextEnabled', cfg.shortReplyContextEnabled))
      .addWidget(UITheme.toggleRow(t('privacyJsonModeToggle'), 'useJsonMode', cfg.api.useJsonMode));

    var customSection = CardService.newCardSection()
      .setHeader(t('privacySectionCustom'))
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
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onSavePrivacySecurityAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.subHeader(t('toolPrivacyTitle')))
      .addSection(guardSection)
      .addSection(rulesSection)
      .addSection(customSection)
      .setFixedFooter(footer)
      .build();
  }

  // --- Secondary Card 4: Activity Logs ---

  function buildLogsCard(lang, logFilter, banner) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var filter = logFilter || 'all';
    var allLogs = AppLogger.getRecentLogs(60);

    var logs = allLogs.filter(function (entry) {
      if (filter === 'errors') return entry.level === 'ERROR' || entry.level === 'WARN' || Boolean(entry.error);
      if (filter === 'classified') {
        return entry.event === 'message_classified' ||
          Boolean(entry.appliedGmailCategory) ||
          (Array.isArray(entry.labelNames) && entry.labelNames.length > 0);
      }
      if (filter === 'skipped') return entry.event === 'message_skipped' || entry.event === 'post_ai_aborted' || Boolean(entry.skipReason);
      if (filter === 'category_issues') {
        return Boolean(entry.categoryVerifyStatus && entry.categoryVerifyStatus !== 'verified');
      }
      return true;
    }).slice(0, 25);

    var filterInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('logsFilterLabel'))
      .setFieldName('logFilter')
      .addItem(t('logsFilterAll'), 'all', filter === 'all')
      .addItem(t('logsFilterErrors'), 'errors', filter === 'errors')
      .addItem(t('logsFilterClassified'), 'classified', filter === 'classified')
      .addItem(t('logsFilterSkipped'), 'skipped', filter === 'skipped')
      .addItem(lang === 'en' ? 'Category Unverified / Retry' : '分类未验证 / 待重试', 'category_issues', filter === 'category_issues')
      .setOnChangeAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onLogsFilterChange'));

    var filterSection = CardService.newCardSection();
    if (banner && banner.text) {
      filterSection.addWidget(UITheme.noticeBanner(banner.kind || 'success', banner.text));
    }
    filterSection
      .addWidget(UITheme.emptyState(t('logsNote')))
      .addWidget(filterInput);

    var section = CardService.newCardSection()
      .setHeader(t('toolLogsTitle') + ' (' + logs.length + ')');

    if (logs.length === 0) {
      section.addWidget(UITheme.emptyState(t('recentEmpty')));
    } else {
      for (var i = 0; i < logs.length; i++) {
        var entry = logs[i];
        var detailHtml;
        var rowIcon = CardService.Icon.DESCRIPTION;
        if (entry.error) {
          detailHtml = UITheme.colorText('✕ ' + entry.error, UITheme.COLORS.DANGER, false);
          rowIcon = CardService.Icon.MEMBERSHIP;
        } else if (entry.labelNames && entry.labelNames.length > 0) {
          detailHtml = UITheme.colorText('✓ ' + entry.labelNames.join(' · '), UITheme.COLORS.PRIMARY, true) +
            ' ' + UITheme.muted(UITheme.formatOutcomeLabel(entry.outcome, lang));
          rowIcon = CardService.Icon.BOOKMARK;
        } else if (entry.skipReason) {
          detailHtml = UITheme.muted('○ ' + I18n.formatSkipReason(entry.skipReason, lang));
          rowIcon = CardService.Icon.EMAIL;
        } else {
          detailHtml = UITheme.esc(UITheme.formatOutcomeLabel(entry.outcome || entry.event, lang));
        }

        var meta = UITheme.formatRelativePast(entry.ts, lang) + ' · ' + entry.level +
          (entry.categoryVerifyStatus ? ' · tab:' + entry.categoryVerifyStatus : '') +
          (entry.tokens !== null ? ' · ' + UITheme.formatNumber(entry.tokens) + ' tok' : '') +
          (entry.durationMs ? ' · ' + entry.durationMs + 'ms' : '');

        var row = CardService.newDecoratedText()
          .setStartIcon(UITheme.icon(rowIcon))
          .setTopLabel(meta)
          .setText(detailHtml)
          .setWrapText(true);
        if (entry.reason && !entry.error) {
          row.setBottomLabel(entry.reason.slice(0, 80));
        }
        section.addWidget(row);
      }
    }

    // Safer footer: Refresh is primary, Clear Logs is secondary
    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnRefreshLogs'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
          .setFunctionName('onRefreshLogsAction')
          .setParameters({ logFilter: filter })),
      CardService.newTextButton()
        .setText(t('btnClearLogs'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onClearLogsAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.subHeader(t('toolLogsTitle')))
      .addSection(filterSection)
      .addSection(section)
      .setFixedFooter(footer)
      .build();
  }

  // --- Secondary Card 5: Backup API ---

  function buildBackupApiCard(lang, banner, draft) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var secrets = Security.getSecretStatus();

    var effAuth = (draft && draft.authorizedByUser !== undefined) ? Boolean(draft.authorizedByUser) : Boolean(cfg.backupApi.authorizedByUser);
    var effEnabled = (draft && draft.enabled !== undefined) ? Boolean(draft.enabled) : Boolean(cfg.backupApi.enabled);
    var effUrl = (draft && draft.baseUrl !== undefined) ? draft.baseUrl : (cfg.backupApi.baseUrl || '');
    var effModel = (draft && draft.model !== undefined) ? draft.model : (cfg.backupApi.model || '');

    var binding = Security.checkKeyHostBinding(effUrl, true);
    var backupActive = Boolean(effAuth && effEnabled && secrets.hasBackupApiKey && !binding.hostMismatch);

    var keyStatusHtml = secrets.hasBackupApiKey
      ? UITheme.statusBadge(binding.hostMismatch ? 'warning' : 'success', t('apiKeySaved', {
        masked: secrets.maskedBackupApiKey,
        host: secrets.backupBoundHost || '-'
      }))
      : UITheme.statusBadge('muted', t('apiKeyMissing'));

    var section = CardService.newCardSection()
      .addWidget(UITheme.noticeBanner('warning', t('backupWarn')));

    if (banner && banner.text) {
      section.addWidget(UITheme.noticeBanner(banner.kind || 'info', banner.text));
    }

    if (secrets.hasBackupApiKey && binding.hostMismatch) {
      section.addWidget(UITheme.noticeBanner('warning', t('apiKeyHostChangedWarn', {
        newHost: binding.targetHost || '-',
        oldHost: binding.boundHost || '-'
      })));
    }

    section
      .addWidget(CardService.newDecoratedText()
        .setTopLabel(t('backupStatusLabel'))
        .setText(backupActive
          ? UITheme.statusBadge('success', t('backupStatusActive'))
          : UITheme.statusBadge('muted', t('backupStatusDisabled')))
        .setWrapText(true))
      .addWidget(UITheme.toggleRow(t('backupAuthToggle'), 'backupAuthorized', effAuth))
      .addWidget(UITheme.toggleRow(t('backupEnableToggle'), 'backupEnabled', effEnabled))
      .addWidget(CardService.newDivider())
      .addWidget(CardService.newTextInput()
        .setFieldName('backupBaseUrl')
        .setTitle(t('baseUrlField'))
        .setValue(effUrl))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.MEMBERSHIP))
        .setTopLabel('Backup API Key')
        .setText(keyStatusHtml)
        .setWrapText(true))
      .addWidget(CardService.newTextInput()
        .setFieldName('backupApiKey')
        .setTitle(t('backupApiKeyField'))
        .setHint(secrets.hasBackupApiKey ? secrets.maskedBackupApiKey : 'sk-...'))
      .addWidget(CardService.newTextInput()
        .setFieldName('backupModel')
        .setTitle(t('modelField'))
        .setValue(effModel));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnSaveSettings'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onSaveBackupApiAction')),
      CardService.newTextButton()
        .setText(t('btnTestBackup'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onTestBackupConnectionAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.subHeader(t('toolBackupTitle')))
      .addSection(section)
      .setFixedFooter(footer)
      .build();
  }

  // --- Secondary Card 6: Import / Export Config ---

  function buildImportExportCard(lang, banner) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var exportedJson = JSON.stringify(ConfigManager.exportSafeConfig(), null, 2);

    var exportSection = CardService.newCardSection()
      .setHeader(t('exportSectionHeader'));
    if (banner && banner.text) {
      exportSection.addWidget(UITheme.noticeBanner(banner.kind || 'info', banner.text));
    }
    exportSection
      .addWidget(UITheme.emptyState(t('exportNote')))
      .addWidget(CardService.newTextInput()
        .setFieldName('exportedPreview')
        .setTitle('Exported JSON')
        .setMultiline(true)
        .setValue(exportedJson));

    var importSection = CardService.newCardSection()
      .setHeader(t('importSectionHeader'))
      .addWidget(CardService.newTextInput()
        .setFieldName('importJson')
        .setTitle(t('importField'))
        .setMultiline(true));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnImportConfig'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onImportConfigAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.subHeader(t('toolImportExportTitle')))
      .addSection(exportSection)
      .addSection(importSection)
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
        .setStartIcon(UITheme.icon(CardService.Icon.CLOCK))
        .setTopLabel(lang === 'en' ? 'Active Triggers' : '当前后台触发器')
        .setText(triggerCount > 0
          ? UITheme.statusBadge('primary', String(triggerCount))
          : UITheme.statusBadge('muted', '0'))
        .setButton(CardService.newTextButton()
          .setText(lang === 'en' ? 'Stop' : '停止')
          .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onStopAutomationAction'))))
      .addWidget(CardService.newTextButton()
        .setText(t('btnClearKeys'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onClearAllApiKeysAction')));

    var dangerSection = CardService.newCardSection()
      .setHeader(lang === 'en' ? 'Reset / Wipe Data' : '重置与清除')
      .addWidget(UITheme.toggleRow(t('confirmDangerToggle'), 'confirmDanger', false))
      .addWidget(CardService.newTextButton()
        .setText(t('btnResetConfig'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onResetConfigAction')));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnWipeAllData'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onWipeAllDataAction')),
      null,
      true
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.subHeader(t('toolResetTitle')))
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
