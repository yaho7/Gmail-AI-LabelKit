/**
 * AI LabelKit - HomeUI.gs (UI/UX 2.1)
 * Lightweight Gmail operational dashboard, contextual open-email card,
 * and 3-step first-time onboarding wizard.
 */

var HomeUI = (function () {
  function buildNavSection(activeTab, lang) {
    return UITheme.buildNavSection(activeTab, lang);
  }

  /**
   * Computes authentic runtime status + recommended quick-fix action
   * from real config, secrets, consent, health & quota.
   */
  function resolveRuntimeStatus(cfg, lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var secrets = Security.getSecretStatus();
    var binding = Security.checkKeyHostBinding(cfg.api.baseUrl, false);
    var quotaPausedToday = StateManager.getQuotaPausedDate() === UsageManager.getTodayKey();
    var tokenExceeded = UsageManager.isDailyTokenBudgetExceeded();

    if (!secrets.hasPrimaryApiKey || !cfg.api.baseUrl || !cfg.api.model) {
      return { level: 'warning', text: t('statusUnconfigured'), fixType: 'settings' };
    }
    if (!binding.ok && binding.hostMismatch) {
      return { level: 'danger', text: t('statusHostMismatch'), fixType: 'settings' };
    }
    if (!cfg.aiDataConsent || !cfg.aiDataConsent.accepted) {
      return { level: 'warning', text: t('statusConsentRequired'), fixType: 'privacy' };
    }
    if (cfg.apiHealth && cfg.apiHealth.lastErrorCode === 'auth_error') {
      return { level: 'danger', text: t('statusAuthError'), fixType: 'settings' };
    }
    if (cfg.apiHealth && cfg.apiHealth.lastErrorCode) {
      return { level: 'danger', text: t('statusApiError'), fixType: 'settings' };
    }
    if (cfg.enabled && (quotaPausedToday || tokenExceeded)) {
      return { level: 'warning', text: t('statusQuotaLimit'), fixType: 'usage' };
    }
    if (cfg.enabled) {
      return { level: 'success', text: t('statusActive'), fixType: '' };
    }
    return { level: 'muted', text: t('statusPaused'), fixType: '' };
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
    return UITheme.formatRelativeFuture(nextMs, lang);
  }

  function formatLastRunDisplay(lastRun, lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    if (!lastRun || !lastRun.at) return UITheme.muted(t('neverRun'));
    var rel = UITheme.formatRelativePast(lastRun.at, lang);
    var detail = '';
    if ((lastRun.classified || 0) > 0 || (lastRun.skipped || 0) > 0) {
      detail = ' · ' + t('lastRunDetail', {
        classified: lastRun.classified || 0,
        skipped: lastRun.skipped || 0
      });
    } else if (lastRun.checked === 0) {
      detail = ' · ' + t('lastRunNoNew');
    }
    return UITheme.bold(rel) + UITheme.muted(detail);
  }

  function formatTokenSummary(stats, lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    if (stats.hasExactTokens) {
      return t('tokensExact', {
        n: UITheme.formatNumber(stats.totalTokens),
        in: UITheme.formatNumber(stats.promptTokens),
        out: UITheme.formatNumber(stats.completionTokens)
      });
    }
    if (stats.hasUnknownUsage) {
      return t('tokensUnknown');
    }
    return t('tokensEmpty');
  }

  function buildQuickFixWidget(fixType, lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    if (fixType === 'settings') {
      return CardService.newTextButton()
        .setText(t('quickFixSettings'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onOpenSettingsAction'));
    }
    if (fixType === 'privacy') {
      return CardService.newTextButton()
        .setText(t('quickFixConsent'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onOpenPrivacySecurityAction'));
    }
    if (fixType === 'usage') {
      return CardService.newTextButton()
        .setText(t('quickFixBudget'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onOpenUsageBudgetAction'));
    }
    return null;
  }

  function buildHomeCard(lang, banner) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var stats = UsageManager.getTodayStats();
    var lastRun = StateManager.getLastRunInfo();
    var status = resolveRuntimeStatus(cfg, lang);
    var pendingQueue = StateManager.getPendingQueue();
    var retryQueue = StateManager.getRetryQueue();
    var allLabels = cfg.labels || [];
    var enabledCount = allLabels.filter(function (l) { return l.enabled; }).length;

    var toggleSwitch = CardService.newSwitch()
      .setFieldName('auto_enabled')
      .setValue('true')
      .setSelected(Boolean(cfg.enabled))
      .setOnChangeAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onToggleAutoClassify'));

    var statusLine = UITheme.statusBadge(status.level, status.text) +
      (cfg.dryRun ? '  ' + UITheme.colorText('[' + t('statusDryRunTag') + ']', UITheme.COLORS.WARNING, true) : '');

    var statusSection = CardService.newCardSection();
    if (banner && banner.text) {
      statusSection.addWidget(UITheme.noticeBanner(banner.kind || 'info', banner.text));
    }

    statusSection.addWidget(CardService.newDecoratedText()
      .setTopLabel(t('autoClassifyTitle'))
      .setText(statusLine)
      .setBottomLabel(t('everyNHours', { n: cfg.checkIntervalHours }))
      .setWrapText(true)
      .setSwitchControl(toggleSwitch));

    // Actionable quick-fix CTA when status needs user attention
    var fixBtn = buildQuickFixWidget(status.fixType, lang);
    if (fixBtn) {
      statusSection.addWidget(CardService.newButtonSet().addButton(fixBtn));
    }

    statusSection
      .addWidget(CardService.newDivider())
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.CLOCK))
        .setTopLabel(t('lastRunLabel'))
        .setText(formatLastRunDisplay(lastRun, lang))
        .setBottomLabel(t('nextRunEstLabel') + '：' + estimateNextRunDisplay(cfg, lastRun, lang))
        .setWrapText(true));

    // Active model + enabled labels compact summary (clickable to Settings)
    if (cfg.api && cfg.api.model) {
      statusSection.addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.STAR))
        .setText(UITheme.muted(t('activeConfigSummary', {
          model: cfg.api.model,
          enabled: enabledCount,
          total: allLabels.length
        })))
        .setWrapText(true)
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onOpenSettingsAction')));
    }

    // Queue visibility when messages are buffered or awaiting retry
    if (pendingQueue.length > 0 || retryQueue.length > 0) {
      statusSection.addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.INVITE))
        .setTopLabel(t('queueStatusLabel'))
        .setText(UITheme.colorText(t('queueStatusSummary', {
          pending: pendingQueue.length,
          retry: retryQueue.length
        }), retryQueue.length > 0 ? UITheme.COLORS.WARNING : UITheme.COLORS.PRIMARY, true))
        .setWrapText(true));
    }

    // Today's Overview (authentic empty state when 0; visual budget meter when configured)
    var totalAi = (stats.aiClassified || 0) + (stats.localSensitiveClassified || 0);
    var hasTodayActivity = (stats.newEmails || 0) > 0 || (stats.skippedNative || 0) > 0 || totalAi > 0 || (stats.apiCalls || 0) > 0;
    var statsSection = CardService.newCardSection().setHeader(t('todayOverview'));

    if (!hasTodayActivity) {
      statsSection.addWidget(UITheme.emptyState(t('todayEmpty')));
    } else {
      var mailMetricHtml = lang === 'en'
        ? UITheme.bold(UITheme.formatNumber(stats.newEmails || 0)) + ' ' + UITheme.muted('new') + ' · ' +
          UITheme.colorText(UITheme.formatNumber(stats.skippedNative || 0) + ' native', UITheme.COLORS.MUTED, false) + ' · ' +
          UITheme.colorText(UITheme.formatNumber(totalAi) + ' AI', UITheme.COLORS.PRIMARY, true)
        : '收到 ' + UITheme.bold(UITheme.formatNumber(stats.newEmails || 0)) + ' · 原生跳过 ' +
          UITheme.bold(UITheme.formatNumber(stats.skippedNative || 0)) + ' · AI 分类 ' +
          UITheme.colorText(UITheme.formatNumber(totalAi), UITheme.COLORS.PRIMARY, true);

      statsSection.addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.EMAIL))
        .setText(mailMetricHtml)
        .setWrapText(true));

      var tokenWidget = CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.DOLLAR))
        .setTopLabel(t('todayTokenLabel'))
        .setText(UITheme.esc(formatTokenSummary(stats, lang)))
        .setWrapText(true)
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onOpenUsageBudgetAction'));

      if (cfg.dailyTokenBudget > 0) {
        var usedTok = (stats.totalTokens || 0) + (stats.estimatedTokens || 0);
        tokenWidget.setBottomLabel(t('todayBudgetProgress', {
          used: UITheme.formatNumber(usedTok),
          budget: UITheme.formatNumber(cfg.dailyTokenBudget)
        }));
      }
      statsSection.addWidget(tokenWidget);
    }

    // Recent classification activity (filter out spam/trash/draft noise so real classifications stand out)
    var recentSection = CardService.newCardSection().setHeader(t('recentTitle'));
    var rawRecent = AppLogger.getRecentLogs(20) || [];
    var recent = rawRecent.filter(function (entry) {
      if (!entry) return false;
      if (entry.event === 'initialize_baseline') return false;
      if (entry.skipReason === 'skipped_spam' || entry.skipReason === 'skipped_trash' || entry.skipReason === 'skipped_draft') {
        return false;
      }
      return true;
    }).slice(0, 5);
    if (!recent || recent.length === 0) {
      recentSection.addWidget(UITheme.emptyState(t('recentEmpty')));
    } else {
      for (var i = 0; i < recent.length; i++) {
        var item = recent[i];
        var headline;
        var rowIcon = CardService.Icon.DESCRIPTION;
        if (item.error) {
          headline = UITheme.colorText('✕ ' + item.error, UITheme.COLORS.DANGER, false);
          rowIcon = CardService.Icon.MEMBERSHIP;
        } else if (item.labelNames && item.labelNames.length > 0) {
          headline = UITheme.colorText('✓ ' + item.labelNames.join(' · '), UITheme.COLORS.PRIMARY, true);
          rowIcon = CardService.Icon.BOOKMARK;
        } else if (item.skipReason) {
          headline = UITheme.muted('○ ' + I18n.formatSkipReason(item.skipReason, lang));
          rowIcon = CardService.Icon.EMAIL;
        } else {
          headline = UITheme.esc(UITheme.formatOutcomeLabel(item.outcome || item.event, lang));
        }
        var meta = UITheme.formatRelativePast(item.ts, lang) + (item.dryRun ? ' · ' + t('statusDryRunTag') : '');
        var row = CardService.newDecoratedText()
          .setStartIcon(UITheme.icon(rowIcon))
          .setTopLabel(meta)
          .setText(headline)
          .setWrapText(true);
        if (item.reason && !item.error) {
          row.setBottomLabel(item.reason.slice(0, 72));
        }
        recentSection.addWidget(row);
      }
    }

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnCheckNow'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onCheckNowAction')),
      CardService.newTextButton()
        .setText(t('btnViewLogs'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onOpenLogsAction'))
    );

    return CardService.newCardBuilder()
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
    var liveCategoryNames = [];
    var hasAiSkip = false;
    var isArchived = false;
    var skippedCategoryId = '';
    var hasUserContentLabel = false;

    try {
      var msg = GmailService.getMessage(messageId, 'metadata');
      var headers = (msg.payload && msg.payload.headers) || [];
      subject = MailPreprocessor.getHeader(headers, 'Subject') || '(No Subject)';
      from = MailPreprocessor.getHeader(headers, 'From') || '';
      var msgLabelIds = msg.labelIds || [];
      hasAiSkip = Boolean(labelContext.skipLabelId && msgLabelIds.indexOf(labelContext.skipLabelId) !== -1);
      isArchived = msgLabelIds.indexOf('INBOX') === -1;
      var catSkipInfo = RuleEngine.getGmailCategorySkipInfo(msgLabelIds, cfg);
      skippedCategoryId = catSkipInfo.skipped ? catSkipInfo.categoryId : '';
      for (var lc = 0; lc < msgLabelIds.length; lc++) {
        if (String(msgLabelIds[lc]).indexOf('CATEGORY_') === 0) {
          var cName = I18n.formatGmailCategoryPlainName(msgLabelIds[lc], lang);
          if (cName && liveCategoryNames.indexOf(cName) === -1) liveCategoryNames.push(cName);
        }
      }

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

    // Determine native filter / processing status clearly (avoiding duplicate status text)
    var nativeStatusHtml;
    var statusSubtext = '';
    if (hasAiSkip) {
      nativeStatusHtml = UITheme.statusBadge('warning', t('ctxHasAiSkip'));
      statusSubtext = t('ctxAiSkipHint');
    } else if (hasUserContentLabel && !alreadyAiClassified) {
      nativeStatusHtml = UITheme.statusBadge('primary', t('ctxNativeFiltered'));
      statusSubtext = t('ctxNotYetAi');
    } else if (isArchived) {
      nativeStatusHtml = UITheme.statusBadge('muted', t('ctxArchived'));
      statusSubtext = alreadyAiClassified ? t('ctxAlreadyAi') : t('ctxNotYetAi');
    } else if (skippedCategoryId && !alreadyAiClassified) {
      var catReasonKey = skippedCategoryId === 'CATEGORY_PROMOTIONS' ? 'skipped_category_promotions'
        : (skippedCategoryId === 'CATEGORY_SOCIAL' ? 'skipped_category_social'
        : (skippedCategoryId === 'CATEGORY_UPDATES' ? 'skipped_category_updates' : 'skipped_category_forums'));
      nativeStatusHtml = UITheme.statusBadge('muted', I18n.formatSkipReason(catReasonKey, lang));
      statusSubtext = t('ctxNotYetAi');
    } else if (alreadyAiClassified) {
      nativeStatusHtml = UITheme.statusBadge('success', t('ctxAlreadyAi'));
      if (latestLog && latestLog.ts) {
        statusSubtext = UITheme.formatRelativePast(latestLog.ts, lang);
      }
    } else {
      nativeStatusHtml = UITheme.statusBadge('muted', t('ctxReadyForAi'));
    }

    var liveTabSub = liveCategoryNames.length > 0
      ? t('ctxLiveGmailTabLabel', { tabs: liveCategoryNames.join(' / ') })
      : '';
    var combinedSubtext = [statusSubtext, liveTabSub].filter(Boolean).join(' · ');

    var statusRow = CardService.newDecoratedText()
      .setTopLabel(t('contextStatusLabel'))
      .setText(nativeStatusHtml)
      .setWrapText(true);
    if (combinedSubtext) {
      statusRow.setBottomLabel(combinedSubtext);
    }

    var mailSection = CardService.newCardSection()
      .setHeader(t('contextSubtitle'))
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
      .addWidget(statusRow);

    if (!hasAiSkip) {
      mailSection.addWidget(CardService.newTextButton()
        .setText(t('btnAddAiSkip'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
          .setFunctionName('onAddAiSkipLabelAction')
          .setParameters({ messageId: String(messageId) })));
    }

    var builder = CardService.newCardBuilder()
      .addSection(buildNavSection('context', lang))
      .addSection(mailSection);

    // Show live manualResult OR latest stored classification summary (without calling AI!)
    if (manualResult) {
      builder.addSection(buildClassificationResultSection(manualResult, lang, true, cfg, messageId));
    } else if (latestLog) {
      var storedSummary = {
        status: 'classified',
        messageId: messageId,
        dryRun: latestLog.dryRun,
        ts: latestLog.ts,
        matchedLabelNames: latestLog.labelNames || [],
        appliedLevel: (latestLog.outcome || 'label_only').replace(/^dry_run:/, ''),
        targetGmailCategory: latestLog.targetGmailCategory || '',
        appliedGmailCategory: latestLog.appliedGmailCategory || '',
        actualGmailCategories: Array.isArray(latestLog.actualGmailCategories) ? latestLog.actualGmailCategories : [],
        categoryVerifyStatus: latestLog.categoryVerifyStatus || '',
        gmailCategoryNote: latestLog.gmailCategoryNote || '',
        classification: {
          reason: latestLog.reason || '',
          requires_action: Boolean(latestLog.requiresAction),
          requires_reply: Boolean(latestLog.requiresReply)
        },
        protectionReasons: Array.isArray(latestLog.protectionReasons) ? latestLog.protectionReasons : []
      };
      builder.addSection(buildClassificationResultSection(storedSummary, lang, false, cfg, messageId));
    }

    var primaryLabel = (alreadyAiClassified || (manualResult && !manualResult.dryRun)) ? t('btnReanalyze') : t('btnClassifyNow');
    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(primaryLabel)
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
          .setFunctionName('onManualClassifyMessage')
          .setParameters({ messageId: String(messageId), dryRun: 'false' })),
      CardService.newTextButton()
        .setText(t('btnDryRunPreview'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
          .setFunctionName('onManualClassifyMessage')
          .setParameters({ messageId: String(messageId), dryRun: 'true' }))
    );

    return builder.setFixedFooter(footer).build();
  }

  function buildClassificationResultSection(result, lang, isLive, cfg, messageId) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var headerText = isLive ? t('manualResultTitle') : t('ctxLatestResult');
    if (!isLive && result.ts) {
      headerText += ' · ' + UITheme.formatRelativePast(result.ts, lang);
    }
    var sec = CardService.newCardSection().setHeader(headerText);

    if (result.status === 'error' || result.status === 'locked' || result.status === 'deferred_budget') {
      sec.addWidget(UITheme.noticeBanner('error', result.error || result.message || 'Error'));
      return sec;
    }
    if (result.status === 'skipped') {
      sec.addWidget(UITheme.emptyState(I18n.formatSkipReason(result.reason, lang)));
      return sec;
    }

    // Map matched label names to cached Gmail colors when available
    var colorByName = {};
    var cfgLabels = (cfg && cfg.labels) || [];
    for (var i = 0; i < cfgLabels.length; i++) {
      if (cfgLabels[i].name && cfgLabels[i].colorBg) {
        colorByName[cfgLabels[i].name] = cfgLabels[i].colorBg;
      }
    }

    var hasLabels = result.matchedLabelNames && result.matchedLabelNames.length > 0;
    var labelHtml;
    if (hasLabels) {
      labelHtml = result.matchedLabelNames.map(function (name) {
        var dot = colorByName[name] ? UITheme.gmailColorDot(colorByName[name]) : '';
        return dot + UITheme.colorText(name, UITheme.COLORS.SUCCESS, true);
      }).join('  ');
    } else {
      labelHtml = UITheme.colorText(t('manualNoMatch'), UITheme.COLORS.WARNING, false);
    }
    var prefix = result.dryRun ? UITheme.colorText('[' + t('statusDryRunTag') + '] ', UITheme.COLORS.WARNING, true) : '';

    var levelBottom = I18n.formatLevelName(result.appliedLevel, lang);
    if (result.dryRun && result.appliedGmailCategory) {
      levelBottom += ' · ' + I18n.formatGmailCategoryShort(result.appliedGmailCategory, lang);
    }

    sec.addWidget(CardService.newDecoratedText()
      .setStartIcon(UITheme.icon(CardService.Icon.BOOKMARK))
      .setText(prefix + labelHtml)
      .setBottomLabel(levelBottom)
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

    if (result.dryRun && isLive) {
      sec.addWidget(UITheme.noticeBanner('info', t('ctxDryRunPreviewHint')));
    }

    if (result.gmailCategoryNote) {
      if (result.gmailCategoryNote.indexOf('already_in_tab:') === 0) {
        var alreadyCat = I18n.formatGmailCategoryPlainName(result.gmailCategoryNote.slice('already_in_tab:'.length), lang);
        if (alreadyCat) {
          sec.addWidget(UITheme.noticeBanner('info', t('gmailCatNoteAlreadyInTab', { cat: alreadyCat })));
        }
      } else if (result.gmailCategoryNote === 'mixed_labels') {
        sec.addWidget(UITheme.noticeBanner('info', t('gmailCatNoteMixedLabels')));
      } else if (result.gmailCategoryNote.indexOf('tab_disabled:') === 0) {
        var disabledCat = I18n.formatGmailCategoryPlainName(result.gmailCategoryNote.slice('tab_disabled:'.length), lang);
        if (disabledCat) {
          sec.addWidget(UITheme.noticeBanner('info', t('gmailCatNoteTabDisabled', { cat: disabledCat })));
        }
      } else if (result.gmailCategoryNote.indexOf('gmail_unchanged:') === 0) {
        var rawActual = result.gmailCategoryNote.slice('gmail_unchanged:'.length);
        var actualNames = rawActual.split(',').map(function (cid) {
          return I18n.formatGmailCategoryPlainName(cid.trim(), lang) || cid.trim();
        }).filter(Boolean).join(' / ');
        sec.addWidget(UITheme.noticeBanner('warning', t('gmailCatNoteUnchangedByGmail', { actual: actualNames || rawActual })));
      } else if (result.gmailCategoryNote === 'verify_read_error') {
        sec.addWidget(UITheme.noticeBanner('warning', t('gmailCatNoteVerifyReadError')));
      }
    }

    // Category verification diagnostics + 0-Token resync repair button when unverified or queued for retry
    var msgIdForRepair = messageId || result.messageId || '';
    var pendingCatRetry = msgIdForRepair ? StateManager.hasPendingCategoryRetry(msgIdForRepair) : false;
    var targetCatId = result.targetGmailCategory || '';
    var verifyStatus = result.categoryVerifyStatus || '';
    if (targetCatId && (verifyStatus || pendingCatRetry)) {
      var targetCatPlain = I18n.formatGmailCategoryPlainName(targetCatId, lang) || targetCatId;
      var verifyText = '';
      var verifyColor = UITheme.COLORS.MUTED;
      if (verifyStatus === 'verified' && !pendingCatRetry) {
        verifyText = t('gmailCatVerifyVerified', { cat: targetCatPlain });
        verifyColor = UITheme.COLORS.SUCCESS;
      } else if (verifyStatus === 'still_in_primary') {
        verifyText = t('gmailCatVerifyStillInPrimary');
        verifyColor = UITheme.COLORS.WARNING;
      } else if (verifyStatus === 'read_error') {
        verifyText = t('gmailCatVerifyReadError', { cat: targetCatPlain });
        verifyColor = UITheme.COLORS.WARNING;
      } else if (verifyStatus === 'write_error') {
        verifyText = t('gmailCatVerifyWriteError', { cat: targetCatPlain });
        verifyColor = UITheme.COLORS.WARNING;
      } else if (verifyStatus === 'mismatch') {
        verifyText = t('gmailCatVerifyMismatch', { cat: targetCatPlain });
        verifyColor = UITheme.COLORS.WARNING;
      } else if (pendingCatRetry) {
        verifyText = t('gmailCatVerifyRetryPending', { cat: targetCatPlain });
        verifyColor = UITheme.COLORS.WARNING;
      }
      if (verifyText) {
        sec.addWidget(CardService.newDecoratedText()
          .setTopLabel(t('gmailCatVerifyLabel'))
          .setText(UITheme.colorText(verifyText, verifyColor, true))
          .setWrapText(true));
      }
      if (msgIdForRepair && verifyStatus !== 'still_in_primary' && (pendingCatRetry || (verifyStatus && verifyStatus !== 'verified'))) {
        sec.addWidget(CardService.newTextButton()
          .setText(t('btnResyncCategoryZeroToken'))
          .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
            .setFunctionName('onResyncSingleMessageCategoryAction')
            .setParameters({
              messageId: String(msgIdForRepair),
              targetCategory: String(targetCatId)
            })));
      }
    }

    if (result.protectionReasons && result.protectionReasons.length > 0) {
      var reasonText = I18n.formatProtectionReasons(result.protectionReasons, lang);
      var guardMsg = reasonText
        ? t('manualProtectedWithReasons', { reasons: reasonText })
        : t('manualProtected');
      sec.addWidget(UITheme.noticeBanner('warning', guardMsg));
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
      .setOnChangeAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onOnboardingLanguageChange'));

    var providerInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('providerField'))
      .setFieldName('provider')
      .setOnChangeAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onOnboardingProviderChange'));
    for (var i = 0; i < ConfigManager.PROVIDER_PRESETS.length; i++) {
      var p = ConfigManager.PROVIDER_PRESETS[i];
      providerInput.addItem(p.name, p.id, cfg.api.provider === p.id);
    }

    var topSection = CardService.newCardSection()
      .addWidget(UITheme.buildStepIndicator(1, lang))
      .addWidget(UITheme.emptyState(t('onboardIntro')));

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
      .addWidget(UITheme.emptyState(t('onboardKeyHint')))
      .addWidget(CardService.newTextInput()
        .setFieldName('model')
        .setTitle(t('modelField'))
        .setValue(cfg.api.model || ''))
      .addWidget(CardService.newDivider())
      .addWidget(UITheme.toggleRow(t('consentLabel'), 'aiDataConsent', Boolean(cfg.aiDataConsent && cfg.aiDataConsent.accepted)));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnTestAndNext'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onOnboardingStep1Submit'))
    );

    return CardService.newCardBuilder()
      .addSection(topSection)
      .addSection(formSection)
      .setFixedFooter(footer)
      .build();
  }

  function buildOnboardingStep3Card(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var host = Security.safeExtractHost(cfg.api.baseUrl) || '-';
    var enabledLabels = (cfg.labels || []).filter(function (l) { return l.enabled; }).length;

    var intervalInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('intervalField'))
      .setFieldName('checkIntervalHours');
    for (var h = 0; h < ConfigManager.ALLOWED_INTERVAL_HOURS.length; h++) {
      var hrs = ConfigManager.ALLOWED_INTERVAL_HOURS[h];
      intervalInput.addItem(t('everyNHours', { n: hrs }), String(hrs), cfg.checkIntervalHours === hrs);
    }

    var topSection = CardService.newCardSection()
      .addWidget(UITheme.buildStepIndicator(3, lang));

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

    var summarySection = CardService.newCardSection()
      .setHeader(t('step3Header'))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.MEMBERSHIP))
        .setText(UITheme.esc(t('step3SummaryApi', { model: cfg.api.model || '-', host: host })))
        .setWrapText(true))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.BOOKMARK))
        .setText(UITheme.esc(t('step3SummaryLabels', { n: enabledLabels })))
        .setWrapText(true))
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.STAR))
        .setText(UITheme.colorText(t('step3SummaryHistory'), UITheme.COLORS.SUCCESS, true))
        .setWrapText(true))
      .addWidget(CardService.newDivider())
      .addWidget(intervalInput)
      .addWidget(UITheme.toggleRow(
        t('privacyOnlyPrimaryToggle'),
        'onlyPrimaryCategory',
        cfg.onlyPrimaryCategory !== false,
        t('privacyOnlyPrimaryHint')
      ))
      .addWidget(UITheme.toggleRow(
        t('privacyGmailCatFallbackToggle'),
        'gmailCategoryFallbackEnabled',
        cfg.gmailCategoryFallbackEnabled !== false,
        t('privacyGmailCatFallbackHint')
      ))
      .addWidget(tabsInput)
      .addWidget(UITheme.emptyState(t('gmailEnabledTabsNote')));

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnEnableAuto'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onOnboardingComplete')),
      CardService.newTextButton()
        .setText(t('btnBack'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onOpenOnboardingStep2'))
    );

    return CardService.newCardBuilder()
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
