/**
 * AI LabelKit - HomeUI.gs
 * Polished native Gmail Add-on CardService views for:
 * - Home dashboard (with compact metrics, colored status badges, FixedFooter)
 * - Contextual open-email manual classification card
 * - 3-step first-time onboarding wizard with step progress indicator
 */

var HomeUI = (function () {
  function buildNavSection(activeTab, lang) {
    return UITheme.buildNavSection(activeTab, lang);
  }

  function formatTokenParts(stats, lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    if (stats.hasExactTokens) {
      return {
        main: UITheme.bold(String(stats.totalTokens)) + ' ' + UITheme.muted('tokens'),
        sub: lang === 'en'
          ? 'In ' + stats.promptTokens + ' · Out ' + stats.completionTokens + ' · Calls ' + stats.apiCalls
          : '输入 ' + stats.promptTokens + ' · 输出 ' + stats.completionTokens + ' · 调用 ' + stats.apiCalls + ' 次'
      };
    }
    if (stats.hasEstimatedTokens) {
      return {
        main: UITheme.colorText(t('tokensEstimated', { n: stats.estimatedTokens }), UITheme.COLORS.WARNING, true),
        sub: (lang === 'en' ? 'Calls ' : '调用 ') + stats.apiCalls
      };
    }
    if (stats.hasUnknownUsage) {
      return {
        main: UITheme.muted(t('tokensUnknown')),
        sub: (lang === 'en' ? 'API Calls: ' : 'API 调用：') + stats.apiCalls
      };
    }
    return {
      main: UITheme.bold('0') + ' ' + UITheme.muted('tokens'),
      sub: lang === 'en' ? '0 API calls today' : '今日 0 次 API 调用'
    };
  }

  function buildHomeCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var stats = UsageManager.getTodayStats();
    var lastRun = StateManager.getLastRunInfo();
    var quotaPausedToday = StateManager.getQuotaPausedDate() === UsageManager.getTodayKey();

    // Status pill with semantic color
    var statusBadge;
    if (quotaPausedToday && cfg.enabled) {
      statusBadge = UITheme.badge(t('statusQuotaPaused'), UITheme.COLORS.DANGER);
    } else if (cfg.enabled) {
      statusBadge = UITheme.badge(t('statusRunning', { n: cfg.checkIntervalHours }), UITheme.COLORS.SUCCESS);
    } else {
      statusBadge = UITheme.badge(t('statusPaused'), UITheme.COLORS.MUTED);
    }

    var modeSub = cfg.dryRun
      ? UITheme.colorText(t('statusDryRun'), UITheme.COLORS.WARNING, false)
      : t('everyNHours', { n: cfg.checkIntervalHours }) + ' · ' + (cfg.api.model || 'No model');

    var toggleSwitch = CardService.newSwitch()
      .setFieldName('auto_enabled')
      .setValue('true')
      .setSelected(Boolean(cfg.enabled))
      .setOnChangeAction(CardService.newAction().setFunctionName('onToggleAutoClassify'));

    var lastRunSummary = lastRun.at
      ? UITheme.esc(lastRun.message || lastRun.status)
      : UITheme.muted(t('neverRun'));
    var lastRunTime = lastRun.at ? lastRun.at.replace('T', ' ').slice(0, 16) : '';

    var statusSection = CardService.newCardSection()
      .addWidget(CardService.newDecoratedText()
        .setTopLabel(t('autoClassifyToggle'))
        .setText(statusBadge)
        .setBottomLabel(modeSub)
        .setWrapText(true)
        .setSwitchControl(toggleSwitch))
      .addWidget(CardService.newDivider())
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.CLOCK))
        .setTopLabel(t('lastRunLabel') + (lastRunTime ? ' · ' + lastRunTime : ''))
        .setText(lastRunSummary)
        .setWrapText(true));

    // Compact Today's Overview (2 clean rows instead of 4 tall rows)
    var totalClassified = (stats.aiClassified || 0) + (stats.localSensitiveClassified || 0);
    var mailMetricsLine = lang === 'en'
      ? 'New ' + UITheme.bold(stats.newEmails || 0) +
        '  ·  Native Skip ' + UITheme.colorText(stats.skippedNative || 0, UITheme.COLORS.MUTED, true) +
        '  ·  AI ' + UITheme.colorText(totalClassified, UITheme.COLORS.PRIMARY, true)
      : '新增 ' + UITheme.bold(stats.newEmails || 0) +
        '  ·  原生跳过 ' + UITheme.colorText(stats.skippedNative || 0, UITheme.COLORS.MUTED, true) +
        '  ·  AI 分类 ' + UITheme.colorText(totalClassified, UITheme.COLORS.PRIMARY, true);

    var tokenParts = formatTokenParts(stats, lang);

    var statsSection = CardService.newCardSection()
      .setHeader(t('todayStatsSection'))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.EMAIL))
        .setTopLabel(lang === 'en' ? 'Emails Processed Today' : '今日邮件处理')
        .setText(mailMetricsLine)
        .setWrapText(true))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.DOLLAR))
        .setTopLabel(t('todayTokens'))
        .setText(tokenParts.main)
        .setBottomLabel(tokenParts.sub)
        .setWrapText(true));

    // Recent Activity (compact & scannable)
    var logsSection = CardService.newCardSection()
      .setHeader(t('recentLogsSection'));
    var recent = AppLogger.getRecentLogs(5);
    if (!recent || recent.length === 0) {
      logsSection.addWidget(CardService.newTextParagraph().setText(UITheme.muted(t('noRecentLogs'))));
    } else {
      for (var i = 0; i < recent.length; i++) {
        var item = recent[i];
        var headline;
        if (item.error) {
          headline = UITheme.colorText(item.error, UITheme.COLORS.DANGER, false);
        } else if (item.labelNames && item.labelNames.length > 0) {
          headline = UITheme.colorText(item.labelNames.join(' · '), UITheme.COLORS.PRIMARY, true);
        } else if (item.skipReason) {
          headline = UITheme.muted(I18n.formatSkipReason(item.skipReason, lang));
        } else {
          headline = UITheme.esc(item.outcome || item.event);
        }
        var meta = item.ts.replace('T', ' ').slice(5, 16) +
          (item.dryRun ? ' · Dry-Run' : '') +
          (item.tokens !== null ? ' · ' + item.tokens + ' tok' : '');
        logsSection.addWidget(CardService.newDecoratedText()
          .setTopLabel(meta)
          .setText(headline)
          .setWrapText(true));
      }
    }

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnCheckNow'))
        .setOnClickAction(CardService.newAction().setFunctionName('onCheckNowAction')),
      CardService.newTextButton()
        .setText(t('btnBatchClassify'))
        .setOnClickAction(CardService.newAction().setFunctionName('onOpenBatchAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('appName'), t('appSubtitle')))
      .addSection(buildNavSection('home', lang))
      .addSection(statusSection)
      .addSection(statsSection)
      .addSection(logsSection)
      .setFixedFooter(footer)
      .build();
  }

  /**
   * Contextual card shown when opening an email in Gmail.
   * Primary classify & preview actions are pinned in FixedFooter for 1-click access.
   */
  function buildMessageContextCard(messageId, lang, manualResult) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var labelContext = LabelManager.buildLabelContext(cfg);

    var subject = '(No Subject)';
    var from = '';
    var existingNames = [];

    try {
      var msg = GmailService.getMessage(messageId, 'metadata');
      var headers = (msg.payload && msg.payload.headers) || [];
      subject = MailPreprocessor.getHeader(headers, 'Subject') || '(No Subject)';
      from = MailPreprocessor.getHeader(headers, 'From') || '';
      var userLabelIds = LabelManager.getUserContentLabelIds(msg.labelIds || [], labelContext, cfg);
      existingNames = userLabelIds.map(function (id) {
        return (labelContext.byId[id] && labelContext.byId[id].name) || id;
      });
    } catch (err) {
      subject = 'Message #' + messageId;
    }

    var mailSection = CardService.newCardSection()
      .setHeader(t('currentEmailSection'))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.EMAIL))
        .setTopLabel(t('currentSubject'))
        .setText(UITheme.bold(subject.slice(0, 120)))
        .setBottomLabel(from.slice(0, 90))
        .setWrapText(true))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.BOOKMARK))
        .setTopLabel(t('currentLabels'))
        .setText(existingNames.length > 0
          ? UITheme.colorText(existingNames.join(' · '), UITheme.COLORS.PRIMARY, true)
          : UITheme.muted(t('noUserLabels')))
        .setWrapText(true));

    var builder = CardService.newCardBuilder()
      .setHeader(UITheme.header(t('appName'), t('currentEmailSection')))
      .addSection(buildNavSection('home', lang))
      .addSection(mailSection);

    if (manualResult) {
      var resSection = CardService.newCardSection().setHeader(t('manualResultTitle'));
      if (manualResult.status === 'error') {
        resSection.addWidget(CardService.newTextParagraph()
          .setText(UITheme.colorText('⚠ ' + (manualResult.error || 'Error'), UITheme.COLORS.DANGER, true)));
      } else if (manualResult.status === 'skipped') {
        resSection.addWidget(CardService.newTextParagraph()
          .setText(UITheme.muted(I18n.formatSkipReason(manualResult.reason, lang))));
      } else {
        var hasLabels = manualResult.matchedLabelNames && manualResult.matchedLabelNames.length > 0;
        var matchedHtml = hasLabels
          ? UITheme.colorText(manualResult.matchedLabelNames.join(' · '), UITheme.COLORS.SUCCESS, true)
          : UITheme.colorText(t('manualNoMatch'), UITheme.COLORS.WARNING, false);
        var prefix = manualResult.dryRun ? UITheme.colorText('[Dry-Run] ', UITheme.COLORS.WARNING, true) : '';

        resSection.addWidget(CardService.newDecoratedText()
          .setStartIcon(UITheme.icon(CardService.Icon.BOOKMARK))
          .setTopLabel(t('manualAppliedLabels'))
          .setText(prefix + matchedHtml)
          .setBottomLabel(I18n.formatLevelName(manualResult.appliedLevel, lang))
          .setWrapText(true));

        if (manualResult.classification && manualResult.classification.reason) {
          resSection.addWidget(CardService.newDecoratedText()
            .setStartIcon(UITheme.icon(CardService.Icon.DESCRIPTION))
            .setTopLabel(t('manualReason'))
            .setText(UITheme.esc(manualResult.classification.reason))
            .setWrapText(true));
        }

        if (manualResult.protectionReasons && manualResult.protectionReasons.length > 0) {
          resSection.addWidget(CardService.newTextParagraph()
            .setText(UITheme.colorText('🛡 ' + t('manualProtected'), UITheme.COLORS.WARNING, false)));
        }
      }
      builder.addSection(resSection);
    }

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnClassifyThis'))
        .setOnClickAction(CardService.newAction()
          .setFunctionName('onManualClassifyMessage')
          .setParameters({ messageId: String(messageId), dryRun: 'false' })),
      CardService.newTextButton()
        .setText(t('btnDryRunThis'))
        .setOnClickAction(CardService.newAction()
          .setFunctionName('onManualClassifyMessage')
          .setParameters({ messageId: String(messageId), dryRun: 'true' }))
    );

    return builder.setFixedFooter(footer).build();
  }

  // --- 3-Step First-Time Onboarding Wizard ---

  function buildOnboardingStep1Card(lang, statusNote) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var secrets = Security.getSecretStatus();

    var langInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('languageField'))
      .setFieldName('language')
      .addItem('简体中文', 'zh-CN', lang === 'zh-CN')
      .addItem('English', 'en', lang === 'en')
      .setOnChangeAction(CardService.newAction().setFunctionName('onOnboardingLanguageChange'));

    var providerInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('providerField'))
      .setFieldName('provider')
      .setOnChangeAction(CardService.newAction().setFunctionName('onOnboardingProviderChange'));
    for (var i = 0; i < ConfigManager.PROVIDER_PRESETS.length; i++) {
      var p = ConfigManager.PROVIDER_PRESETS[i];
      providerInput.addItem(p.name, p.id, cfg.api.provider === p.id);
    }

    var progressSection = CardService.newCardSection()
      .addWidget(UITheme.buildStepIndicator(1, lang))
      .addWidget(CardService.newTextParagraph().setText(UITheme.muted(t('privacyNotice'))));

    var formSection = CardService.newCardSection()
      .setHeader(t('onboardStep1Title'))
      .addWidget(langInput)
      .addWidget(providerInput)
      .addWidget(CardService.newTextInput()
        .setFieldName('baseUrl')
        .setTitle(t('baseUrlField'))
        .setValue(cfg.api.baseUrl || ''))
      .addWidget(CardService.newTextInput()
        .setFieldName('apiKey')
        .setTitle(t('apiKeyField'))
        .setHint(secrets.hasPrimaryApiKey
          ? t('apiKeyStatusConfigured', { masked: secrets.maskedPrimaryApiKey })
          : t('apiKeyStatusMissing')))
      .addWidget(CardService.newTextInput()
        .setFieldName('model')
        .setTitle(t('modelField'))
        .setValue(cfg.api.model || ''));

    if (statusNote) {
      formSection.addWidget(CardService.newTextParagraph()
        .setText(UITheme.colorText(statusNote, UITheme.COLORS.DANGER, true)));
    }

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnTestAndNext'))
        .setOnClickAction(CardService.newAction()
          .setFunctionName('onOnboardingStep1Submit')
          .setParameters({ testConnection: 'true' })),
      CardService.newTextButton()
        .setText(t('btnSkipTestNext'))
        .setOnClickAction(CardService.newAction()
          .setFunctionName('onOnboardingStep1Submit')
          .setParameters({ testConnection: 'false' }))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('onboardTitle'), t('onboardSubtitle')))
      .addSection(progressSection)
      .addSection(formSection)
      .setFixedFooter(footer)
      .build();
  }

  function buildOnboardingStep3Card(lang, labelSummary) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();

    var progressSection = CardService.newCardSection()
      .addWidget(UITheme.buildStepIndicator(3, lang));

    var summarySection = CardService.newCardSection()
      .setHeader(t('onboardStep3Title'))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.BOOKMARK))
        .setTopLabel(lang === 'en' ? 'Confirmed Labels' : '已确认标签')
        .setText(UITheme.bold((cfg.labels || []).length + (lang === 'en' ? ' label(s) ready' : ' 个分类标签就绪')))
        .setWrapText(true))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.CLOCK))
        .setTopLabel(t('checkIntervalLabel'))
        .setText(UITheme.bold(t('everyNHours', { n: cfg.checkIntervalHours })))
        .setBottomLabel(lang === 'en' ? 'Zero API calls when no new mail arrives' : '无新邮件时 0 次 AI 调用')
        .setWrapText(true))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.STAR))
        .setTopLabel(lang === 'en' ? 'Safe Defaults' : '安全默认保护')
        .setText(UITheme.colorText(
          lang === 'en' ? 'Label Only · Historical inbox untouched' : '默认仅打标签 · 不自动扫描历史邮件',
          UITheme.COLORS.SUCCESS,
          true
        ))
        .setWrapText(true));

    if (labelSummary) {
      summarySection.addWidget(CardService.newTextParagraph().setText(UITheme.muted(labelSummary)));
    }

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnStartAuto'))
        .setOnClickAction(CardService.newAction().setFunctionName('onOnboardingComplete')),
      CardService.newTextButton()
        .setText(t('btnBack'))
        .setOnClickAction(CardService.newAction().setFunctionName('onOpenOnboardingStep2'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('onboardTitle'), t('onboardSubtitle')))
      .addSection(progressSection)
      .addSection(summarySection)
      .setFixedFooter(footer)
      .build();
  }

  return {
    buildNavSection: buildNavSection,
    buildHomeCard: buildHomeCard,
    buildMessageContextCard: buildMessageContextCard,
    buildOnboardingStep1Card: buildOnboardingStep1Card,
    buildOnboardingStep3Card: buildOnboardingStep3Card
  };
})();
