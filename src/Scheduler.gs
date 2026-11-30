/**
 * AI LabelKit - Scheduler.gs
 * Manages hourly Google Workspace Add-on installable triggers (everyHours: 1..24),
 * incremental History API detection, single-message classification pipeline,
 * concurrency locking, quota protection, and user-initiated historical batch processing.
 */

var Scheduler = (function () {
  var HANDLER_SCHEDULED_CHECK = 'runScheduledCheck';
  var MAX_RUN_DURATION_MS = 240 * 1000; // Safe margin below 6-minute Apps Script limit

  /**
   * Synchronizes the installable time-driven trigger.
   * Always deletes ALL existing triggers for runScheduledCheck first to prevent duplicates.
   * Uses .everyHours(intervalHours) in compliance with Google Workspace Add-on trigger rules.
   */
  function syncTrigger(enabled, intervalHours) {
    var existing = ScriptApp.getProjectTriggers();
    var removed = 0;
    for (var i = 0; i < existing.length; i++) {
      if (existing[i].getHandlerFunction() === HANDLER_SCHEDULED_CHECK) {
        ScriptApp.deleteTrigger(existing[i]);
        removed++;
      }
    }

    var hours = parseInt(intervalHours, 10);
    if (ConfigManager.ALLOWED_INTERVAL_HOURS.indexOf(hours) === -1) {
      hours = 1;
    }

    var created = false;
    if (enabled) {
      ScriptApp.newTrigger(HANDLER_SCHEDULED_CHECK)
        .timeBased()
        .everyHours(hours)
        .create();
      created = true;
    }

    return {
      enabled: Boolean(enabled),
      intervalHours: hours,
      removedCount: removed,
      created: created
    };
  }

  function getActiveTriggerCount() {
    var triggers = ScriptApp.getProjectTriggers();
    var count = 0;
    for (var i = 0; i < triggers.length; i++) {
      if (triggers[i].getHandlerFunction() === HANDLER_SCHEDULED_CHECK) {
        count++;
      }
    }
    return count;
  }

  /**
   * Records current Gmail historyId as the incremental starting point so enabling
   * the add-on NEVER automatically classifies the user's existing historical inbox.
   */
  function initializeBaseline() {
    var profile = GmailService.getProfile();
    var historyId = profile && profile.historyId ? String(profile.historyId) : '';
    StateManager.markInitialized(historyId);
    var cfg = ConfigManager.getConfig();
    LabelManager.ensureInternalLabel(cfg.skipLabelName || 'AI/Skip');
    AppLogger.info('initialize_baseline', {
      outcome: 'baseline_recorded',
      skipReason: 'historyId=' + historyId
    });
    return { historyId: historyId };
  }

  /**
   * Processes a single Gmail message end-to-end:
   * Pre-AI gate -> Preprocess -> Classify -> Post-AI live re-check -> Apply -> Log.
   */
  function processSingleMessage(messageId, options) {
    var opts = options || {};
    var started = Date.now();
    var nowMs = opts.nowMs || Date.now();
    var cfg = ConfigManager.getConfig();
    var labelContext = opts.labelContext || LabelManager.buildLabelContext(cfg);

    var gmailMsg;
    try {
      gmailMsg = GmailService.getMessage(messageId, 'full');
    } catch (fetchErr) {
      var errMsg = String(fetchErr && fetchErr.message ? fetchErr.message : fetchErr);
      AppLogger.warn('fetch_message_failed', {
        messageId: messageId,
        outcome: 'skipped_missing',
        error: errMsg,
        durationMs: Date.now() - started
      });
      return { status: 'error', messageId: messageId, error: errMsg };
    }

    // 1. Pre-AI eligibility gate (Native Filter First + 60s buffer + dedup)
    var eligibility = RuleEngine.evaluatePreAiEligibility(gmailMsg, cfg, labelContext, nowMs, opts);
    if (!eligibility.eligible) {
      if (eligibility.defer) {
        StateManager.enqueuePendingMessage(messageId, parseInt(gmailMsg.internalDate || String(nowMs), 10) || nowMs);
        return { status: 'deferred', messageId: messageId, reason: eligibility.reason };
      }

      StateManager.removePendingMessage(messageId);
      StateManager.removeRetry(messageId);

      if (eligibility.isNativeSkip) {
        UsageManager.recordEvent({ skippedNative: 1 });
      } else {
        UsageManager.recordEvent({ skippedOther: 1 });
      }

      if (eligibility.reason !== 'skipped_already_processed') {
        AppLogger.info('message_skipped', {
          messageId: messageId,
          outcome: 'skipped',
          skipReason: eligibility.reason,
          durationMs: Date.now() - started
        });
      }
      return { status: 'skipped', messageId: messageId, reason: eligibility.reason };
    }

    // 2. Preprocess email for minimal token usage
    var existingUserNames = (eligibility.existingUserContentLabelIds || []).map(function (id) {
      return (labelContext.byId[id] && labelContext.byId[id].name) || id;
    });

    var prepared = MailPreprocessor.preprocessGmailMessage(gmailMsg, existingUserNames, cfg, '');

    if (prepared.isShortReply && cfg.shortReplyContextEnabled && prepared.threadId) {
      prepared.threadContext = GmailService.getThreadMinimalContext(prepared.threadId, prepared.messageId);
    }

    // 3. Stateless semantic classification
    var enabledLabels = LabelManager.getEnabledLabels(cfg, labelContext);
    var aiOutcome = Classifier.classifyMessage(prepared, enabledLabels, cfg);

    if (!aiOutcome.ok) {
      // NEVER modify Gmail when API fails!
      UsageManager.recordEvent({ errors: 1 });
      var retryInfo = null;
      if (!opts.isManual && !opts.isBatch && aiOutcome.retryable) {
        retryInfo = StateManager.scheduleRetry(messageId, aiOutcome.error && aiOutcome.error.message, nowMs);
      }
      AppLogger.error('ai_classify_failed', {
        messageId: messageId,
        outcome: 'api_error',
        apiStatus: aiOutcome.error ? String(aiOutcome.error.statusCode || aiOutcome.error.code) : 'error',
        error: aiOutcome.error ? aiOutcome.error.message : 'Unknown AI error',
        durationMs: Date.now() - started
      });
      return {
        status: 'error',
        messageId: messageId,
        error: aiOutcome.error ? aiOutcome.error.message : 'Unknown AI error',
        retryInfo: retryInfo
      };
    }

    // 4. Re-fetch live Gmail message state right before mutating (Section 6)
    var liveMsg = gmailMsg;
    try {
      liveMsg = GmailService.getMessage(messageId, 'minimal');
    } catch (reFetchErr) {
      // If message was deleted during AI call, abort safely
      return { status: 'skipped', messageId: messageId, reason: 'aborted_deleted_during_ai' };
    }

    var resolution = RuleEngine.resolvePostAiActions(liveMsg, aiOutcome, prepared, cfg, labelContext, opts);
    if (resolution.aborted) {
      StateManager.removePendingMessage(messageId);
      StateManager.removeRetry(messageId);
      UsageManager.recordEvent({ skippedNative: 1 });
      AppLogger.info('post_ai_aborted', {
        messageId: messageId,
        outcome: 'aborted',
        skipReason: resolution.abortReason,
        durationMs: Date.now() - started
      });
      return { status: 'skipped', messageId: messageId, reason: resolution.abortReason };
    }

    var isDryRun = opts.dryRun !== undefined ? Boolean(opts.dryRun) : Boolean(cfg.dryRun);
    var modifyResult = { modified: false, addLabelIds: resolution.addLabelIds, removeLabelIds: resolution.removeLabelIds };

    if (!isDryRun && (resolution.addLabelIds.length > 0 || resolution.removeLabelIds.length > 0)) {
      modifyResult = GmailService.modifyMessage(messageId, resolution.addLabelIds, resolution.removeLabelIds);
    }

    // Mark processed on real (non-dry-run) runs to prevent duplicate processing
    if (!isDryRun) {
      StateManager.markMessageProcessed(messageId, nowMs);
      StateManager.removePendingMessage(messageId);
      StateManager.removeRetry(messageId);
    }

    if (aiOutcome.source === 'local_sensitive_rule') {
      UsageManager.recordEvent({ localSensitiveClassified: 1 });
    } else if (aiOutcome.source === 'ai') {
      UsageManager.recordEvent({ aiClassified: 1 });
    }

    var totalTokens = aiOutcome.usage && aiOutcome.usage.source === 'exact'
      ? aiOutcome.usage.totalTokens
      : null;

    AppLogger.info('message_classified', {
      messageId: messageId,
      outcome: isDryRun ? 'dry_run:' + resolution.appliedLevel : resolution.appliedLevel,
      labelNames: resolution.matchedLabelNames,
      skipReason: aiOutcome.unknownLabelIds && aiOutcome.unknownLabelIds.length > 0
        ? 'dropped_unknown_labels:' + aiOutcome.unknownLabelIds.join(',')
        : '',
      apiStatus: aiOutcome.source === 'ai' ? '200' : aiOutcome.source,
      tokens: totalTokens,
      usageSource: aiOutcome.usage ? aiOutcome.usage.source : aiOutcome.source,
      durationMs: Date.now() - started,
      dryRun: isDryRun
    });

    return {
      status: 'classified',
      messageId: messageId,
      dryRun: isDryRun,
      source: aiOutcome.source,
      classification: aiOutcome.classification,
      matchedLabelNames: resolution.matchedLabelNames,
      addLabelIds: resolution.addLabelIds,
      removeLabelIds: resolution.removeLabelIds,
      appliedLevel: resolution.appliedLevel,
      protectionReasons: resolution.protectionReasons,
      unknownLabelIds: aiOutcome.unknownLabelIds || [],
      usage: aiOutcome.usage,
      modified: modifyResult.modified
    };
  }

  /**
   * Main hourly scheduled background check (also called by "Check Now" button).
   * - Exits immediately with ZERO AI calls when there are no new eligible messages.
   * - Protected by LockService.getUserLock() and daily runtime quota guard.
   */
  function runScheduledCheck(options) {
    var opts = options || {};
    var started = Date.now();
    var nowMs = opts.nowMs || Date.now();
    var cfg = ConfigManager.getConfig();

    if (!opts.manualTrigger && !cfg.enabled) {
      return { status: 'paused', checked: 0, classified: 0, skipped: 0, errors: 0 };
    }

    // Concurrency lock
    var lock = LockService.getUserLock();
    if (!lock.tryLock(5000)) {
      return { status: 'locked', checked: 0, classified: 0, skipped: 0, errors: 0, message: '已有任务正在运行 / Another run is active' };
    }

    try {
      // Daily runtime quota guard
      var todayKey = UsageManager.getTodayKey();
      var quota = UsageManager.isNearDailyRuntimeLimit();
      if (!opts.manualTrigger && quota.exceeded) {
        if (StateManager.getQuotaPausedDate() !== todayKey) {
          StateManager.setQuotaPausedDate(todayKey);
          AppLogger.warn('quota_paused', {
            outcome: 'paused_daily_runtime',
            skipReason: 'used=' + quota.usedSeconds + 's/' + quota.limitSeconds + 's'
          });
        }
        return { status: 'quota_paused', checked: 0, classified: 0, skipped: 0, errors: 0 };
      }
      if (!opts.manualTrigger && quota.nearLimit && cfg.autoDowngradeOnQuota && cfg.checkIntervalHours < 4) {
        var nextHours = cfg.checkIntervalHours < 2 ? 2 : 4;
        ConfigManager.saveConfig({ checkIntervalHours: nextHours });
        syncTrigger(true, nextHours);
        AppLogger.warn('quota_downgraded', {
          outcome: 'downgraded_interval',
          skipReason: 'intervalHours=' + nextHours
        });
      }

      // First run safety: record baseline historyId and do NOT scan historical inbox!
      if (!StateManager.isInitialized() || !StateManager.getLastHistoryId()) {
        var baseline = initializeBaseline();
        var initRun = {
          at: new Date(nowMs).toISOString(),
          status: 'initialized',
          durationMs: Date.now() - started,
          checked: 0,
          classified: 0,
          skipped: 0,
          errors: 0,
          message: '已记录增量起点 historyId=' + baseline.historyId
        };
        StateManager.setLastRunInfo(initRun);
        UsageManager.recordEvent({ runtimeMs: initRun.durationMs });
        return initRun;
      }

      // Incremental discovery via Gmail History API
      var lastHistoryId = StateManager.getLastHistoryId();
      var hist = GmailService.listHistory(lastHistoryId);
      var candidateIds = [];
      var seen = {};

      if (hist.expired) {
        // Bounded compensation scan when historyId expired (never traverses whole mailbox!)
        var comp = GmailService.listMessages('in:inbox newer_than:2d', cfg.maxCompensationMessages || 30);
        for (var c = 0; c < comp.messages.length; c++) {
          var cid = comp.messages[c].id;
          if (cid && !seen[cid]) {
            seen[cid] = true;
            candidateIds.push(cid);
          }
        }
        var freshProfile = GmailService.getProfile();
        if (freshProfile && freshProfile.historyId) {
          StateManager.setLastHistoryId(freshProfile.historyId);
        }
        AppLogger.warn('history_expired_compensation', {
          outcome: 'compensation_scan',
          skipReason: 'candidates=' + candidateIds.length
        });
      } else {
        if (hist.historyId) {
          StateManager.setLastHistoryId(hist.historyId);
        }
        for (var h = 0; h < hist.messageIds.length; h++) {
          var hid = hist.messageIds[h];
          if (hid && !seen[hid]) {
            seen[hid] = true;
            candidateIds.push(hid);
          }
        }
      }

      // Record new emails count discovered from history
      if (candidateIds.length > 0) {
        UsageManager.recordEvent({ newEmails: candidateIds.length });
      }

      // Merge pending buffer queue & due retry items
      var pending = StateManager.getPendingQueue();
      for (var p = 0; p < pending.length; p++) {
        var pid = pending[p].messageId;
        if (pid && !seen[pid]) {
          seen[pid] = true;
          candidateIds.push(pid);
        }
      }

      var dueRetries = StateManager.getDueRetryIds(nowMs);
      for (var r = 0; r < dueRetries.length; r++) {
        var rid = dueRetries[r];
        if (rid && !seen[rid]) {
          seen[rid] = true;
          candidateIds.push(rid);
        }
      }

      // Fast exit: ZERO new messages -> ZERO AI API calls!
      if (candidateIds.length === 0) {
        var idleRun = {
          at: new Date(nowMs).toISOString(),
          status: 'ok_no_new_mail',
          durationMs: Date.now() - started,
          checked: 0,
          classified: 0,
          skipped: 0,
          errors: 0,
          message: '无新增待处理邮件'
        };
        StateManager.setLastRunInfo(idleRun);
        UsageManager.recordEvent({ runtimeMs: idleRun.durationMs });
        return idleRun;
      }

      var labelContext = LabelManager.buildLabelContext(cfg);
      var maxPerRun = cfg.maxMessagesPerRun || 20;
      var checked = 0;
      var classified = 0;
      var skipped = 0;
      var deferred = 0;
      var errors = 0;

      for (var idx = 0; idx < candidateIds.length && checked < maxPerRun; idx++) {
        if ((Date.now() - started) >= MAX_RUN_DURATION_MS) {
          // Defer remaining messages cleanly to next run
          for (var rem = idx; rem < candidateIds.length; rem++) {
            StateManager.enqueuePendingMessage(candidateIds[rem], nowMs);
          }
          break;
        }

        checked++;
        var res = processSingleMessage(candidateIds[idx], {
          labelContext: labelContext,
          nowMs: nowMs
        });
        if (res.status === 'classified') classified++;
        else if (res.status === 'skipped') skipped++;
        else if (res.status === 'deferred') deferred++;
        else if (res.status === 'error') errors++;
      }

      // If more candidates remain beyond maxPerRun, keep them in pending queue
      for (var extra = maxPerRun; extra < candidateIds.length; extra++) {
        StateManager.enqueuePendingMessage(candidateIds[extra], nowMs);
      }

      var summary = {
        at: new Date(nowMs).toISOString(),
        status: errors > 0 ? 'completed_with_errors' : 'ok',
        durationMs: Date.now() - started,
        checked: checked,
        classified: classified,
        skipped: skipped,
        deferred: deferred,
        errors: errors,
        message: '检查 ' + checked + ' 封：分类 ' + classified + '，跳过 ' + skipped + (deferred ? '，缓冲 ' + deferred : '') + (errors ? '，错误 ' + errors : '')
      };
      StateManager.setLastRunInfo(summary);
      UsageManager.recordEvent({ runtimeMs: summary.durationMs });
      return summary;
    } finally {
      lock.releaseLock();
    }
  }

  // --- Historical Email Batch Processing (User-initiated only, default label-only) ---

  function buildBatchQuery(params) {
    var parts = [];
    var timeRange = String((params && params.timeRange) || '7d').trim();
    if (timeRange === '7d') parts.push('newer_than:7d');
    else if (timeRange === '30d') parts.push('newer_than:30d');
    else if (timeRange === '90d') parts.push('newer_than:90d');
    else if (timeRange === 'custom') {
      if (params.afterDate) parts.push('after:' + String(params.afterDate).trim());
      if (params.beforeDate) parts.push('before:' + String(params.beforeDate).trim());
    }

    if (params && params.labelFilter && String(params.labelFilter).trim()) {
      parts.push('label:' + String(params.labelFilter).trim().replace(/\s+/g, '-'));
    }

    if (params && params.customQuery && String(params.customQuery).trim()) {
      parts.push(String(params.customQuery).trim());
    }

    // Safety guard: never allow completely unbounded full-mailbox scan
    if (parts.length === 0) {
      parts.push('in:inbox newer_than:7d');
    }

    // Exclude spam & trash
    parts.push('-in:spam -in:trash');
    return parts.join(' ');
  }

  function startBatchJob(params) {
    var query = buildBatchQuery(params);
    var maxCount = Math.min(Math.max(parseInt(params.maxCount, 10) || 30, 1), 200);
    var batchSize = Math.min(Math.max(parseInt(params.batchSize, 10) || 10, 1), 20);
    var dryRun = params.dryRun !== false;

    // Preview estimated count first
    var probe = GmailService.listMessages(query, 1);

    var state = StateManager.setBatchState({
      status: 'running',
      query: query,
      timeRange: params.timeRange || '7d',
      labelFilter: params.labelFilter || '',
      maxCount: maxCount,
      batchSize: batchSize,
      dryRun: dryRun,
      processed: 0,
      classified: 0,
      skipped: 0,
      errors: 0,
      estimatedTotal: Math.min(probe.resultSizeEstimate || 0, maxCount),
      nextPageToken: '',
      startedAt: new Date().toISOString(),
      lastMessage: '已启动批量分类任务 / Batch job started',
      failedIds: []
    });

    return runNextBatchStep();
  }

  function runNextBatchStep() {
    var state = StateManager.getBatchState();
    if (state.status !== 'running') {
      return state;
    }

    var lock = LockService.getUserLock();
    if (!lock.tryLock(5000)) {
      return state;
    }

    var started = Date.now();
    try {
      var remaining = state.maxCount - state.processed;
      if (remaining <= 0) {
        return StateManager.setBatchState(Object.assign({}, state, {
          status: 'completed',
          lastMessage: '批量任务已完成 / Batch completed'
        }));
      }

      var fetchCount = Math.min(state.batchSize || 10, remaining);
      var page = GmailService.listMessages(state.query, fetchCount, state.nextPageToken || undefined);

      if (!page.messages || page.messages.length === 0) {
        return StateManager.setBatchState(Object.assign({}, state, {
          status: 'completed',
          nextPageToken: '',
          lastMessage: '没有更多符合条件的邮件 / No more matching messages'
        }));
      }

      var cfg = ConfigManager.getConfig();
      var labelContext = LabelManager.buildLabelContext(cfg);

      for (var i = 0; i < page.messages.length; i++) {
        if ((Date.now() - started) >= MAX_RUN_DURATION_MS) break;
        if (state.processed >= state.maxCount) break;

        var mid = page.messages[i].id;
        var res = processSingleMessage(mid, {
          isBatch: true,
          dryRun: state.dryRun,
          labelContext: labelContext,
          ignoreProcessed: state.dryRun
        });

        state.processed++;
        if (res.status === 'classified') state.classified++;
        else if (res.status === 'skipped') state.skipped++;
        else if (res.status === 'error') {
          state.errors++;
          if (state.failedIds.indexOf(mid) === -1) state.failedIds.push(mid);
        }
      }

      state.nextPageToken = page.nextPageToken || '';
      if (state.processed >= state.maxCount || !state.nextPageToken) {
        state.status = 'completed';
        state.lastMessage = '批量分类完成：共处理 ' + state.processed + ' 封（分类 ' + state.classified + '，跳过 ' + state.skipped + '，错误 ' + state.errors + '）';
      } else {
        state.lastMessage = '本批完成：进度 ' + state.processed + '/' + state.maxCount + '（点击“继续下一批”继续）';
      }

      return StateManager.setBatchState(state);
    } finally {
      lock.releaseLock();
    }
  }

  function pauseBatchJob() {
    var state = StateManager.getBatchState();
    if (state.status === 'running') {
      return StateManager.setBatchState(Object.assign({}, state, {
        status: 'paused',
        lastMessage: '已暂停批量任务 / Batch paused'
      }));
    }
    return state;
  }

  function resumeBatchJob() {
    var state = StateManager.getBatchState();
    if (state.status === 'paused') {
      StateManager.setBatchState(Object.assign({}, state, { status: 'running' }));
      return runNextBatchStep();
    }
    return state;
  }

  function retryFailedBatch() {
    var state = StateManager.getBatchState();
    if (!state.failedIds || state.failedIds.length === 0) return state;

    var cfg = ConfigManager.getConfig();
    var labelContext = LabelManager.buildLabelContext(cfg);
    var remainingFailed = [];
    var recovered = 0;

    for (var i = 0; i < state.failedIds.length; i++) {
      var mid = state.failedIds[i];
      var res = processSingleMessage(mid, {
        isBatch: true,
        dryRun: state.dryRun,
        labelContext: labelContext,
        ignoreProcessed: true
      });
      if (res.status === 'error') {
        remainingFailed.push(mid);
      } else {
        recovered++;
        if (res.status === 'classified') state.classified++;
        else state.skipped++;
      }
    }

    state.failedIds = remainingFailed;
    state.errors = remainingFailed.length;
    state.lastMessage = '重试完成：恢复 ' + recovered + ' 封，剩余失败 ' + remainingFailed.length + ' 封';
    return StateManager.setBatchState(state);
  }

  function resetBatchJob() {
    return StateManager.setBatchState(StateManager.getDefaultBatchState());
  }

  return {
    HANDLER_SCHEDULED_CHECK: HANDLER_SCHEDULED_CHECK,
    syncTrigger: syncTrigger,
    getActiveTriggerCount: getActiveTriggerCount,
    initializeBaseline: initializeBaseline,
    processSingleMessage: processSingleMessage,
    runScheduledCheck: runScheduledCheck,
    buildBatchQuery: buildBatchQuery,
    startBatchJob: startBatchJob,
    runNextBatchStep: runNextBatchStep,
    pauseBatchJob: pauseBatchJob,
    resumeBatchJob: resumeBatchJob,
    retryFailedBatch: retryFailedBatch,
    resetBatchJob: resetBatchJob
  };
})();
