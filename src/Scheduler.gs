/**
 * AI LabelKit - Scheduler.gs
 * Production-hardened scheduling, locking, incremental sync, recovery, and batch engine:
 * - Separate safe execution budgets: 18s for interactive Gmail Add-on sidebar actions vs 240s for hourly background triggers
 * - Resumable Gmail History API pagination: NEVER commits historyId until pagination is complete AND all IDs are durably persisted
 * - Backpressure-safe queues: NEVER silently drops messages on capacity or errors
 * - Unified LockService.getUserLock() & Message ID dedup across ALL classification entrypoints
 * - Safe batch pagination via pendingBatchIds: early exit NEVER skips remaining page messages
 * - Complete stop/delete-triggers/reset/wipe lifecycle controls
 */

var Scheduler = (function () {
  var HANDLER_SCHEDULED_CHECK = 'runScheduledCheck';
  var TRIGGER_MAX_DURATION_MS = 240 * 1000;      // Safe ceiling under 6-min Apps Script trigger limit
  var INTERACTIVE_MAX_DURATION_MS = 18 * 1000;   // Safe ceiling under 30-sec Gmail Add-on UI action limit
  var INTERACTIVE_MAX_MESSAGES = 5;              // Keep sidebar actions responsive
  var LOCK_TIMEOUT_MS = 5000;

  function withUserLock(options, fn) {
    var opts = options || {};
    if (opts._lockHeld) {
      return fn();
    }
    var lock = LockService.getUserLock();
    if (!lock.tryLock(LOCK_TIMEOUT_MS)) {
      return {
        status: 'locked',
        checked: 0,
        classified: 0,
        skipped: 0,
        errors: 0,
        message: '已有任务正在运行，请稍后重试 / Another task is running; please retry shortly.'
      };
    }
    try {
      return fn();
    } finally {
      lock.releaseLock();
    }
  }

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

  /**
   * Deletes ALL project triggers created for this user by AI LabelKit.
   */
  function deleteAllPluginTriggers() {
    var existing = ScriptApp.getProjectTriggers();
    var removed = 0;
    for (var i = 0; i < existing.length; i++) {
      ScriptApp.deleteTrigger(existing[i]);
      removed++;
    }
    return removed;
  }

  function stopAutomationAndDeleteTriggers() {
    var removed = deleteAllPluginTriggers();
    ConfigManager.saveConfig({ enabled: false });
    AppLogger.info('automation_stopped', {
      outcome: 'stopped',
      skipReason: 'removed_triggers=' + removed
    });
    return { removedTriggers: removed };
  }

  function resetConfiguration() {
    var removed = deleteAllPluginTriggers();
    var defaults = ConfigManager.getDefaultConfig();
    StateManager.writeChunkedJson('ALK_CONFIG_V1', defaults);
    StateManager.resetBatchState && StateManager.resetBatchState();
    StateManager.setBatchState(StateManager.getDefaultBatchState());
    StateManager.clearHistoryResumeState();
    AppLogger.info('config_reset', {
      outcome: 'reset_to_defaults',
      skipReason: 'removed_triggers=' + removed
    });
    return { removedTriggers: removed, config: defaults };
  }

  /**
   * Complete user-data wipe: stops automation, deletes all triggers, clears all API keys
   * and all ALK_* UserProperties. Never modifies Gmail emails or Gmail labels.
   */
  function wipeAllPluginData() {
    var removed = deleteAllPluginTriggers();
    Security.clearAllApiKeys();
    var deletedProps = StateManager.wipeAllPluginProperties();
    return {
      removedTriggers: removed,
      deletedProperties: deletedProps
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

  function initializeBaseline(options) {
    var opts = options || {};
    var profile = GmailService.getProfile();
    var historyId = profile && profile.historyId ? String(profile.historyId) : '';
    StateManager.markInitialized(historyId);
    var cfg = ConfigManager.getConfig();
    if (!opts.dryRun && !cfg.dryRun) {
      LabelManager.ensureInternalLabel(cfg.skipLabelName || 'AI/Skip');
    }
    AppLogger.info('initialize_baseline', {
      outcome: 'baseline_recorded',
      skipReason: 'historyId=' + historyId
    });
    return { historyId: historyId };
  }

  function getNextDayStartMs(nowMs) {
    var d = new Date(nowMs || Date.now());
    d.setUTCHours(24, 5, 0, 0);
    return d.getTime();
  }

  /**
   * Processes a single Gmail message end-to-end under the user lock.
   */
  function processSingleMessage(messageId, options) {
    var opts = options || {};
    return withUserLock(opts, function () {
      var started = Date.now();
      var nowMs = opts.nowMs || Date.now();
      var cfg = ConfigManager.getConfig();
      var effectiveDryRun = opts.dryRun !== undefined ? Boolean(opts.dryRun) : Boolean(cfg.dryRun);
      var labelContext = opts.labelContext || LabelManager.buildLabelContext(cfg);

      var gmailMsg;
      try {
        gmailMsg = GmailService.getMessage(messageId, 'full');
      } catch (fetchErr) {
        var errMsg = String(fetchErr && fetchErr.message ? fetchErr.message : fetchErr);
        var isNotFound = errMsg.indexOf('404') !== -1 || /not\s*found/i.test(errMsg);
        if (isNotFound) {
          StateManager.removePendingMessage(messageId);
          StateManager.removeRetry(messageId);
        }
        AppLogger.warn('fetch_message_failed', {
          messageId: messageId,
          outcome: isNotFound ? 'skipped_missing' : 'fetch_error',
          error: errMsg,
          durationMs: Date.now() - started
        });
        return { status: 'error', messageId: messageId, error: errMsg, retryable: !isNotFound };
      }

      // 1. Pre-AI eligibility gate (Native Filter First + 60s buffer + dedup)
      var eligibility = RuleEngine.evaluatePreAiEligibility(gmailMsg, cfg, labelContext, nowMs, opts);
      if (!eligibility.eligible) {
        if (eligibility.defer) {
          StateManager.enqueuePendingMessage(messageId, parseInt(gmailMsg.internalDate || String(nowMs), 10) || nowMs);
          return { status: 'deferred', messageId: messageId, reason: eligibility.reason };
        }

        if (!effectiveDryRun && !opts.isManual) {
          StateManager.removePendingMessage(messageId);
          StateManager.removeRetry(messageId);
        }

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
        // NEVER modify Gmail when AI call fails or is blocked!
        var errCode = (aiOutcome.error && aiOutcome.error.code) || 'error';
        var errText = (aiOutcome.error && aiOutcome.error.message) || 'Unknown AI error';

        if (errCode === 'token_budget_exceeded') {
          // Defer cleanly to next day rather than dropping or counting as fatal error
          if (!opts.isManual && !opts.isBatch) {
            StateManager.enqueuePendingMessage(messageId, nowMs, { notBeforeMs: getNextDayStartMs(nowMs) });
            StateManager.removeRetry(messageId);
          }
          AppLogger.warn('token_budget_deferred', {
            messageId: messageId,
            outcome: 'deferred_token_budget',
            apiStatus: errCode,
            error: errText,
            durationMs: Date.now() - started
          });
          return {
            status: 'deferred_budget',
            messageId: messageId,
            errorCode: errCode,
            error: errText,
            abortLoop: true
          };
        }

        UsageManager.recordEvent({ errors: 1 });

        var isBlockingConfigErr = (
          errCode === 'auth_error' ||
          errCode === 'api_key_host_mismatch' ||
          errCode === 'consent_required' ||
          errCode === 'missing_api_key' ||
          errCode === 'redirect_blocked'
        );

        var retryInfo = null;
        if (!opts.isManual && !opts.isBatch) {
          if (aiOutcome.retryable) {
            retryInfo = StateManager.scheduleRetry(messageId, errText, nowMs);
            if (retryInfo.scheduled) {
              StateManager.removePendingMessage(messageId);
            } else if (retryInfo.exhausted) {
              StateManager.removePendingMessage(messageId);
            }
            // If retryInfo.queueFull -> keep in pendingQueue (backpressure, never silently drop!)
          } else if (isBlockingConfigErr) {
            // Keep in pendingQueue so recovery happens automatically once user fixes config/key/consent!
            StateManager.enqueuePendingMessage(messageId, nowMs);
          } else {
            // Non-retryable bad request for this specific item -> remove from pending to avoid infinite hot loop
            StateManager.removePendingMessage(messageId);
            StateManager.removeRetry(messageId);
          }
        }

        AppLogger.error('ai_classify_failed', {
          messageId: messageId,
          outcome: 'api_error',
          apiStatus: aiOutcome.error ? String(aiOutcome.error.statusCode || errCode) : 'error',
          error: errText,
          durationMs: Date.now() - started
        });
        return {
          status: 'error',
          messageId: messageId,
          errorCode: errCode,
          error: errText,
          retryInfo: retryInfo,
          abortLoop: isBlockingConfigErr
        };
      }

      // 4. Re-fetch live Gmail message state right before mutating
      var liveMsg;
      try {
        liveMsg = GmailService.getMessage(messageId, 'minimal');
      } catch (reFetchErr) {
        StateManager.removePendingMessage(messageId);
        StateManager.removeRetry(messageId);
        return { status: 'skipped', messageId: messageId, reason: 'aborted_deleted_during_ai' };
      }

      var resolution = RuleEngine.resolvePostAiActions(
        liveMsg,
        aiOutcome,
        prepared,
        cfg,
        labelContext,
        Object.assign({}, opts, { dryRun: effectiveDryRun })
      );

      if (resolution.aborted) {
        if (!effectiveDryRun && !opts.isManual) {
          StateManager.removePendingMessage(messageId);
          StateManager.removeRetry(messageId);
        }
        UsageManager.recordEvent({ skippedNative: 1 });
        AppLogger.info('post_ai_aborted', {
          messageId: messageId,
          outcome: 'aborted',
          skipReason: resolution.abortReason,
          durationMs: Date.now() - started
        });
        return { status: 'skipped', messageId: messageId, reason: resolution.abortReason };
      }

      var modifyResult = { modified: false, addLabelIds: resolution.addLabelIds, removeLabelIds: resolution.removeLabelIds };
      var intendedGmailCategory = resolution.appliedGmailCategory || '';
      var categoryVerifyStatus = '';

      if (!effectiveDryRun && (resolution.addLabelIds.length > 0 || resolution.removeLabelIds.length > 0 || (intendedGmailCategory && resolution.needsTwoStepCategoryReset))) {
        if (resolution.addLabelIds.length > 0 || resolution.removeLabelIds.length > 0) {
          modifyResult = GmailService.modifyMessage(messageId, resolution.addLabelIds, resolution.removeLabelIds);
        }
        // Gmail inbox tabs render at the thread level; apply 2-step reset if already tagged with targetCat, or standard thread category sync
        if (intendedGmailCategory) {
          if (resolution.needsTwoStepCategoryReset) {
            try {
              var resetRes = GmailService.reassignCategoryTwoStep(
                messageId,
                liveMsg && liveMsg.threadId ? liveMsg.threadId : '',
                intendedGmailCategory
              );
              if (resetRes && resetRes.modified) {
                modifyResult.modified = true;
              }
            } catch (twoStepErr) {
              AppLogger.warn('thread_category_sync_failed', {
                messageId: messageId,
                outcome: 'thread_category_sync_failed',
                error: String(twoStepErr && twoStepErr.message ? twoStepErr.message : twoStepErr)
              });
            }
          } else if (liveMsg && liveMsg.threadId) {
            try {
              GmailService.modifyThreadCategory(
                liveMsg.threadId,
                intendedGmailCategory,
                resolution.categoryRemoveLabelIds || ['CATEGORY_PERSONAL']
              );
            } catch (threadCatErr) {
              AppLogger.warn('thread_category_sync_failed', {
                messageId: messageId,
                outcome: 'thread_category_sync_failed',
                error: String(threadCatErr && threadCatErr.message ? threadCatErr.message : threadCatErr)
              });
            }
          }

          // Re-read FINAL thread state AFTER all modify calls finish; only mark reset done after verified success
          var verifyRes = GmailService.verifyThreadCategory(
            liveMsg && liveMsg.threadId ? liveMsg.threadId : '',
            messageId,
            intendedGmailCategory
          );
          categoryVerifyStatus = verifyRes.status;
          if (verifyRes.verified) {
            StateManager.markCategoryResetDone(messageId);
          } else if (verifyRes.status === 'read_error') {
            AppLogger.warn('gmail_category_verify_read_failed', {
              messageId: messageId,
              outcome: 'gmail_category_verify_read_failed',
              targetGmailCategory: intendedGmailCategory,
              categoryVerifyStatus: 'read_error',
              error: verifyRes.error
            });
          } else {
            var actualStr = (verifyRes.actualCategories && verifyRes.actualCategories.length > 0)
              ? verifyRes.actualCategories.join(',')
              : 'none';
            AppLogger.warn('gmail_category_unchanged', {
              messageId: messageId,
              outcome: 'gmail_category_unchanged',
              targetGmailCategory: intendedGmailCategory,
              categoryVerifyStatus: verifyRes.status,
              reason: 'wanted=' + intendedGmailCategory + ', actual=' + actualStr + ', status=' + verifyRes.status
            });
            resolution.gmailCategoryNote = 'gmail_unchanged:' + actualStr;
            resolution.appliedGmailCategory = '';
          }
        }
      }

      // Mark processed on real (non-dry-run) runs to prevent duplicate processing across all entrypoints
      if (!effectiveDryRun) {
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
        outcome: effectiveDryRun ? 'dry_run:' + resolution.appliedLevel : resolution.appliedLevel,
        targetGmailCategory: intendedGmailCategory,
        appliedGmailCategory: resolution.appliedGmailCategory || '',
        categoryVerifyStatus: categoryVerifyStatus,
        gmailCategoryNote: resolution.gmailCategoryNote || '',
        protectionReasons: resolution.protectionReasons || [],
        labelNames: resolution.matchedLabelNames,
        reason: aiOutcome.classification ? aiOutcome.classification.reason : '',
        requiresAction: Boolean(aiOutcome.classification && aiOutcome.classification.requires_action),
        requiresReply: Boolean(aiOutcome.classification && aiOutcome.classification.requires_reply),
        skipReason: aiOutcome.unknownLabelIds && aiOutcome.unknownLabelIds.length > 0
          ? 'dropped_unknown_labels:' + aiOutcome.unknownLabelIds.join(',')
          : (aiOutcome.validSchema === false ? 'schema_guard_label_only' : ''),
        apiStatus: aiOutcome.source === 'ai' ? '200' : aiOutcome.source,
        tokens: totalTokens,
        usageSource: aiOutcome.usage ? aiOutcome.usage.source : aiOutcome.source,
        durationMs: Date.now() - started,
        dryRun: effectiveDryRun
      });

      return {
        status: 'classified',
        messageId: messageId,
        dryRun: effectiveDryRun,
        source: aiOutcome.source,
        classification: aiOutcome.classification,
        matchedLabelNames: resolution.matchedLabelNames,
        addLabelIds: resolution.addLabelIds,
        removeLabelIds: resolution.removeLabelIds,
        appliedLevel: resolution.appliedLevel,
        targetGmailCategory: intendedGmailCategory,
        appliedGmailCategory: resolution.appliedGmailCategory || '',
        categoryVerifyStatus: categoryVerifyStatus,
        gmailCategoryNote: resolution.gmailCategoryNote || '',
        protectionReasons: resolution.protectionReasons,
        unknownLabelIds: aiOutcome.unknownLabelIds || [],
        usage: aiOutcome.usage,
        modified: modifyResult.modified
      };
    });
  }

  /**
   * Main hourly scheduled background check (also called by interactive "Check Now").
   * - Respects distinct time/message budgets for interactive (18s / 5 msgs) vs trigger (240s / maxMessagesPerRun).
   * - Persists ALL newly discovered IDs into pendingQueue BEFORE committing historyId.
   * - NEVER commits historyId if pagination is incomplete or queue backpressure occurred.
   */
  function runScheduledCheck(options) {
    var opts = options || {};
    var started = Date.now();
    var nowMs = opts.nowMs || Date.now();
    var isInteractive = Boolean(opts.manualTrigger);
    var cfg = ConfigManager.getConfig();

    if (!isInteractive && !cfg.enabled) {
      return { status: 'paused', checked: 0, classified: 0, skipped: 0, errors: 0 };
    }

    return withUserLock(opts, function () {
      var timeBudgetMs = opts.maxDurationMs || (isInteractive ? INTERACTIVE_MAX_DURATION_MS : TRIGGER_MAX_DURATION_MS);
      var maxHistoryPages = opts.maxHistoryPages || (isInteractive ? 2 : 5);

      // Daily runtime quota guard (background runs)
      var todayKey = UsageManager.getTodayKey();
      var quota = UsageManager.isNearDailyRuntimeLimit();
      if (!isInteractive && quota.exceeded) {
        if (StateManager.getQuotaPausedDate() !== todayKey) {
          StateManager.setQuotaPausedDate(todayKey);
          AppLogger.warn('quota_paused', {
            outcome: 'paused_daily_runtime',
            skipReason: 'used=' + quota.usedSeconds + 's/' + quota.limitSeconds + 's'
          });
        }
        return { status: 'quota_paused', checked: 0, classified: 0, skipped: 0, errors: 0 };
      }
      if (!isInteractive && quota.nearLimit && cfg.autoDowngradeOnQuota && cfg.checkIntervalHours < 4) {
        var nextHours = cfg.checkIntervalHours < 2 ? 2 : 4;
        ConfigManager.saveConfig({ checkIntervalHours: nextHours });
        syncTrigger(true, nextHours);
        AppLogger.warn('quota_downgraded', {
          outcome: 'downgraded_interval',
          skipReason: 'intervalHours=' + nextHours
        });
      }

      // First run safety: record baseline historyId and NEVER scan historical inbox
      if (!StateManager.isInitialized() || !StateManager.getLastHistoryId()) {
        var baseline = initializeBaseline({ dryRun: cfg.dryRun });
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

      // Incremental discovery with resumable pagination & backpressure-safe cursor commit
      var resumeState = StateManager.getHistoryResumeState();
      var startHistoryId = resumeState ? resumeState.startHistoryId : StateManager.getLastHistoryId();
      var hist = GmailService.listHistory(startHistoryId, {
        startPageToken: resumeState ? resumeState.nextPageToken : null,
        pendingCommitHistoryId: resumeState ? resumeState.pendingCommitHistoryId : '',
        maxPages: maxHistoryPages
      });

      var discoveredIds = [];
      var historyBackpressure = false;

      if (hist.expired) {
        StateManager.clearHistoryResumeState();
        var comp = GmailService.listMessages('in:inbox newer_than:2d', cfg.maxCompensationMessages || 30);
        for (var c = 0; c < comp.messages.length; c++) {
          if (comp.messages[c].id) discoveredIds.push(comp.messages[c].id);
        }
        var compPersist = StateManager.enqueuePendingMessages(discoveredIds, nowMs, {
          maxItems: opts.maxPendingItems
        });
        if (compPersist.allPersisted) {
          var freshProfile = GmailService.getProfile();
          if (freshProfile && freshProfile.historyId) {
            StateManager.setLastHistoryId(freshProfile.historyId);
          }
        } else {
          historyBackpressure = true;
          AppLogger.warn('queue_backpressure', {
            outcome: 'cursor_held_compensation',
            skipReason: 'overflow=' + compPersist.overflowCount
          });
        }
        AppLogger.warn('history_expired_compensation', {
          outcome: 'compensation_scan',
          skipReason: 'candidates=' + discoveredIds.length
        });
      } else {
        discoveredIds = hist.messageIds || [];
        var persistRes = StateManager.enqueuePendingMessages(discoveredIds, nowMs, {
          maxItems: opts.maxPendingItems
        });

        if (!persistRes.allPersisted) {
          // Queue full -> DO NOT commit historyId and DO NOT advance pageToken!
          historyBackpressure = true;
          AppLogger.warn('queue_backpressure', {
            outcome: 'cursor_held',
            skipReason: 'overflow=' + persistRes.overflowCount + ',queueSize=' + persistRes.size
          });
        } else if (!hist.complete) {
          // Pagination incomplete -> DO NOT commit historyId! Save nextPageToken to resume next run.
          StateManager.setHistoryResumeState({
            startHistoryId: startHistoryId,
            nextPageToken: hist.nextPageToken,
            pendingCommitHistoryId: hist.historyId
          });
          AppLogger.info('history_pagination_resumable', {
            outcome: 'partial_page_persisted',
            skipReason: 'persisted=' + persistRes.addedCount
          });
        } else {
          // Pagination 100% complete AND all IDs durably persisted -> safe to commit cursor!
          StateManager.clearHistoryResumeState();
          if (hist.historyId) {
            StateManager.setLastHistoryId(hist.historyId);
          }
        }
      }

      if (discoveredIds.length > 0) {
        UsageManager.recordEvent({ newEmails: discoveredIds.length });
      }

      // Build due candidate list from durable pendingQueue + due retryQueue
      var candidateIds = [];
      var seen = {};
      var duePending = StateManager.getDuePendingIds(nowMs);
      for (var p = 0; p < duePending.length; p++) {
        if (!seen[duePending[p]]) {
          seen[duePending[p]] = true;
          candidateIds.push(duePending[p]);
        }
      }
      var dueRetries = StateManager.getDueRetryIds(nowMs);
      for (var r = 0; r < dueRetries.length; r++) {
        if (!seen[dueRetries[r]]) {
          seen[dueRetries[r]] = true;
          candidateIds.push(dueRetries[r]);
        }
      }

      // Fast exit: ZERO due candidates -> ZERO AI API calls (unless a background historical batch is running)
      if (candidateIds.length === 0) {
        var bgBatchIdle = maybeContinueBackgroundBatch(started, timeBudgetMs, isInteractive);
        var idleMsg = bgBatchIdle
          ? ('无新邮件；后台历史整理进度 ' + bgBatchIdle.processed + '/' + bgBatchIdle.maxCount)
          : '无新增待处理邮件';
        var idleRun = {
          at: new Date(nowMs).toISOString(),
          status: 'ok_no_new_mail',
          durationMs: Date.now() - started,
          checked: 0,
          classified: 0,
          skipped: 0,
          errors: 0,
          batchProgress: bgBatchIdle ? (bgBatchIdle.processed + '/' + bgBatchIdle.maxCount) : '',
          message: idleMsg
        };
        StateManager.setLastRunInfo(idleRun);
        UsageManager.recordEvent({ runtimeMs: idleRun.durationMs });
        return idleRun;
      }

      var labelContext = LabelManager.buildLabelContext(cfg);
      var maxPerRun = isInteractive
        ? Math.min(cfg.maxMessagesPerRun || 20, opts.interactiveMaxMessages || INTERACTIVE_MAX_MESSAGES)
        : (cfg.maxMessagesPerRun || 20);

      var checked = 0;
      var classified = 0;
      var skipped = 0;
      var deferred = 0;
      var errors = 0;
      var stoppedEarlyReason = '';

      for (var idx = 0; idx < candidateIds.length && checked < maxPerRun; idx++) {
        if ((Date.now() - started) >= timeBudgetMs) {
          stoppedEarlyReason = 'time_budget_reached';
          break;
        }

        checked++;
        var res;
        try {
          res = processSingleMessage(candidateIds[idx], {
            _lockHeld: true,
            labelContext: labelContext,
            nowMs: nowMs
          });
        } catch (unexpectedErr) {
          // Unexpected runtime exception: keep message in pendingQueue for recovery, log, continue cleanly
          errors++;
          UsageManager.recordEvent({ errors: 1 });
          AppLogger.error('unexpected_message_exception', {
            messageId: candidateIds[idx],
            outcome: 'preserved_for_recovery',
            error: String(unexpectedErr && unexpectedErr.message ? unexpectedErr.message : unexpectedErr)
          });
          continue;
        }

        if (res.status === 'classified') classified++;
        else if (res.status === 'skipped') skipped++;
        else if (res.status === 'deferred' || res.status === 'deferred_budget') deferred++;
        else if (res.status === 'error') errors++;

        if (res.abortLoop) {
          stoppedEarlyReason = res.errorCode || 'aborted';
          break;
        }
      }

      if (!stoppedEarlyReason) {
        maybeContinueBackgroundBatch(started, timeBudgetMs, isInteractive);
      }

      var summaryStatus = errors > 0 ? 'completed_with_errors'
        : (stoppedEarlyReason || (historyBackpressure ? 'partial_backpressure' : 'ok'));

      var summary = {
        at: new Date(nowMs).toISOString(),
        status: summaryStatus,
        durationMs: Date.now() - started,
        checked: checked,
        classified: classified,
        skipped: skipped,
        deferred: deferred,
        errors: errors,
        remainingPending: StateManager.getPendingQueue().length,
        message: '检查 ' + checked + ' 封：分类 ' + classified + '，跳过 ' + skipped +
          (deferred ? '，缓冲/延期 ' + deferred : '') +
          (errors ? '，错误 ' + errors : '') +
          (stoppedEarlyReason ? '（已安全保存进度）' : '')
      };
      StateManager.setLastRunInfo(summary);
      UsageManager.recordEvent({ runtimeMs: summary.durationMs });
      return summary;
    });
  }

  // --- Historical Email Batch Processing (Safe Pagination + Interactive & Background Auto-Continue + User Lock) ---

  function maybeContinueBackgroundBatch(runStartedMs, runBudgetMs, isInteractive) {
    if (isInteractive) return null;
    var batchState = StateManager.getBatchState();
    if (!batchState || batchState.status !== 'running' || batchState.autoContinueInBackground === false) {
      return null;
    }
    var remainingBudgetMs = runBudgetMs - (Date.now() - runStartedMs);
    if (remainingBudgetMs < 20000) {
      return null;
    }
    return runNextBatchStep({
      _lockHeld: true,
      isBackground: true,
      maxDurationMs: Math.min(180000, remainingBudgetMs),
      maxStepMessages: 50
    });
  }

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

    if (parts.length === 0) {
      parts.push('in:inbox newer_than:7d');
    }

    var cfg = ConfigManager.getConfig();
    var joinedSoFar = parts.join(' ');
    if (cfg.onlyPrimaryCategory === true && !/\bcategory:/i.test(joinedSoFar)) {
      var activeTabs = Array.isArray(cfg.enabledGmailCategoryTabs)
        ? cfg.enabledGmailCategoryTabs
        : ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS'];
      var tabQueryMap = {
        CATEGORY_PROMOTIONS: '-category:promotions',
        CATEGORY_SOCIAL: '-category:social',
        CATEGORY_UPDATES: '-category:updates',
        CATEGORY_FORUMS: '-category:forums'
      };
      for (var tq = 0; tq < activeTabs.length; tq++) {
        if (tabQueryMap[activeTabs[tq]]) {
          parts.push(tabQueryMap[activeTabs[tq]]);
        }
      }
    }

    parts.push('-in:spam -in:trash');
    return parts.join(' ');
  }

  function startBatchJob(params, runOptions) {
    var query = buildBatchQuery(params);
    var maxCount = Math.min(Math.max(parseInt(params.maxCount, 10) || 30, 1), 200);
    var batchSize = Math.min(Math.max(parseInt(params.batchSize, 10) || 15, 1), 50);
    var dryRun = params.dryRun !== false;
    var autoContinueInBackground = params.autoContinueInBackground !== false;

    var probe = GmailService.listMessages(query, 1);

    StateManager.setBatchState({
      status: 'running',
      query: query,
      timeRange: params.timeRange || '7d',
      labelFilter: params.labelFilter || '',
      maxCount: maxCount,
      batchSize: batchSize,
      dryRun: dryRun,
      autoContinueInBackground: autoContinueInBackground,
      processed: 0,
      classified: 0,
      skipped: 0,
      errors: 0,
      estimatedTotal: Math.min(probe.resultSizeEstimate || 0, maxCount),
      nextPageToken: '',
      hasFetchedFirstPage: false,
      pendingBatchIds: [],
      startedAt: new Date().toISOString(),
      lastMessage: '已启动批量分类任务 / Batch job started',
      failedIds: []
    });

    return runNextBatchStep(runOptions);
  }

  /**
   * Executes one bounded batch step safely:
   * - Fetches a page into pendingBatchIds ONLY when pendingBatchIds is empty.
   * - Consumes pendingBatchIds one by one; if execution time budget hits mid-page,
   *   unprocessed IDs remain in pendingBatchIds and are NEVER skipped!
   * - In background trigger mode (opts.isBackground), advances across multiple pages up to maxStepMessages.
   */
  function runNextBatchStep(options) {
    var opts = options || {};
    var state = StateManager.getBatchState();
    if (state.status !== 'running') {
      return state;
    }

    var lockResult = withUserLock(opts, function () {
      var started = Date.now();
      var timeBudgetMs = opts.maxDurationMs !== undefined ? opts.maxDurationMs : INTERACTIVE_MAX_DURATION_MS;
      var remainingAllowed = state.maxCount - state.processed;

      if (remainingAllowed <= 0) {
        return StateManager.setBatchState(Object.assign({}, state, {
          status: 'completed',
          pendingBatchIds: [],
          lastMessage: '批量任务已完成 / Batch completed'
        }));
      }

      var cfg = ConfigManager.getConfig();
      var labelContext = LabelManager.buildLabelContext(cfg);
      var stepCap = opts.maxStepMessages
        ? Math.min(opts.maxStepMessages, remainingAllowed)
        : Math.min(state.batchSize || 15, remainingAllowed);
      var processedThisStep = 0;

      while (processedThisStep < stepCap && state.processed < state.maxCount) {
        // Fetch next page ONLY when buffered page IDs are empty
        if (state.pendingBatchIds.length === 0) {
          if (state.hasFetchedFirstPage && !state.nextPageToken) {
            break;
          }
          var fetchCount = Math.min(state.batchSize || 15, state.maxCount - state.processed, stepCap - processedThisStep);
          var page = GmailService.listMessages(state.query, fetchCount, state.nextPageToken || undefined);
          state.hasFetchedFirstPage = true;
          state.nextPageToken = page.nextPageToken || '';
          state.pendingBatchIds = (page.messages || []).map(function (m) { return m.id; }).filter(Boolean);

          if (state.pendingBatchIds.length === 0) {
            break;
          }
          // Persist fetched page before starting AI calls so timeout/crash cannot lose it
          StateManager.setBatchState(state);
        }

        if ((Date.now() - started) >= timeBudgetMs) {
          break;
        }

        var mid = state.pendingBatchIds[0];
        var res;
        try {
          res = processSingleMessage(mid, {
            _lockHeld: true,
            isBatch: true,
            dryRun: state.dryRun,
            labelContext: labelContext,
            ignoreProcessed: state.dryRun
          });
        } catch (batchErr) {
          res = { status: 'error', error: String(batchErr && batchErr.message ? batchErr.message : batchErr) };
        }

        if (res.status === 'deferred_budget' || (res.abortLoop && res.status === 'error')) {
          // Keep unprocessed ID at head of pendingBatchIds and pause cleanly for recovery
          state.status = 'paused';
          state.lastMessage = '已暂停：' + (res.error || '需先处理配置或额度限制');
          return StateManager.setBatchState(state);
        }

        // Remove from pendingBatchIds ONLY after handled
        state.pendingBatchIds.shift();
        state.processed++;
        processedThisStep++;

        if (res.status === 'classified') state.classified++;
        else if (res.status === 'skipped') state.skipped++;
        else if (res.status === 'error') {
          state.errors++;
          if (state.failedIds.indexOf(mid) === -1) state.failedIds.push(mid);
        }

        // Checkpoint progress after each message so timeout never loses work
        StateManager.setBatchState(state);

        // In interactive mode, stop after finishing the current fetched page if not background
        if (!opts.isBackground && state.pendingBatchIds.length === 0) {
          break;
        }
      }

      var hasMore = state.processed < state.maxCount && (state.pendingBatchIds.length > 0 || Boolean(state.nextPageToken));
      if (!hasMore) {
        state.status = 'completed';
        state.pendingBatchIds = [];
        state.lastMessage = '批量分类完成：共处理 ' + state.processed + ' 封（分类 ' + state.classified + '，跳过 ' + state.skipped + '，错误 ' + state.errors + '）';
      } else if (state.autoContinueInBackground !== false && cfg.enabled) {
        state.lastMessage = '已完成 ' + state.processed + '/' + state.maxCount + '（剩余将由后台定时任务静默继续，也可手动加速）';
      } else {
        state.lastMessage = '本批完成：进度 ' + state.processed + '/' + state.maxCount + '（点击“继续下一批”继续）';
      }

      return StateManager.setBatchState(state);
    });

    return lockResult && lockResult.status === 'locked' ? state : lockResult;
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

  function resumeBatchJob(options) {
    var state = StateManager.getBatchState();
    if (state.status === 'paused') {
      StateManager.setBatchState(Object.assign({}, state, { status: 'running' }));
      return runNextBatchStep(options);
    }
    return state;
  }

  function retryFailedBatch(options) {
    var opts = options || {};
    var state = StateManager.getBatchState();
    if (!state.failedIds || state.failedIds.length === 0) return state;

    var lockResult = withUserLock(opts, function () {
      var started = Date.now();
      var timeBudgetMs = opts.maxDurationMs || INTERACTIVE_MAX_DURATION_MS;
      var cfg = ConfigManager.getConfig();
      var labelContext = LabelManager.buildLabelContext(cfg);
      var remainingFailed = [];
      var recovered = 0;

      for (var i = 0; i < state.failedIds.length; i++) {
        if ((Date.now() - started) >= timeBudgetMs) {
          remainingFailed = remainingFailed.concat(state.failedIds.slice(i));
          break;
        }
        var mid = state.failedIds[i];
        var res = processSingleMessage(mid, {
          _lockHeld: true,
          isBatch: true,
          dryRun: state.dryRun,
          labelContext: labelContext,
          ignoreProcessed: true
        });
        if (res.status === 'error' || res.status === 'deferred_budget') {
          remainingFailed.push(mid);
          if (res.abortLoop) {
            remainingFailed = remainingFailed.concat(state.failedIds.slice(i + 1));
            break;
          }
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
    });

    return lockResult && lockResult.status === 'locked' ? state : lockResult;
  }

  function resetBatchJob() {
    return StateManager.setBatchState(StateManager.getDefaultBatchState());
  }

  /**
   * 0-Token retroactive sync: moves already-labeled Inbox emails into their bound
   * Gmail native category tab (Promotions / Social / Updates / Forums).
   * - Never invokes AI (0 tokens).
   * - Never archives or marks read (keeps INBOX and UNREAD intact).
   * - Conservatively skips any email that also carries a protected or conflicting user label, or AI/Skip.
   */
  function syncLabeledEmailsToGmailCategories(options) {
    var opts = options || {};
    return withUserLock(opts, function () {
      var started = Date.now();
      var cfg = ConfigManager.getConfig();
      var effectiveDryRun = opts.dryRun !== undefined ? Boolean(opts.dryRun) : Boolean(cfg.dryRun);
      var timeBudgetMs = opts.maxDurationMs || INTERACTIVE_MAX_DURATION_MS;
      var maxMessages = Math.min(Math.max(parseInt(opts.maxMessages, 10) || 50, 1), 100);
      var filterLabelId = opts.gmailLabelId ? String(opts.gmailLabelId) : '';

      var activeTabs = Array.isArray(cfg.enabledGmailCategoryTabs)
        ? cfg.enabledGmailCategoryTabs
        : ConfigManager.DEFAULT_ENABLED_GMAIL_TABS;

      var allCategories = [
        'CATEGORY_PERSONAL',
        'CATEGORY_PROMOTIONS',
        'CATEGORY_SOCIAL',
        'CATEGORY_UPDATES',
        'CATEGORY_FORUMS'
      ];
      var excludeTokenMap = {
        CATEGORY_PROMOTIONS: '-category:promotions',
        CATEGORY_SOCIAL: '-category:social',
        CATEGORY_UPDATES: '-category:updates',
        CATEGORY_FORUMS: '-category:forums'
      };

      var cfgByLabelId = {};
      var targetLabels = [];
      for (var i = 0; i < (cfg.labels || []).length; i++) {
        var lbl = cfg.labels[i];
        if (!lbl || !lbl.gmailLabelId) continue;
        cfgByLabelId[lbl.gmailLabelId] = lbl;
        if (filterLabelId && lbl.gmailLabelId !== filterLabelId) continue;
        if (!filterLabelId && !lbl.enabled) continue;
        if (lbl.protectedCategory) continue;
        var cat = lbl.gmailCategory ? String(lbl.gmailCategory) : '';
        if (cat && activeTabs.indexOf(cat) !== -1 && excludeTokenMap[cat]) {
          targetLabels.push(lbl);
        }
      }

      if (targetLabels.length === 0) {
        return {
          status: 'no_bound_labels',
          dryRun: effectiveDryRun,
          checked: 0,
          moved: 0,
          skipped: 0,
          skippedConflict: 0,
          hasMore: false,
          targetLabels: 0,
          durationMs: Date.now() - started
        };
      }

      var labelContext = opts.labelContext || LabelManager.buildLabelContext(cfg);
      var excludedLabelIds = cfg.excludedLabelIds || [];
      var seenMsgIds = {};
      var checked = 0;
      var moved = 0;
      var skipped = 0;
      var skippedConflict = 0;
      var unchangedByGmail = 0;
      var hasMore = false;

      for (var t = 0; t < targetLabels.length; t++) {
        if ((Date.now() - started) >= timeBudgetMs || checked >= maxMessages) {
          hasMore = true;
          break;
        }
        var targetLbl = targetLabels[t];
        var targetCat = String(targetLbl.gmailCategory);

        // Strictly scoped to INBOX emails ALREADY carrying our bound AI label (never scans unlabeled Gmail tab emails).
        // Using labelIds without -category:xxx also catches stuck emails that carry CATEGORY_UPDATES yet remain in Primary,
        // while StateManager.isCategoryResetDone ensures each email is 2-step reset at most once.
        var remaining = maxMessages - checked;
        var listRes = GmailService.listMessages('', Math.min(remaining, 50), '', ['INBOX', targetLbl.gmailLabelId]);
        var items = (listRes && Array.isArray(listRes.messages)) ? listRes.messages : [];
        if (listRes && listRes.nextPageToken) {
          hasMore = true;
        }

        for (var m = 0; m < items.length; m++) {
          if ((Date.now() - started) >= timeBudgetMs || checked >= maxMessages) {
            hasMore = true;
            break;
          }
          var mid = items[m] && items[m].id;
          if (!mid || seenMsgIds[mid]) continue;
          seenMsgIds[mid] = true;

          var liveMsg;
          try {
            liveMsg = GmailService.getMessage(mid, 'minimal');
          } catch (e) {
            continue;
          }
          var liveIds = Array.isArray(liveMsg && liveMsg.labelIds) ? liveMsg.labelIds : [];
          if (liveIds.indexOf('INBOX') === -1 || liveIds.indexOf('TRASH') !== -1 || liveIds.indexOf('SPAM') !== -1 || liveIds.indexOf('DRAFT') !== -1) {
            continue;
          }
          var hasPrimary = liveIds.indexOf('CATEGORY_PERSONAL') !== -1;
          if (liveIds.indexOf(targetLbl.gmailLabelId) === -1) {
            continue;
          }
          var alreadyTaggedOnly = liveIds.indexOf(targetCat) !== -1 && !hasPrimary;
          if (alreadyTaggedOnly && StateManager.isCategoryResetDone(mid)) {
            continue;
          }

          checked++;

          // Respect AI/Skip and user-excluded labels
          if (labelContext.skipLabelId && liveIds.indexOf(labelContext.skipLabelId) !== -1) {
            skipped++;
            continue;
          }
          var hasExcluded = false;
          for (var ex = 0; ex < excludedLabelIds.length; ex++) {
            if (liveIds.indexOf(excludedLabelIds[ex]) !== -1) {
              hasExcluded = true;
              break;
            }
          }
          if (hasExcluded) {
            skipped++;
            continue;
          }

          // Conservative multi-label guard: skip if message also carries any protected, unbound, or conflicting user content label
          var userContentIds = LabelManager.getUserContentLabelIds(liveIds, labelContext, cfg);
          var conflict = false;
          for (var u = 0; u < userContentIds.length; u++) {
            var otherId = userContentIds[u];
            if (otherId === targetLbl.gmailLabelId) continue;
            var otherCfg = cfgByLabelId[otherId];
            if (!otherCfg || otherCfg.protectedCategory || otherCfg.gmailCategory !== targetCat) {
              conflict = true;
              break;
            }
          }
          if (conflict) {
            skipped++;
            skippedConflict++;
            continue;
          }

          var removeCats = [];
          for (var c = 0; c < allCategories.length; c++) {
            var cid = allCategories[c];
            if (cid === targetCat) continue;
            if (cid === 'CATEGORY_PERSONAL' || liveIds.indexOf(cid) !== -1) {
              removeCats.push(cid);
            }
          }

          if (!effectiveDryRun) {
            try {
              if (alreadyTaggedOnly) {
                // 2-step Nuke & Pave reset for stuck emails already carrying targetCat without CATEGORY_PERSONAL
                GmailService.reassignCategoryTwoStep(mid, liveMsg.threadId || '', targetCat);
              } else {
                GmailService.modifyMessage(mid, [targetCat], removeCats);
                if (liveMsg.threadId) {
                  GmailService.modifyThreadCategory(liveMsg.threadId, targetCat, removeCats);
                }
              }
            } catch (syncModErr) {
              AppLogger.warn('thread_category_sync_failed', {
                messageId: mid,
                outcome: 'thread_category_sync_failed',
                targetGmailCategory: targetCat,
                categoryVerifyStatus: 'write_error',
                error: String(syncModErr && syncModErr.message ? syncModErr.message : syncModErr)
              });
              skipped++;
              continue;
            }

            // Re-read FINAL thread state AFTER all modify calls; ONLY mark reset done when verified!
            var syncVerify = GmailService.verifyThreadCategory(liveMsg.threadId || '', mid, targetCat);
            if (syncVerify.status === 'read_error') {
              AppLogger.warn('gmail_category_verify_read_failed', {
                messageId: mid,
                outcome: 'gmail_category_verify_read_failed',
                targetGmailCategory: targetCat,
                categoryVerifyStatus: 'read_error',
                error: syncVerify.error
              });
              skipped++;
              continue;
            }
            if (!syncVerify.verified) {
              unchangedByGmail++;
              continue;
            }
            StateManager.markCategoryResetDone(mid);
          }
          moved++;
        }
      }

      // If nothing needed moving, quickly check whether inbox emails with these labels ALREADY carry the target Gmail category
      // (a common reason emails still appear in Primary is that the user hasn't enabled the Updates/Forums tab in Gmail Inbox settings!)
      var alreadyInTargetTab = false;
      var sampleTargetCategory = '';
      if (moved === 0 && skippedConflict === 0) {
        for (var p = 0; p < targetLabels.length; p++) {
          var pLbl = targetLabels[p];
          var pCat = String(pLbl.gmailCategory);
          try {
            var probe = GmailService.listMessages('', 1, '', ['INBOX', pLbl.gmailLabelId, pCat]);
            if (probe && Array.isArray(probe.messages) && probe.messages.length > 0) {
              alreadyInTargetTab = true;
              sampleTargetCategory = pCat;
              break;
            }
          } catch (probeErr) {
            // ignore probe error
          }
        }
      }

      AppLogger.info('sync_gmail_categories', {
        outcome: effectiveDryRun ? 'dry_run:sync_gmail_categories' : 'sync_gmail_categories',
        reason: 'moved=' + moved + ', skipped=' + skipped + ', conflict=' + skippedConflict +
          (unchangedByGmail > 0 ? ', gmail_unchanged=' + unchangedByGmail : '') +
          (alreadyInTargetTab ? ', already_in_tab=' + sampleTargetCategory : ''),
        tokens: 0,
        usageSource: 'local',
        durationMs: Date.now() - started,
        dryRun: effectiveDryRun
      });

      return {
        status: 'ok',
        dryRun: effectiveDryRun,
        checked: checked,
        moved: moved,
        skipped: skipped,
        skippedConflict: skippedConflict,
        unchangedByGmail: unchangedByGmail,
        alreadyInTargetTab: alreadyInTargetTab,
        sampleTargetCategory: sampleTargetCategory,
        hasMore: hasMore,
        targetLabels: targetLabels.length,
        durationMs: Date.now() - started
      };
    });
  }

  return {
    HANDLER_SCHEDULED_CHECK: HANDLER_SCHEDULED_CHECK,
    TRIGGER_MAX_DURATION_MS: TRIGGER_MAX_DURATION_MS,
    INTERACTIVE_MAX_DURATION_MS: INTERACTIVE_MAX_DURATION_MS,
    INTERACTIVE_MAX_MESSAGES: INTERACTIVE_MAX_MESSAGES,
    syncTrigger: syncTrigger,
    deleteAllPluginTriggers: deleteAllPluginTriggers,
    stopAutomationAndDeleteTriggers: stopAutomationAndDeleteTriggers,
    resetConfiguration: resetConfiguration,
    wipeAllPluginData: wipeAllPluginData,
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
    resetBatchJob: resetBatchJob,
    syncLabeledEmailsToGmailCategories: syncLabeledEmailsToGmailCategories
  };
})();
