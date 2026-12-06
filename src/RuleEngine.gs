/**
 * AI LabelKit - RuleEngine.gs
 * Deterministic rule engine enforcing:
 * - Gmail Native Filter First priority
 * - 60-second processing buffer (never described as a Google-guaranteed filter completion event)
 * - Pre-AI & Post-AI live state verification
 * - Conservative conflict resolution across multi-label matches
 * - Mandatory protection against auto-read / auto-archive on high-risk or actionable emails
 */

var RuleEngine = (function () {
  // Lower rank = more conservative
  var AUTOMATION_RANK = {
    label_only: 0,
    silent_read: 1,
    auto_archive: 2
  };

  var RANK_TO_LEVEL = ['label_only', 'silent_read', 'auto_archive'];

  // Gmail default noisy tabs (Promotions & Social) vs. Updates & Forums
  // NOTE: Gmail attaches CATEGORY_UPDATES to bills, receipts, orders, and Cloudflare/bank notices
  // even when the user hasn't enabled the Updates tab (so those emails show inside Primary!).
  var DEFAULT_EXCLUDED_CATEGORIES = {
    CATEGORY_PROMOTIONS: true,
    CATEGORY_SOCIAL: true
  };
  var EXTRA_EXCLUDED_CATEGORIES = {
    CATEGORY_UPDATES: true,
    CATEGORY_FORUMS: true
  };
  var ALL_GMAIL_CATEGORIES = [
    'CATEGORY_PERSONAL',
    'CATEGORY_PROMOTIONS',
    'CATEGORY_SOCIAL',
    'CATEGORY_UPDATES',
    'CATEGORY_FORUMS'
  ];

  var FALLBACK_GMAIL_CATEGORIES = [
    'CATEGORY_PROMOTIONS',
    'CATEGORY_SOCIAL',
    'CATEGORY_UPDATES',
    'CATEGORY_FORUMS'
  ];

  // Core Primary-focused default categories that AI auto-fallback must NOT demote unless explicitly bound by user
  var PRIMARY_KEEP_DEFAULT_KEYS = {
    finance: true,
    orders: true,
    security: true,
    schedule: true,
    support: true,
    documents: true,
    personal: true
  };

  // Protection reasons that restrict auto-read/auto-archive only,
  // and should NOT block moving non-critical emails into any of the 4 native Gmail tabs
  // (CATEGORY_PROMOTIONS / CATEGORY_SOCIAL / CATEGORY_UPDATES / CATEGORY_FORUMS).
  // Hard safety protections (security_risk, payment_or_renewal_due, service_outage_alert,
  // protected_category:*, requires_reply, requires_action, high_priority, uncertain,
  // invalid_ai_schema, unknown_label_id_dropped, force_label_only) ALWAYS block tab moves.
  var CATEGORY_ROUTING_SOFT_REASONS = {
    no_matched_labels: true,
    batch_mode_label_only: true,
    explicit_deadline: true,
    requires_attention: true
  };

  function hasBlockingProtectionForCategory(protectionReasons) {
    var list = Array.isArray(protectionReasons) ? protectionReasons : [];
    for (var i = 0; i < list.length; i++) {
      if (!CATEGORY_ROUTING_SOFT_REASONS[list[i]]) return true;
    }
    return false;
  }

  /**
   * One-way Gmail tab fallback for emails that slipped into Primary (applies uniformly to all 4 native tabs:
   * CATEGORY_PROMOTIONS, CATEGORY_SOCIAL, CATEGORY_UPDATES, CATEGORY_FORUMS):
   * - Never scans or pulls emails from other tabs back into Primary.
   * - Priority 1: Explicit per-label binding (e.g. Promotions -> CATEGORY_PROMOTIONS, Notifications -> CATEGORY_UPDATES, or custom bindings to Social/Forums).
   * - Priority 2: When config.gmailCategoryFallbackEnabled is ON, uses AI's optional gmail_category
   *   (CATEGORY_PROMOTIONS / CATEGORY_SOCIAL / CATEGORY_UPDATES / CATEGORY_FORUMS) to catch missed emails
   *   even if no dedicated label exists, while NEVER demoting core Primary categories (finance/orders/security/schedule/support/documents/personal).
   * - Strictly respects all hard safety guards across all 4 categories; always keeps INBOX & UNREAD intact.
   */
  function resolveTargetGmailCategory(matchedConfigs, protectionReasons, liveLabelIds, classification, config, opts) {
    if (!Array.isArray(liveLabelIds) || liveLabelIds.indexOf('INBOX') === -1) return '';
    if (hasBlockingProtectionForCategory(protectionReasons)) return '';

    var activeTabs = getActiveGmailCategoryTabs(config);
    if (activeTabs.length === 0) return '';

    var isManual = Boolean(opts && opts.isManual);
    var hasPrimary = liveLabelIds.indexOf('CATEGORY_PERSONAL') !== -1;
    // Updates can surface in Primary even when its system label is already present.
    var canResetUpdates = !hasPrimary && liveLabelIds.indexOf('CATEGORY_UPDATES') !== -1 &&
      !FALLBACK_GMAIL_CATEGORIES.some(function (id) {
        return id !== 'CATEGORY_UPDATES' && liveLabelIds.indexOf(id) !== -1;
      });
    var configs = Array.isArray(matchedConfigs) ? matchedConfigs : [];

    // Priority 1: Explicit per-label Gmail category bindings (order-independent set evaluation!)
    if (configs.length > 0) {
      var distinctBoundMap = {};
      var distinctBoundCats = [];
      var hasUnboundLabel = false;
      for (var i = 0; i < configs.length; i++) {
        var cat = configs[i].gmailCategory ? String(configs[i].gmailCategory) : '';
        if (cat && activeTabs.indexOf(cat) !== -1) {
          if (!distinctBoundMap[cat]) {
            distinctBoundMap[cat] = true;
            distinctBoundCats.push(cat);
          }
        } else {
          hasUnboundLabel = true;
        }
      }

      if (distinctBoundCats.length > 1) {
        // Conflicting bound tabs across matched labels -> stay conservatively in Primary (order-independent)
        return '';
      }
      if (distinctBoundCats.length === 1) {
        if (hasUnboundLabel) {
          // Mixed bound + unbound labels -> stay conservatively in Primary regardless of array order
          return '';
        }
        var target = distinctBoundCats[0];
        if (target === 'CATEGORY_UPDATES' && canResetUpdates) return target;
        if (liveLabelIds.indexOf(target) !== -1 && !hasPrimary && !isManual) {
          return '';
        }
        return target;
      }
    }

    // Priority 2: AI native Gmail category fallback (strictly limited to user's enabled Gmail category tabs)
    if (config && config.gmailCategoryFallbackEnabled === false) return '';

    var aiCat = (classification && typeof classification.gmail_category === 'string')
      ? classification.gmail_category.trim().toUpperCase()
      : '';
    if (!aiCat || activeTabs.indexOf(aiCat) === -1) return '';

    // Skip already categorized mail, with an exception for resetting an existing Updates label.
    if (!isManual && !hasPrimary && !(aiCat === 'CATEGORY_UPDATES' && canResetUpdates)) {
      for (var t = 0; t < activeTabs.length; t++) {
        if (liveLabelIds.indexOf(activeTabs[t]) !== -1) {
          return '';
        }
      }
    }

    // Never auto-demote emails matched to core Primary categories (finance, orders, security, schedule, support, documents, personal)
    // or labels the user explicitly unbound (e.g. promotions/notifications/social/forums with gmailCategory === '')
    for (var k = 0; k < configs.length; k++) {
      var key = configs[k].key ? String(configs[k].key) : '';
      if (PRIMARY_KEEP_DEFAULT_KEYS[key]) return '';
      if ((key === 'promotions' || key === 'notifications' || key === 'social' || key === 'forums') && configs[k].gmailCategory === '') return '';
    }
    return aiCat;
  }

  function getActiveGmailCategoryTabs(config) {
    var cfg = config || {};
    if (Array.isArray(cfg.enabledGmailCategoryTabs)) {
      return cfg.enabledGmailCategoryTabs.slice();
    }
    return ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS'];
  }

  function getGmailCategorySkipInfo(labelIds, config) {
    if (!Array.isArray(labelIds) || labelIds.length === 0) {
      return { skipped: false, categoryId: '' };
    }
    var cfg = config || {};
    if (cfg.onlyPrimaryCategory !== true) {
      return { skipped: false, categoryId: '' };
    }
    var hasPrimary = labelIds.indexOf('CATEGORY_PERSONAL') !== -1;
    if (hasPrimary) {
      return { skipped: false, categoryId: '' };
    }
    var activeTabs = getActiveGmailCategoryTabs(cfg);
    for (var i = 0; i < labelIds.length; i++) {
      var id = labelIds[i];
      // Gmail tags most Primary transactional emails (bills, receipts, orders, SaaS notices) with CATEGORY_UPDATES
      // even when visually shown in Primary. NEVER auto-skip CATEGORY_UPDATES unless explicitly opted in!
      if (id === 'CATEGORY_UPDATES' && cfg.skipUpdatesCategory !== true) {
        continue;
      }
      if (activeTabs.indexOf(id) !== -1) {
        return { skipped: true, categoryId: id };
      }
    }
    return { skipped: false, categoryId: '' };
  }

  function isNonPrimaryCategoryMessage(labelIds, config) {
    return getGmailCategorySkipInfo(labelIds, config || { onlyPrimaryCategory: true }).skipped;
  }

  // Deterministic high-risk / protective content signals (Section 9)
  var PROTECTIVE_PATTERNS = [
    { reason: 'security_risk', re: /(异常登录|安全告警|安全提醒|密码重置|验证码|未经授权|suspicious login|security alert|unauthorized|password reset|2fa|two-factor)/i },
    { reason: 'payment_or_renewal_due', re: /(待支付|请支付|付款提醒|账单到期|即将扣款|自动续费提醒|续费提醒|逾期|payment due|past due|action required.*payment|renewal reminder|will be charged|invoice due|unpaid)/i },
    { reason: 'service_outage_alert', re: /(服务故障|系统故障|宕机|严重告警|service outage|incident alert|downtime|critical alert|p0|sev1)/i },
    { reason: 'explicit_deadline', re: /(截止日期|截止时间|请于.{1,15}前|deadline|due date|respond by|expires on|before \d{4}[-/]\d{1,2}[-/]\d{1,2})/i }
  ];

  function matchesExcludedSender(fromHeader, excludedSenders) {
    if (!fromHeader || !Array.isArray(excludedSenders) || excludedSenders.length === 0) {
      return false;
    }
    var lower = String(fromHeader).toLowerCase();
    for (var i = 0; i < excludedSenders.length; i++) {
      var pattern = String(excludedSenders[i] || '').trim().toLowerCase();
      if (pattern && lower.indexOf(pattern) !== -1) {
        return true;
      }
    }
    return false;
  }

  /**
   * Evaluates whether a Gmail message is eligible for AI processing BEFORE calling AI.
   */
  function evaluatePreAiEligibility(gmailMessage, config, labelContext, nowMs, options) {
    var opts = options || {};
    var ts = nowMs || Date.now();
    var labelIds = Array.isArray(gmailMessage.labelIds) ? gmailMessage.labelIds : [];
    var headers = (gmailMessage.payload && gmailMessage.payload.headers) || [];
    var fromHeader = MailPreprocessor.getHeader(headers, 'From');

    // 1. Always skip TRASH, SPAM, DRAFT
    if (labelIds.indexOf('TRASH') !== -1) {
      return { eligible: false, defer: false, reason: 'skipped_trash', isNativeSkip: false };
    }
    if (labelIds.indexOf('SPAM') !== -1) {
      return { eligible: false, defer: false, reason: 'skipped_spam', isNativeSkip: false };
    }
    if (labelIds.indexOf('DRAFT') !== -1) {
      return { eligible: false, defer: false, reason: 'skipped_draft', isNativeSkip: false };
    }

    // 2. Explicit AI/Skip exclusion label
    if (labelContext.skipLabelId && labelIds.indexOf(labelContext.skipLabelId) !== -1) {
      return { eligible: false, defer: false, reason: 'skipped_ai_skip_label', isNativeSkip: true };
    }

    // 3. User-excluded labels
    var excludedLabelIds = config.excludedLabelIds || [];
    for (var e = 0; e < excludedLabelIds.length; e++) {
      if (labelIds.indexOf(excludedLabelIds[e]) !== -1) {
        return { eligible: false, defer: false, reason: 'skipped_excluded_label', isNativeSkip: true };
      }
    }

    // 4. User-excluded senders/domains
    if (matchesExcludedSender(fromHeader, config.excludedSenders)) {
      return { eligible: false, defer: false, reason: 'skipped_excluded_sender', isNativeSkip: true };
    }

    // 5. Already processed Message ID check (skipped only for automatic background runs)
    if (!opts.isManual && !opts.ignoreProcessed && StateManager.isMessageProcessed(gmailMessage.id)) {
      return { eligible: false, defer: false, reason: 'skipped_already_processed', isNativeSkip: false };
    }

    // 6. Archived check (default skip archived emails for automatic runs)
    if (!opts.isManual && !opts.isBatch && config.skipArchived !== false && labelIds.indexOf('INBOX') === -1) {
      return { eligible: false, defer: false, reason: 'skipped_archived', isNativeSkip: true };
    }

    // 6b. Optional Gmail category filter: skips Promotions & Social by default (preserving Updates shown in Primary!)
    if (!opts.isManual && config.onlyPrimaryCategory === true) {
      var catSkip = getGmailCategorySkipInfo(labelIds, config);
      if (catSkip.skipped) {
        var catReason = catSkip.categoryId === 'CATEGORY_PROMOTIONS' ? 'skipped_category_promotions'
          : (catSkip.categoryId === 'CATEGORY_SOCIAL' ? 'skipped_category_social'
          : (catSkip.categoryId === 'CATEGORY_UPDATES' ? 'skipped_category_updates'
          : (catSkip.categoryId === 'CATEGORY_FORUMS' ? 'skipped_category_forums' : 'skipped_non_primary_category')));
        return { eligible: false, defer: false, reason: catReason, isNativeSkip: true };
      }
    }

    // 7. Native Filter First: skip if already has ANY user content classification label
    // (ignores Gmail system labels IMPORTANT/UNREAD/CATEGORY_*, internal AI/* labels, and status labels)
    var userContentLabels = LabelManager.getUserContentLabelIds(labelIds, labelContext, config);
    if (!opts.isManual && config.skipAlreadyLabeled !== false && userContentLabels.length > 0) {
      return {
        eligible: false,
        defer: false,
        reason: 'skipped_already_labeled',
        existingLabelIds: userContentLabels,
        isNativeSkip: true
      };
    }

    // 8. Read check: default skipRead is FALSE (being read does NOT imply classified!)
    if (!opts.isManual && !opts.isBatch && config.skipRead === true && labelIds.indexOf('UNREAD') === -1) {
      return { eligible: false, defer: false, reason: 'skipped_read', isNativeSkip: false };
    }

    // 9. Native-filter grace buffer (default 60s) for automatic background runs
    if (!opts.isManual && !opts.isBatch) {
      var bufferMs = (config.bufferSeconds || 0) * 1000;
      var internalDateMs = parseInt(gmailMessage.internalDate || '0', 10) || 0;
      if (bufferMs > 0 && internalDateMs > 0 && (ts - internalDateMs) < bufferMs) {
        return {
          eligible: false,
          defer: true,
          reason: 'deferred_buffer_window',
          remainingMs: bufferMs - (ts - internalDateMs),
          isNativeSkip: false
        };
      }
    }

    return {
      eligible: true,
      defer: false,
      reason: 'eligible',
      existingUserContentLabelIds: userContentLabels,
      isNativeSkip: false
    };
  }

  /**
   * Scans email subject + body for mandatory deterministic protection triggers.
   */
  function detectProtectiveReasons(preparedEmail) {
    var combined = String((preparedEmail && preparedEmail.subject) || '') + '\n' +
      String((preparedEmail && preparedEmail.body) || '');
    var hits = [];
    for (var i = 0; i < PROTECTIVE_PATTERNS.length; i++) {
      if (PROTECTIVE_PATTERNS[i].re.test(combined)) {
        hits.push(PROTECTIVE_PATTERNS[i].reason);
      }
    }
    return hits;
  }

  /**
   * Computes final safe Gmail actions AFTER AI classification, with a mandatory
   * live re-check of the message's current labels so concurrent native filters or
   * user actions are never overridden.
   */
  function resolvePostAiActions(liveGmailMessage, aiOutcome, preparedEmail, config, labelContext, options) {
    var opts = options || {};
    var liveLabelIds = Array.isArray(liveGmailMessage.labelIds) ? liveGmailMessage.labelIds : [];

    // Re-check live state before mutating Gmail
    if (liveLabelIds.indexOf('TRASH') !== -1 || liveLabelIds.indexOf('SPAM') !== -1) {
      return {
        aborted: true,
        abortReason: 'aborted_moved_to_trash_or_spam',
        addLabelIds: [],
        removeLabelIds: [],
        appliedLevel: 'label_only',
        protectionReasons: []
      };
    }
    if (labelContext.skipLabelId && liveLabelIds.indexOf(labelContext.skipLabelId) !== -1) {
      return {
        aborted: true,
        abortReason: 'aborted_ai_skip_added',
        addLabelIds: [],
        removeLabelIds: [],
        appliedLevel: 'label_only',
        protectionReasons: []
      };
    }
    if (!opts.isManual && !opts.isBatch && config.skipArchived !== false && liveLabelIds.indexOf('INBOX') === -1) {
      return {
        aborted: true,
        abortReason: 'aborted_archived_during_ai',
        addLabelIds: [],
        removeLabelIds: [],
        appliedLevel: 'label_only',
        protectionReasons: []
      };
    }
    if (!opts.isManual && config.skipAlreadyLabeled !== false) {
      var liveUserContent = LabelManager.getUserContentLabelIds(liveLabelIds, labelContext, config);
      if (liveUserContent.length > 0) {
        return {
          aborted: true,
          abortReason: 'aborted_labeled_during_ai',
          addLabelIds: [],
          removeLabelIds: [],
          appliedLevel: 'label_only',
          protectionReasons: []
        };
      }
    }

    var classification = aiOutcome.classification || {};
    var enabledLabels = LabelManager.getEnabledLabels(config, labelContext);
    var enabledById = {};
    for (var i = 0; i < enabledLabels.length; i++) {
      enabledById[enabledLabels[i].gmailLabelId] = enabledLabels[i];
    }

    // Strict whitelist filtering of AI-proposed label IDs
    var matchedConfigs = [];
    var addLabelIds = [];
    var proposed = Array.isArray(classification.label_ids) ? classification.label_ids : [];
    for (var j = 0; j < proposed.length; j++) {
      var lid = proposed[j];
      var cfgObj = enabledById[lid];
      if (!cfgObj) continue; // Drop unknown or disabled label IDs
      matchedConfigs.push(cfgObj);
      if (liveLabelIds.indexOf(lid) === -1 && addLabelIds.indexOf(lid) === -1) {
        addLabelIds.push(lid);
      }
    }

    var effectiveDryRun = opts.dryRun !== undefined ? Boolean(opts.dryRun) : Boolean(config.dryRun);

    // Optional AI/NeedsReview label when uncertain and no labels matched (NEVER create labels in dry-run!)
    if (classification.uncertain === true && matchedConfigs.length === 0 && config.addNeedsReviewLabel === true) {
      var reviewLabelId = labelContext.needsReviewLabelId;
      if (!reviewLabelId && !effectiveDryRun) {
        var ensured = LabelManager.ensureInternalLabel(
          config.needsReviewLabelName || 'AI/NeedsReview',
          LabelManager.getColorPresetById('yellow')
        );
        reviewLabelId = ensured && ensured.id ? ensured.id : '';
      }
      if (reviewLabelId && liveLabelIds.indexOf(reviewLabelId) === -1) {
        addLabelIds.push(reviewLabelId);
      }
    }

    // Determine most conservative automation level across all matched labels
    var resolvedRank = AUTOMATION_RANK.label_only;
    if (matchedConfigs.length > 0) {
      resolvedRank = AUTOMATION_RANK.auto_archive;
      for (var k = 0; k < matchedConfigs.length; k++) {
        var lvl = matchedConfigs[k].automationLevel || 'label_only';
        var r = typeof AUTOMATION_RANK[lvl] === 'number' ? AUTOMATION_RANK[lvl] : AUTOMATION_RANK.label_only;
        if (r < resolvedRank) {
          resolvedRank = r;
        }
      }
    }

    // Mandatory safety protections (Section 9 + Strict AI Output Validation)
    var protectionReasons = [];
    if (opts.isBatch) protectionReasons.push('batch_mode_label_only');
    if (aiOutcome.validSchema === false) protectionReasons.push('invalid_ai_schema');
    if (aiOutcome.unknownLabelIds && aiOutcome.unknownLabelIds.length > 0) protectionReasons.push('unknown_label_id_dropped');
    if (classification.forceLabelOnly === true) protectionReasons.push('force_label_only');
    if (classification.uncertain === true) protectionReasons.push('uncertain_classification');
    if (classification.requires_action === true) protectionReasons.push('requires_action');
    if (classification.requires_reply === true) protectionReasons.push('requires_reply');
    if (classification.requires_attention === true) protectionReasons.push('requires_attention');
    if (classification.priority === 'high') protectionReasons.push('high_priority');
    if (matchedConfigs.length === 0) protectionReasons.push('no_matched_labels');

    for (var p = 0; p < matchedConfigs.length; p++) {
      if (matchedConfigs[p].protectedCategory) {
        protectionReasons.push('protected_category:' + matchedConfigs[p].key);
      }
    }

    var contentProtections = detectProtectiveReasons(preparedEmail);
    for (var cp = 0; cp < contentProtections.length; cp++) {
      protectionReasons.push(contentProtections[cp]);
    }

    if (protectionReasons.length > 0) {
      resolvedRank = AUTOMATION_RANK.label_only;
    }

    var appliedLevel = RANK_TO_LEVEL[resolvedRank] || 'label_only';
    var removeLabelIds = [];

    // Mark as read only for silent_read or auto_archive (and only if currently UNREAD)
    if (resolvedRank >= AUTOMATION_RANK.silent_read && liveLabelIds.indexOf('UNREAD') !== -1) {
      removeLabelIds.push('UNREAD');
    }

    // Archive only for auto_archive (and only if currently in INBOX)
    if (resolvedRank >= AUTOMATION_RANK.auto_archive && liveLabelIds.indexOf('INBOX') !== -1) {
      removeLabelIds.push('INBOX');
    }

    // Optional Gmail native category tab routing (one-way fallback for Primary: Promotions/Social/Updates/Forums)
    var targetGmailCategory = resolveTargetGmailCategory(matchedConfigs, protectionReasons, liveLabelIds, classification, config, opts);
    var appliedGmailCategory = '';
    var categoryRemoveLabelIds = [];
    var needsTwoStepCategoryReset = false;
    var gmailCategoryNote = '';
    if (targetGmailCategory && removeLabelIds.indexOf('INBOX') === -1) {
      needsTwoStepCategoryReset = liveLabelIds.indexOf(targetGmailCategory) !== -1 && liveLabelIds.indexOf('CATEGORY_PERSONAL') === -1;
      appliedGmailCategory = targetGmailCategory;
      if (!needsTwoStepCategoryReset) {
        // Normal transition: atomic swap in Messages.modify + Threads.modify
        if (addLabelIds.indexOf(targetGmailCategory) === -1) {
          addLabelIds.push(targetGmailCategory);
        }
        for (var gc = 0; gc < ALL_GMAIL_CATEGORIES.length; gc++) {
          var existingCat = ALL_GMAIL_CATEGORIES[gc];
          if (existingCat === targetGmailCategory) continue;
          // Always include CATEGORY_PERSONAL (Primary) when moving to a non-Primary tab so Gmail reliably moves it out of Primary
          if (existingCat === 'CATEGORY_PERSONAL' || liveLabelIds.indexOf(existingCat) !== -1) {
            if (removeLabelIds.indexOf(existingCat) === -1) {
              removeLabelIds.push(existingCat);
            }
            if (categoryRemoveLabelIds.indexOf(existingCat) === -1) {
              categoryRemoveLabelIds.push(existingCat);
            }
          }
        }
      }
    } else if (!targetGmailCategory && liveLabelIds.indexOf('INBOX') !== -1 && removeLabelIds.indexOf('INBOX') === -1) {
      // Compute a concise diagnostic note if a bound label or AI gmail_category wanted to route this email
      var desiredCat = '';
      var hasMixedBound = false;
      for (var mc = 0; mc < matchedConfigs.length; mc++) {
        var bCat = matchedConfigs[mc].gmailCategory ? String(matchedConfigs[mc].gmailCategory) : '';
        if (bCat) {
          if (!desiredCat) desiredCat = bCat;
          else if (desiredCat !== bCat) hasMixedBound = true;
        } else if (desiredCat) {
          hasMixedBound = true;
        }
      }
      if (!desiredCat && classification && typeof classification.gmail_category === 'string') {
        desiredCat = classification.gmail_category.trim().toUpperCase();
      }
      if (desiredCat) {
        var activeTabsForNote = getActiveGmailCategoryTabs(config);
        var hasPrimaryForNote = liveLabelIds.indexOf('CATEGORY_PERSONAL') !== -1;
        if (desiredCat !== 'CATEGORY_UPDATES' && liveLabelIds.indexOf(desiredCat) !== -1 && !hasPrimaryForNote) {
          gmailCategoryNote = 'already_in_tab:' + desiredCat;
        } else if (hasBlockingProtectionForCategory(protectionReasons)) {
          gmailCategoryNote = 'blocked_by_safety';
        } else if (activeTabsForNote.indexOf(desiredCat) === -1) {
          gmailCategoryNote = 'tab_disabled:' + desiredCat;
        } else if (hasMixedBound) {
          gmailCategoryNote = 'mixed_labels';
        }
      }
    }

    var matchedLabelNames = matchedConfigs.map(function (c) { return c.name; });

    return {
      aborted: false,
      abortReason: '',
      addLabelIds: addLabelIds,
      removeLabelIds: removeLabelIds,
      categoryRemoveLabelIds: categoryRemoveLabelIds,
      matchedLabelNames: matchedLabelNames,
      appliedLevel: appliedLevel,
      appliedGmailCategory: appliedGmailCategory,
      needsTwoStepCategoryReset: needsTwoStepCategoryReset,
      gmailCategoryNote: gmailCategoryNote,
      protectionReasons: protectionReasons
    };
  }

  /**
   * Inspects sibling messages in the same Gmail thread before applying a thread-level
   * category move (Threads.modify), preventing a single message's category change from
   * overriding AI/Skip, excluded labels/senders, protected labels, or conflicting tabs on siblings.
   */
  function checkThreadSiblingCategorySafety(threadMessages, targetMessageId, targetCategoryId, config, labelContext) {
    if (!Array.isArray(threadMessages) || threadMessages.length <= 1) {
      return { safe: true, conflictReason: '', conflictMessageId: '' };
    }
    var cfg = config || {};
    var excludedLabelIds = Array.isArray(cfg.excludedLabelIds) ? cfg.excludedLabelIds : [];
    var excludedSenders = Array.isArray(cfg.excludedSenders) ? cfg.excludedSenders : [];
    var byId = (labelContext && labelContext.byId) ? labelContext.byId : {};
    var skipLabelId = labelContext ? labelContext.skipLabelId : '';

    for (var i = 0; i < threadMessages.length; i++) {
      var m = threadMessages[i];
      if (!m || m.id === targetMessageId) continue;
      var ids = Array.isArray(m.labelIds) ? m.labelIds : [];
      // Skip non-inbox / trash / spam / draft / sent-only siblings? Wait: AI/Skip on ANY sibling protects the thread!
      if (skipLabelId && ids.indexOf(skipLabelId) !== -1) {
        return { safe: false, conflictReason: 'thread_sibling_ai_skip', conflictMessageId: m.id };
      }
      for (var e = 0; e < excludedLabelIds.length; e++) {
        if (ids.indexOf(excludedLabelIds[e]) !== -1) {
          return { safe: false, conflictReason: 'thread_sibling_excluded_label', conflictMessageId: m.id };
        }
      }
      var headers = (m.payload && Array.isArray(m.payload.headers)) ? m.payload.headers : [];
      var fromHeader = MailPreprocessor.getHeader(headers, 'From');
      if (fromHeader && matchesExcludedSender(fromHeader, excludedSenders)) {
        return { safe: false, conflictReason: 'thread_sibling_excluded_sender', conflictMessageId: m.id };
      }
      for (var l = 0; l < ids.length; l++) {
        var lcfg = byId[ids[l]];
        if (!lcfg) continue;
        if (lcfg.protectedCategory) {
          return { safe: false, conflictReason: 'thread_sibling_protected_label', conflictMessageId: m.id };
        }
        if (lcfg.gmailCategory && lcfg.gmailCategory !== targetCategoryId) {
          return { safe: false, conflictReason: 'thread_sibling_category_conflict', conflictMessageId: m.id };
        }
      }
    }
    return { safe: true, conflictReason: '', conflictMessageId: '' };
  }

  return {
    AUTOMATION_RANK: AUTOMATION_RANK,
    getGmailCategorySkipInfo: getGmailCategorySkipInfo,
    isNonPrimaryCategoryMessage: isNonPrimaryCategoryMessage,
    evaluatePreAiEligibility: evaluatePreAiEligibility,
    detectProtectiveReasons: detectProtectiveReasons,
    checkThreadSiblingCategorySafety: checkThreadSiblingCategorySafety,
    resolvePostAiActions: resolvePostAiActions
  };
})();
