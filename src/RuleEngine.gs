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
        var ensured = LabelManager.ensureInternalLabel(config.needsReviewLabelName || 'AI/NeedsReview');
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

    var matchedLabelNames = matchedConfigs.map(function (c) { return c.name; });

    return {
      aborted: false,
      abortReason: '',
      addLabelIds: addLabelIds,
      removeLabelIds: removeLabelIds,
      matchedLabelNames: matchedLabelNames,
      appliedLevel: appliedLevel,
      protectionReasons: protectionReasons
    };
  }

  return {
    AUTOMATION_RANK: AUTOMATION_RANK,
    evaluatePreAiEligibility: evaluatePreAiEligibility,
    detectProtectiveReasons: detectProtectiveReasons,
    resolvePostAiActions: resolvePostAiActions
  };
})();
