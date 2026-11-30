/**
 * AI LabelKit - HomeUI.gs (UI/UX 2.0)
 * Lightweight Gmail operational dashboard, contextual open-email card,
 * and 3-step first-time onboarding wizard.
 */

var HomeUI = (function () {
  function buildNavSection(activeTab, lang) {
    return UITheme.buildNavSection(activeTab, lang);
  }

  /**
   * Computes authentic runtime status from real config, secrets, consent, health & quota.
   */
  function resolveRuntimeStatus(cfg, lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var secrets = Security.getSecretStatus();
    var binding = Security.checkKeyHostBinding(cfg.api.baseUrl, false);
    var quotaPausedToday = StateManager.getQuotaPausedDate() === UsageManager.getTodayKey();
    var tokenExceeded = UsageManager.isDailyTokenBudgetExceeded();

    if (!secrets.hasPrimaryApiKey || !cfg.api.baseUrl || !cfg.api.model) {
      return { level: 'warning', text: t('statusUnconfigured') };
    }
    if (!binding.ok && binding.hostMismatch) {
      return { level: 'danger', text: t('statusHostMismatch') };
    }
    if (!cfg.aiDataConsent || !cfg.aiDataConsent.accepted) {
      return { level: 'warning', text: t('statusConsentRequired') };
    }
    if (cfg.apiHealth && cfg.apiHealth.lastErrorCode === 'auth_error') {
      return { level: 'danger', text: t('statusAuthError') };
    }
    if (cfg.apiHealth && cfg.apiHealth.lastErrorCode) {
      return { level: 'danger', text: t('statusApiError') };
    }
    if (cfg.enabled && (quotaPausedToday || tokenExceeded)) {
      return { level: 'warning', text: t('statusQuotaLimit') };
    }
    if (cfg.enabled) {
      return { level: 'success', text: t('statusActive') };
    }
    return { level: 'muted', text: t('statusPaused') };
  }

  function formatShortTime(isoStr) {
    if (!isoStr) return '';
    return String(isoStr).replace('T', ' ').slice(5, 16);
  }

  function estimateNextRunDisplay(cfg, lastRun, lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    if (!cfg.enabled) return t('notScheduled');
    var baseMs = (lastRun && lastRun.at && !isNaN(Date.parse(lastRun.at)))
      ? Date.parse(lastRun.at)
      : Date.now();
    var nextMs = baseMs + (cfg.checkIntervalHours || 1) * 60 * 60 * 1000;
    if (nextMs < Date.now()) {
      nextMs = Date.now() + 15 * 60 * 1000;
    }
    var iso = new Date(nextMs).toISOString();
    var hhmm = iso.slice(11, 16) + ' UTC';
    return lang === 'en' ? 'Est. ~' + hhmm : '预计约 ' + hhmm + '（估算）';
  }

  function formatTokenSummary(stats, lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    if (stats.hasExactTokens) {
      return t('tokensExact', {
        n: stats.totalTokens,
        in: stats.promptTokens,
        out: stats.completionTokens
      });
    }
    if (stats.hasUnknownUsage) {
      return t('tokensUnknown');
    }
    return t('tokensEmpty');
  }

  function buildHomeCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var stats = UsageManager.getTodayStats();
    var lastRun = StateManager.getLastRunInfo();
    var status = resolveRuntimeStatus(cfg, lang);

    var toggleSwitch = CardService.newSwitch()
      .setFieldName('auto_enabled')
      .setValue('true')
      .setSelected(Boolean(cfg.enabled))
      .setOnChangeAction(CardService.newAction().setFunctionName('onToggleAutoClassify'));

    var statusLine = UITheme.statusBadge(status.level, status.text) +
      (cfg.dryRun ? '  ' + UITheme.colorText('[' + t('statusDryRunTag') + ']', UITheme.COLORS.WARNING, false) : '');

    var statusSection = CardService.newCardSection()
      .addWidget(CardService.newDecoratedText()
        .setTopLabel(t('autoClassifyTitle'))
        .setText(statusLine)
        .setBottomLabel(t('everyNHours', { n: cfg.checkIntervalHours }))
        .setWrapText(true)
        .setSwitchControl(toggleSwitch))
      .addWidget(CardService.newDivider())
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.CLOCK))
        .setTopLabel(t('lastRunLabel'))
        .setText(lastRun.at ? formatShortTime(lastRun.at) : UITheme.muted(t('neverRun')))
        .setBottomLabel(t('nextRunEstLabel') + ': ' + estimateNextRunDisplay(cfg, lastRun, lang))
        .setWrapText(true));

    // Today's Overview (authentic empty state when 0)
    var totalAi = (stats.aiClassified || 0) + (stats.localSensitiveClassified || 0);
    var hasTodayActivity = (stats.newEmails || 0) > 0 || (stats.skippedNative || 0) > 0 || totalAi > 0 || (stats.apiCalls || 0) > 0;
    var statsSection = CardService.newCardSection().setHeader(t('todayOverview'));

    if (!hasTodayActivity) {
      statsSection.addWidget(UITheme.emptyState(t('todayEmpty')));
    } else {
      statsSection
        .addWidget(CardService.newDecoratedText()
          .setStartIcon(UITheme.icon(CardService.Icon.EMAIL))
          .setText(UITheme.esc(t('todayMailSummary', {
            new: stats.newEmails || 0,
            skip: stats.skippedNative || 0,
            ai: totalAi
          })))
          .setWrapText(true))
        .addWidget(CardService.newDecoratedText()
          .setStartIcon(UITheme.icon(CardService.Icon.DOLLAR))
          .setTopLabel(t('todayTokenLabel'))
          .setText(UITheme.esc(formatTokenSummary(stats, lang)))
          .setWrapText(true));
    }

    // Recent classification activity (clean, human-readable, no raw IDs)
    var recentSection = CardService.newCardSection().setHeader(t('recentTitle'));
    var recent = AppLogger.getRecentLogs(5);
    if (!recent || recent.length === 0) {
      recentSection.addWidget(UITheme.emptyState(t('recentEmpty')));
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
          headline = UITheme.esc(item.reason || item.outcome || item.event);
        }
        var meta = formatShortTime(item.ts) + (item.dryRun ? ' · ' + t('statusDryRunTag') : '');
        recentSection.addWidget(CardService.newDecoratedText()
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
        .setText(t('btnViewLogs'))
        .setOnClickAction(CardService.newAction().setFunctionName('onOpenLogsAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('brandName'), t('brandSlogan')))
      .addSection(buildNavSection('home', lang))
      .addSection(statusSection)
      .addSection(statsSection)
      .addSection(recentSection)
      .setFixedFooter(footer)
      .build();
  }

  /**
   * Contextual card when user opens an email in Gmail.
   * NEVER triggers AI automatically on open.
   */
  function buildMessageContextCard(messageId, lang, manualResult) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var labelContext = LabelManager.buildLabelContext(cfg);

    var subject = '(No Subject)';
    var from = '';
    var existingNames = [];
    var existingLabelsHtml = '';
    var hasAiSkip = false;
    var isArchived = false;
    var hasUserContentLabel = false;

    try {
      var msg = GmailService.getMessage(messageId, 'metadata');
      var headers = (msg.payload && msg.payload.headers) || [];
      subject = MailPreprocessor.getHeader(headers, 'Subject') || '(No Subject)';
      from = MailPreprocessor.getHeader(headers, 'From') || '';
      var msgLabelIds = msg.labelIds || [];
      hasAiSkip = Boolean(labelContext.skipLabelId && msgLabelIds.indexOf(labelContext.skipLabelId) !== -1);
      isArchived = msgLabelIds.indexOf('INBOX') === -1;

      var userLabelIds = LabelManager.getUserContentLabelIds(msgLabelIds, labelContext, cfg);
      hasUserContentLabel = userLabelIds.length > 0;
      existingNames = userLabelIds.map(function (id) {
        var live = labelContext.byId[id];
        var dot = (live && live.color && live.color.backgroundColor) ? UITheme.gmailColorDot(live.color.backgroundColor) : '';
        return dot + UITheme.esc((live && live.name) || id);
      });
      existingLabelsHtml = existingNames.join('  ');
    } catch (err) {
      subject = '(Email unavailable)';
    }

    var alreadyAiClassified = StateManager.isMessageProcessed(messageId);
    var latestLog = AppLogger.getLatestLogForMessage(messageId);

    // Determine native filter / processing status clearly
    var nativeStatusHtml;
    if (hasAiSkip) {
      nativeStatusHtml = UITheme.statusBadge('warning', t('ctxHasAiSkip'));
    } else if (hasUserContentLabel && !alreadyAiClassified) {
      nativeStatusHtml = UITheme.statusBadge('primary', t('ctxNativeFiltered'));
    } else if (isArchived) {
      nativeStatusHtml = UITheme.statusBadge('muted', t('ctxArchived'));
    } else if (alreadyAiClassified) {
      nativeStatusHtml = UITheme.statusBadge('success', t('ctxAlreadyAi'));
    } else {
      nativeStatusHtml = UITheme.statusBadge('muted', t('ctxReadyForAi'));
    }

    var mailSection = CardService.newCardSection()
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.EMAIL))
        .setTopLabel(t('currentSubject'))
        .setText(UITheme.bold(subject.slice(0, 120)))
        .setBottomLabel(from.slice(0, 90))
        .setWrapText(true))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.BOOKMARK))
        .setTopLabel(t('currentLabels'))
        .setText(existingLabelsHtml || UITheme.muted(t('noUserLabels')))
        .setWrapText(true))
      .addWidget(CardService.newDecoratedText()
        .setTopLabel(t('contextStatusLabel'))
        .setText(nativeStatusHtml)
        .setBottomLabel(alreadyAiClassified ? t('ctxAlreadyAi') : t('ctxNotYetAi'))
        .setWrapText(true));

    if (!hasAiSkip) {
      mailSection.addWidget(CardService.newTextButton()
        .setText(t('btnAddAiSkip'))
        .setOnClickAction(CardService.newAction()
          .setFunctionName('onAddAiSkipLabelAction')
          .setParameters({ messageId: String(messageId) })));
    }

    var builder = CardService.newCardBuilder()
      .setHeader(UITheme.header(t('brandName'), t('contextSubtitle')))
      .addSection(buildNavSection('home', lang))
      .addSection(mailSection);

    // Show live manualResult OR latest stored classification summary (without calling AI!)
    if (manualResult) {
      builder.addSection(buildClassificationResultSection(manualResult, lang, true));
    } else if (latestLog) {
      var storedSummary = {
        status: 'classified',
        dryRun: latestLog.dryRun,
        matchedLabelNames: latestLog.labelNames || [],
        appliedLevel: (latestLog.outcome || 'label_only').replace(/^dry_run:/, ''),
        classification: {
          reason: latestLog.reason || '',
          requires_action: Boolean(latestLog.requiresAction),
          requires_reply: Boolean(latestLog.requiresReply)
        },
        protectionReasons: []
      };
      builder.addSection(buildClassificationResultSection(storedSummary, lang, false));
    }

    var primaryLabel = (alreadyAiClassified || Boolean(manualResult)) ? t('btnReanalyze') : t('btnClassifyNow');
    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(primaryLabel)
        .setOnClickAction(CardService.newAction()
          .setFunctionName('onManualClassifyMessage')
          .setParameters({ messageId: String(messageId), dryRun: 'false' })),
      CardService.newTextButton()
        .setText(t('btnDryRunPreview'))
        .setOnClickAction(CardService.newAction()
          .setFunctionName('onManualClassifyMessage')
          .setParameters({ messageId: String(messageId), dryRun: 'true' }))
    );

    return builder.setFixedFooter(footer).build();
  }

  function buildClassificationResultSection(result, lang, isLive) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var sec = CardService.newCardSection().setHeader(isLive ? t('manualResultTitle') : t('ctxLatestResult'));

    if (result.status === 'error' || result.status === 'locked' || result.status === 'deferred_budget') {
      sec.addWidget(UITheme.noticeBanner('error', result.error || result.message || 'Error'));
      return sec;
    }
    if (result.status === 'skipped') {
      sec.addWidget(UITheme.emptyState(I18n.formatSkipReason(result.reason, lang)));
      return sec;
    }

    var hasLabels = result.matchedLabelNames && result.matchedLabelNames.length > 0;
    var labelHtml = hasLabels
      ? UITheme.colorText(result.matchedLabelNames.join(' · '), UITheme.COLORS.SUCCESS, true)
      : UITheme.colorText(t('manualNoMatch'), UITheme.COLORS.WARNING, false);
    var prefix = result.dryRun ? UITheme.colorText('[' + t('statusDryRunTag') + '] ', UITheme.COLORS.WARNING, true) : '';

    sec.addWidget(CardService.newDecoratedText()
      .setStartIcon(UITheme.icon(CardService.Icon.BOOKMARK))
      .setText(prefix + labelHtml)
      .setBottomLabel(I18n.formatLevelName(result.appliedLevel, lang))
      .setWrapText(true));

    var c = result.classification || {};
    var flags = [];
    if (c.requires_reply) flags.push(t('ctxNeedsReply'));
    if (c.requires_action) flags.push(t('ctxNeedsAction'));
    sec.addWidget(CardService.newDecoratedText()
      .setTopLabel(t('ctxActionFlags'))
      .setText(flags.length > 0
        ? UITheme.colorText(flags.join(' · '), UITheme.COLORS.WARNING, true)
        : UITheme.muted(t('ctxNoActionNeeded')))
      .setWrapText(true));

    if (c.reason) {
      sec.addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.DESCRIPTION))
        .setTopLabel(t('ctxReasonLabel'))
        .setText(UITheme.esc(c.reason))
        .setWrapText(true));
    }

    if (result.protectionReasons && result.protectionReasons.length > 0) {
      sec.addWidget(UITheme.noticeBanner('warning', t('manualProtected')));
    }
    return sec;
  }

  // --- 3-Step First-Time Onboarding Wizard ---

  function buildOnboardingStep1Card(lang, errorBanner) {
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

    var topSection = CardService.newCardSection()
      .addWidget(UITheme.buildStepIndicator(1, lang));

    if (errorBanner) {
      topSection.addWidget(UITheme.noticeBanner('error', errorBanner));
    }

    var formSection = CardService.newCardSection()
      .setHeader(t('step1Header'))
      .addWidget(langInput)
      .addWidget(providerInput)
      .addWidget(CardService.newTextInput()
        .setFieldName('baseUrl')
        .setTitle(t('baseUrlField'))
        .setValue(cfg.api.baseUrl || ''))
      .addWidget(CardService.newTextInput()
        .setFieldName('apiKey')
        .setTitle(t('apiKeyField'))
        .setHint(secrets.hasPrimaryApiKey ? secrets.maskedPrimaryApiKey : 'sk-...'))
      .addWidget(CardService.newTextInput()
        .setFieldName('model')
        .setTitle(t('modelField'))
        .setValue(cfg.api.model || ''))
      .addWidget(CardService.newDivider())
      .addWidget(UITheme.toggleRow(t('consentLabel'), 'aiDataConsent', Boolean(cfg.aiDataConsent && cfg.aiDataConsent.accepted)));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnTestAndNext'))
        .setOnClickAction(CardService.newAction().setFunctionName('onOnboardingStep1Submit'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('onboardTitle'), t('onboardSubtitle')))
      .addSection(topSection)
      .addSection(formSection)
      .setFixedFooter(footer)
      .build();
  }

  function buildOnboardingStep3Card(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();

    var topSection = CardService.newCardSection()
      .addWidget(UITheme.buildStepIndicator(3, lang));

    var summarySection = CardService.newCardSection()
      .setHeader(t('step3Header'))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.BOOKMARK))
        .setText(UITheme.esc(t('step3SummaryLabels', { n: (cfg.labels || []).length })))
        .setWrapText(true))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.CLOCK))
        .setText(UITheme.esc(t('step3SummarySchedule', { n: cfg.checkIntervalHours })))
        .setWrapText(true))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.STAR))
        .setText(UITheme.colorText(t('step3SummaryHistory'), UITheme.COLORS.SUCCESS, true))
        .setWrapText(true));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnEnableAuto'))
        .setOnClickAction(CardService.newAction().setFunctionName('onOnboardingComplete')),
      CardService.newTextButton()
        .setText(t('btnBack'))
        .setOnClickAction(CardService.newAction().setFunctionName('onOpenOnboardingStep2'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('onboardTitle'), t('onboardSubtitle')))
      .addSection(topSection)
      .addSection(summarySection)
      .setFixedFooter(footer)
      .build();
  }

  return {
    buildNavSection: buildNavSection,
    resolveRuntimeStatus: resolveRuntimeStatus,
    buildHomeCard: buildHomeCard,
    buildMessageContextCard: buildMessageContextCard,
    buildOnboardingStep1Card: buildOnboardingStep1Card,
    buildOnboardingStep3Card: buildOnboardingStep3Card
  };
})();
