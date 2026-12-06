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
    var opts = Object.assign({ lockTimeoutMs: LOCK_TIMEOUT_MS }, options || {});
    return StateManager.withUserLock(opts, fn);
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
    var triggerErrMsg = '';
    if (enabled) {
      try {
        ScriptApp.newTrigger(HANDLER_SCHEDULED_CHECK)
          .timeBased()
          .everyHours(hours)
          .create();
        created = true;
        StateManager.setTriggerError('');
        StateManager.setStopRequestedAt(0);
      } catch (trigErr) {
        triggerErrMsg = String(trigErr && trigErr.message ? trigErr.message : trigErr);
        StateManager.setTriggerError(triggerErrMsg);
        AppLogger.error('trigger_sync_failed', {
          outcome: 'trigger_create_failed',
          error: triggerErrMsg
        });
      }
    } else {
      StateManager.setTriggerError('');
    }

    return {
      ok: !triggerErrMsg,
      enabled: Boolean(enabled),
      intervalHours: hours,
      removedCount: removed,
      created: created,
      error: triggerErrMsg
    };
  }

  /**
   * Deletes ONLY AI LabelKit's own scheduled check triggers (never deletes unrelated project triggers).
   */
  function deleteAllPluginTriggers() {
    var existing = ScriptApp.getProjectTriggers();
    var removed = 0;
    for (var i = 0; i < existing.length; i++) {
      if (existing[i].getHandlerFunction() === HANDLER_SCHEDULED_CHECK) {
        ScriptApp.deleteTrigger(existing[i]);
        removed++;
      }
    }
    return removed;
  }

  function stopAutomationAndDeleteTriggers() {
    StateManager.setStopRequestedAt(Date.now());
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
      var effectiveDryRun = Boolean(cfg.dryRun) || Boolean(opts.dryRun);
      var labelContext = opts.labelContext || LabelManager.buildLabelContext(cfg);

      var gmailMsg;
      try {
        gmailMsg = GmailService.getMessage(messageId, 'full');
      } catch (fetchErr) {
        var errMsg = String(fetchErr && fetchErr.message ? fetchErr.message : fetchErr);
        var isNotFound = errMsg.indexOf('404') !== -1 || /not\s*found/i.test(errMsg);
        if (isNotFound && !effectiveDryRun) {
          StateManager.removePendingMessage(messageId);
          StateManager.removeRetry(messageId);
        }
        AppLogger.warn('fetch_message_failed', {
          messageId: messageId,
          outcome: isNotFound ? 'skipped_missing' : 'fetch_error',
          error: errMsg,
          durationMs: Date.now() - started,
          dryRun: effectiveDryRun
        });
        return { status: 'error', messageId: messageId, error: errMsg, retryable: !isNotFound };
      }

      // 1. Pre-AI eligibility gate (Native Filter First + 60s buffer + dedup)
      var preCachedDecision = (!opts.isManual && !effectiveDryRun) ? StateManager.getPendingDecision(messageId, nowMs) : null;
      var eligibility = RuleEngine.evaluatePreAiEligibility(gmailMsg, cfg, labelContext, nowMs, opts);
      // Allow resuming our OWN partially-completed pending decision (e.g., label applied earlier, category retry failed to persist)
      if (!eligibility.eligible && eligibility.reason === 'skipped_existing_user_label' &&
          preCachedDecision && preCachedDecision.classification && Array.isArray(preCachedDecision.classification.label_ids)) {
        var existingUserIds = eligibility.existingUserContentLabelIds || [];
        var allOwnedByDecision = existingUserIds.length > 0 && existingUserIds.every(function (id) {
          return preCachedDecision.classification.label_ids.indexOf(id) !== -1;
        });
        if (allOwnedByDecision) {
          eligibility = Object.assign({}, eligibility, { eligible: true, reason: 'resuming_pending_decision' });
        }
      }
      if (!eligibility.eligible) {
        if (eligibility.defer) {
          if (!effectiveDryRun) {
            StateManager.enqueuePendingMessage(messageId, parseInt(gmailMsg.internalDate || String(nowMs), 10) || nowMs);
          }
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

      // 3. Stateless semantic classification (reuse persisted 0-token decision if prior Gmail refetch failed transiently)
      var enabledLabels = LabelManager.getEnabledLabels(cfg, labelContext);
      var cachedDecision = (!opts.isManual && !effectiveDryRun) ? StateManager.getPendingDecision(messageId, nowMs) : null;
      var aiOutcome;
      if (cachedDecision && cachedDecision.ok && cachedDecision.classification) {
        aiOutcome = cachedDecision;
      } else {
        // Check remaining time budget BEFORE launching an external AI HTTP call so add-on / trigger never times out mid-request
        if (opts.deadlineMs && (opts.deadlineMs - Date.now()) < (opts.minAiMarginMs !== undefined ? opts.minAiMarginMs : 4000)) {
          return {
            status: 'deferred_time_budget',
            messageId: messageId,
            errorCode: 'time_budget_reached',
            abortLoop: true
          };
        }
        aiOutcome = Classifier.classifyMessage(prepared, enabledLabels, cfg);
      }

      if (!aiOutcome.ok) {
        // NEVER modify Gmail when AI call fails or is blocked!
        var errCode = (aiOutcome.error && aiOutcome.error.code) || 'error';
        var errText = (aiOutcome.error && aiOutcome.error.message) || 'Unknown AI error';

        if (errCode === 'token_budget_exceeded') {
          // Defer cleanly to next day rather than dropping or counting as fatal error
          if (!effectiveDryRun && !opts.isManual && !opts.isBatch) {
            StateManager.enqueuePendingMessage(messageId, nowMs, { notBeforeMs: getNextDayStartMs(nowMs) });
            StateManager.removeRetry(messageId);
          }
          AppLogger.warn('token_budget_deferred', {
            messageId: messageId,
            outcome: 'deferred_token_budget',
            apiStatus: errCode,
            error: errText,
            durationMs: Date.now() - started,
            dryRun: effectiveDryRun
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
        if (!effectiveDryRun && !opts.isManual && !opts.isBatch) {
          if (aiOutcome.retryable) {
            retryInfo = StateManager.scheduleRetry(messageId, errText, nowMs);
            if (retryInfo.scheduled || retryInfo.movedToFailed) {
              StateManager.removePendingMessage(messageId);
            }
            // If retryInfo.queueFull or writeFailed -> keep in pendingQueue (backpressure, never silently drop!)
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

      // 4. Re-fetch live Gmail message state right before mutating.
      // ONLY explicit 404 is treated as deleted during AI; transient errors (503/429/network) preserve the AI decision & retry!
      var liveMsg;
      try {
        liveMsg = GmailService.getMessage(messageId, 'minimal');
      } catch (reFetchErr) {
        var reFetchMsg = String(reFetchErr && reFetchErr.message ? reFetchErr.message : reFetchErr);
        var isReFetchNotFound = reFetchMsg.indexOf('404') !== -1 || /not\s*found/i.test(reFetchMsg);
        if (isReFetchNotFound) {
          if (!effectiveDryRun) {
            StateManager.removePendingMessage(messageId);
            StateManager.removeRetry(messageId);
            StateManager.removePendingDecision(messageId);
          }
          return { status: 'skipped', messageId: messageId, reason: 'aborted_deleted_during_ai' };
        }
        // Transient re-fetch error -> persist already-computed AI decision for 0-token retry!
        if (!effectiveDryRun) {
          StateManager.savePendingDecision(messageId, aiOutcome, nowMs);
          if (!opts.isManual && !opts.isBatch) {
            var rfRetry = StateManager.scheduleRetry(messageId, 'refetch_error: ' + reFetchMsg, nowMs);
            if (rfRetry.scheduled || rfRetry.movedToFailed) {
              StateManager.removePendingMessage(messageId);
            }
          }
        }
        AppLogger.warn('gmail_refetch_transient_error', {
          messageId: messageId,
          outcome: 'refetch_retry_scheduled',
          error: reFetchMsg,
          durationMs: Date.now() - started,
          dryRun: effectiveDryRun
        });
        return {
          status: 'error',
          messageId: messageId,
          errorCode: 'gmail_refetch_failed',
          error: reFetchMsg,
          retryable: true
        };
      }

      // Stop-flag re-check before mutating Gmail in background runs (prevents in-flight automation writing after Stop)
      if (!effectiveDryRun && !opts.isManual && !opts.isBatch) {
        var freshCfgCheck = ConfigManager.getConfig();
        var stopAt = StateManager.getStopRequestedAt();
        if (!freshCfgCheck.enabled || (stopAt > 0 && stopAt >= started)) {
          StateManager.savePendingDecision(messageId, aiOutcome, nowMs);
          AppLogger.info('post_ai_aborted', {
            messageId: messageId,
            outcome: 'aborted_automation_stopped',
            skipReason: 'automation_stopped_mid_flight',
            durationMs: Date.now() - started
          });
          return { status: 'skipped', messageId: messageId, reason: 'aborted_automation_stopped', abortLoop: true };
        }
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
      var actualGmailCategories = [];
      var categoryDeferReason = '';
      var needsCategoryRetry = false;
      var catRetryResult = null;

      // Thread-level sibling safety check BEFORE any category mutation (FAIL CLOSED!):
      // If thread metadata cannot be read (503/429/network), NEVER proceed blindly with Threads.modify!
      if (intendedGmailCategory && liveMsg && liveMsg.threadId) {
        var threadMeta = GmailService.getThreadMessagesMetadata(liveMsg.threadId);
        if (!threadMeta.ok) {
          // Fail Closed: strip category mutation from this pass and enqueue 0-token retry
          resolution.addLabelIds = resolution.addLabelIds.filter(function (id) { return id !== intendedGmailCategory; });
          var failClosedRem = resolution.categoryRemoveLabelIds || [];
          resolution.removeLabelIds = resolution.removeLabelIds.filter(function (id) { return failClosedRem.indexOf(id) === -1; });
          resolution.categoryRemoveLabelIds = [];
          resolution.needsTwoStepCategoryReset = false;
          resolution.appliedGmailCategory = '';
          resolution.gmailCategoryNote = 'verify_read_error';
          categoryVerifyStatus = 'read_error';
          categoryDeferReason = threadMeta.error || 'thread_metadata_read_failed';
          if (!effectiveDryRun) {
            needsCategoryRetry = true;
            catRetryResult = StateManager.scheduleCategoryRetry(
              messageId,
              liveMsg.threadId,
              intendedGmailCategory,
              'thread_meta_read_error: ' + categoryDeferReason,
              nowMs
            );
          }
          AppLogger.warn('thread_safety_check_failed', {
            messageId: messageId,
            outcome: 'fail_closed_category_deferred',
            targetGmailCategory: intendedGmailCategory,
            categoryVerifyStatus: 'read_error',
            error: categoryDeferReason
          });
        } else if (threadMeta.messages.length > 1) {
          var siblingSafety = RuleEngine.checkThreadSiblingCategorySafety(
            threadMeta.messages,
            messageId,
            intendedGmailCategory,
            cfg,
            labelContext
          );
          if (!siblingSafety.safe) {
            resolution.addLabelIds = resolution.addLabelIds.filter(function (id) { return id !== intendedGmailCategory; });
            var catRemList = resolution.categoryRemoveLabelIds || [];
            resolution.removeLabelIds = resolution.removeLabelIds.filter(function (id) { return catRemList.indexOf(id) === -1; });
            resolution.categoryRemoveLabelIds = [];
            resolution.needsTwoStepCategoryReset = false;
            resolution.appliedGmailCategory = '';
            resolution.gmailCategoryNote = siblingSafety.conflictReason;
            if (resolution.protectionReasons.indexOf(siblingSafety.conflictReason) === -1) {
              resolution.protectionReasons.push(siblingSafety.conflictReason);
            }
            intendedGmailCategory = '';
          }
        }
      }

      // Persist AI decision BEFORE mutating Gmail so transient write failures recover at 0 AI tokens!
      if (!effectiveDryRun && aiOutcome && aiOutcome.ok) {
        StateManager.savePendingDecision(messageId, aiOutcome, nowMs);
      }

      // If Fail-Closed thread check ALREADY failed to persist into CategoryRetryQueue, abort BEFORE mutating Gmail!
      var preWriteCatPersistFailed = Boolean(
        !effectiveDryRun && needsCategoryRetry && (!catRetryResult || (!catRetryResult.scheduled && !catRetryResult.movedToFailed))
      );

      var shouldRunCategoryWrite = Boolean(intendedGmailCategory && !categoryDeferReason);
      if (!effectiveDryRun && !preWriteCatPersistFailed && (resolution.addLabelIds.length > 0 || resolution.removeLabelIds.length > 0 || (shouldRunCategoryWrite && resolution.needsTwoStepCategoryReset))) {
        if (resolution.addLabelIds.length > 0 || resolution.removeLabelIds.length > 0) {
          try {
            modifyResult = GmailService.modifyMessage(messageId, resolution.addLabelIds, resolution.removeLabelIds);
          } catch (msgModErr) {
            var msgModErrStr = String(msgModErr && msgModErr.message ? msgModErr.message : msgModErr);
            if (!opts.isManual && !opts.isBatch) {
              var modRetry = StateManager.scheduleRetry(messageId, 'gmail_modify_failed: ' + msgModErrStr, nowMs);
              if (modRetry.scheduled || modRetry.movedToFailed) {
                StateManager.removePendingMessage(messageId);
              }
            }
            AppLogger.error('gmail_modify_failed', {
              messageId: messageId,
              outcome: 'gmail_write_error_decision_saved',
              error: msgModErrStr,
              durationMs: Date.now() - started
            });
            return {
              status: 'error',
              messageId: messageId,
              errorCode: 'gmail_modify_failed',
              error: msgModErrStr,
              retryable: true
            };
          }
        }
        if (shouldRunCategoryWrite) {
          var verifyRes = checkExistingUpdatesCategory(liveMsg, intendedGmailCategory);
          var useTwoStepReset = resolution.needsTwoStepCategoryReset && intendedGmailCategory !== 'CATEGORY_UPDATES';
          var categoryWriteFailed = false;
          var categoryWriteErrMsg = '';
          if (!verifyRes) {
            try {
              if (useTwoStepReset) {
                var prevCategories = (liveMsg.labelIds || []).filter(function (id) { return id.indexOf('CATEGORY_') === 0; });
                modifyResult.modified = GmailService.reassignCategoryTwoStep(
                  messageId, liveMsg.threadId || '', intendedGmailCategory, prevCategories
                ).modified || modifyResult.modified;
              } else if (liveMsg.threadId) {
                modifyResult.modified = GmailService.modifyThreadCategory(liveMsg.threadId, intendedGmailCategory).modified || modifyResult.modified;
              } else if (resolution.needsTwoStepCategoryReset) {
                var competingCategories = liveMsg.labelIds.filter(function (id) {
                  return id.indexOf('CATEGORY_') === 0 && id !== intendedGmailCategory;
                });
                modifyResult.modified = GmailService.modifyMessage(messageId, [intendedGmailCategory], competingCategories).modified || modifyResult.modified;
              }
            } catch (categoryWriteError) {
              categoryWriteFailed = true;
              categoryWriteErrMsg = String(categoryWriteError && categoryWriteError.message ? categoryWriteError.message : categoryWriteError);
              AppLogger.warn('thread_category_sync_failed', {
                messageId: messageId,
                outcome: 'thread_category_sync_failed',
                targetGmailCategory: intendedGmailCategory,
                categoryVerifyStatus: 'write_error',
                error: categoryWriteErrMsg
              });
            }
            verifyRes = GmailService.verifyThreadCategory(liveMsg.threadId || '', messageId, intendedGmailCategory);
          }

          actualGmailCategories = Array.isArray(verifyRes.actualCategories) ? verifyRes.actualCategories : [];
          // A failed reset may have restored the same target label during rollback.
          var categoryVerified = verifyRes.verified && !(categoryWriteFailed && useTwoStepReset);
          categoryVerifyStatus = categoryWriteFailed && !categoryVerified ? 'write_error' : verifyRes.status;
          if (categoryVerified) {
            StateManager.markCategoryResetDone(messageId, {
              threadId: liveMsg && liveMsg.threadId ? liveMsg.threadId : '',
              targetCategory: intendedGmailCategory,
              threadMessageCount: verifyRes.threadMessageCount || 0
            });
            StateManager.removeCategoryRetry(messageId);
          } else if (categoryVerifyStatus === 'still_in_primary') {
            resolution.appliedGmailCategory = '';
            StateManager.removeCategoryRetry(messageId);
          } else if (verifyRes.status === 'read_error') {
            // Unverified read failure MUST NOT report appliedGmailCategory as succeeded
            resolution.appliedGmailCategory = '';
            resolution.gmailCategoryNote = 'verify_read_error';
            needsCategoryRetry = true;
            catRetryResult = StateManager.scheduleCategoryRetry(
              messageId,
              liveMsg && liveMsg.threadId ? liveMsg.threadId : '',
              intendedGmailCategory,
              verifyRes.error || categoryWriteErrMsg || 'read_error',
              nowMs
            );
            AppLogger.warn('gmail_category_verify_read_failed', {
              messageId: messageId,
              outcome: 'gmail_category_verify_read_failed',
              targetGmailCategory: intendedGmailCategory,
              categoryVerifyStatus: 'read_error',
              error: verifyRes.error
            });
          } else {
            var actualStr = (actualGmailCategories.length > 0)
              ? actualGmailCategories.join(',')
              : 'none';
            needsCategoryRetry = true;
            catRetryResult = StateManager.scheduleCategoryRetry(
              messageId,
              liveMsg && liveMsg.threadId ? liveMsg.threadId : '',
              intendedGmailCategory,
              categoryWriteErrMsg || ('status=' + verifyRes.status + ',actual=' + actualStr),
              nowMs
            );
            AppLogger.warn('gmail_category_unchanged', {
              messageId: messageId,
              outcome: 'gmail_category_unchanged',
              targetGmailCategory: intendedGmailCategory,
              actualGmailCategories: actualGmailCategories,
              categoryVerifyStatus: categoryVerifyStatus,
              reason: 'wanted=' + intendedGmailCategory + ', actual=' + actualStr + ', status=' + categoryVerifyStatus
            });
            if (!categoryWriteFailed) resolution.gmailCategoryNote = 'gmail_unchanged:' + actualStr;
            resolution.appliedGmailCategory = '';
          }
        }
      }

      // CRITICAL PERSISTENCE CHECK (#1): If a category retry was needed but failed to persist
      // (retry queue full, failed queue full, or storage write failed), FORBID marking processed
      // or removing the original task / AI decision!
      if (!effectiveDryRun && needsCategoryRetry && (!catRetryResult || (!catRetryResult.scheduled && !catRetryResult.movedToFailed))) {
        var catPersistReason = (catRetryResult && catRetryResult.writeFailed)
          ? 'category_retry_write_failed'
          : 'category_retry_queue_full';
        AppLogger.error('category_retry_persist_failed', {
          messageId: messageId,
          outcome: 'preserved_original_task',
          targetGmailCategory: intendedGmailCategory,
          categoryVerifyStatus: categoryVerifyStatus,
          error: catPersistReason
        });
        return {
          status: 'error',
          messageId: messageId,
          dryRun: false,
          errorCode: 'category_retry_persist_failed',
          error: catPersistReason,
          retryable: true,
          targetGmailCategory: intendedGmailCategory,
          appliedGmailCategory: '',
          actualGmailCategories: actualGmailCategories,
          categoryVerifyStatus: categoryVerifyStatus,
          modified: modifyResult.modified
        };
      }

      // Mark processed on real (non-dry-run) runs ONLY when all state transitions persisted cleanly
      if (!effectiveDryRun) {
        StateManager.markMessageProcessed(messageId, nowMs);
        StateManager.removePendingMessage(messageId);
        StateManager.removeRetry(messageId);
        StateManager.removePendingDecision(messageId);
        StateManager.removeFailedTask(messageId);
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
        actualGmailCategories: actualGmailCategories,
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
        actualGmailCategories: actualGmailCategories,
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
      // Critical storage corruption guard: NEVER proceed with formal processing when config/queues are unrecoverably corrupt!
      if (StateManager.checkCriticalStorageHealth) {
        var storageHealth = StateManager.checkCriticalStorageHealth();
        if (!storageHealth.healthy) {
          var corruptNames = storageHealth.corruptedKeys.map(function (c) { return c.key + ':' + c.reason; }).join(', ');
          AppLogger.error('critical_storage_corrupted', {
            outcome: 'halted_storage_corrupted',
            error: corruptNames
          });
          return {
            at: new Date(nowMs).toISOString(),
            status: 'storage_corrupted',
            durationMs: Date.now() - started,
            checked: 0,
            classified: 0,
            skipped: 0,
            errors: 1,
            corruptedKeys: storageHealth.corruptedKeys,
            message: '检测到关键存储损坏，已暂停正式任务以防数据覆盖 / Critical storage corrupted; formal run halted.'
          };
        }
      }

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

      var isDryRunMode = Boolean(cfg.dryRun) || Boolean(opts.dryRun);

      // First run safety: record baseline historyId and NEVER scan historical inbox
      if (!StateManager.isInitialized() || !StateManager.getLastHistoryId()) {
        if (isDryRunMode) {
          return {
            at: new Date(nowMs).toISOString(),
            status: 'dry_run_uninitialized',
            dryRun: true,
            durationMs: Date.now() - started,
            checked: 0,
            classified: 0,
            skipped: 0,
            errors: 0,
            message: '试运行模式：未提交正式增量起点 / Dry-run: baseline cursor not committed'
          };
        }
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
      // In Dry-Run mode: read-only discovery — NEVER advance real historyId or mutate production queues!
      var resumeState = StateManager.getHistoryResumeState();
      var startHistoryId = resumeState ? resumeState.startHistoryId : StateManager.getLastHistoryId();
      var hist = GmailService.listHistory(startHistoryId, {
        startPageToken: resumeState ? resumeState.nextPageToken : null,
        pendingCommitHistoryId: resumeState ? resumeState.pendingCommitHistoryId : '',
        maxPages: maxHistoryPages
      });

      var discoveredIds = [];
      var historyBackpressure = false;
      var compensationTruncated = false;

      if (hist.expired) {
        // Capture recovery start historyId BEFORE compensation scan so emails arriving DURING scan are not missed!
        var recoveryStartHistoryId = '';
        if (!isDryRunMode) {
          var freshProfile = GmailService.getProfile();
          if (freshProfile && freshProfile.historyId) {
            recoveryStartHistoryId = String(freshProfile.historyId);
          }
        }
        var compCap = cfg.maxCompensationMessages || 30;
        var compPageToken = '';
        var compRemainingToken = '';
        while (discoveredIds.length < compCap) {
          var comp = GmailService.listMessages('in:inbox newer_than:2d', Math.min(compCap - discoveredIds.length, 50), compPageToken || undefined);
          var compMsgs = (comp && Array.isArray(comp.messages)) ? comp.messages : [];
          for (var c = 0; c < compMsgs.length; c++) {
            if (compMsgs[c].id) discoveredIds.push(compMsgs[c].id);
          }
          if (comp && comp.nextPageToken) {
            if (discoveredIds.length >= compCap) {
              compensationTruncated = true;
              compRemainingToken = String(comp.nextPageToken);
              break;
            }
            compPageToken = comp.nextPageToken;
          } else {
            break;
          }
        }
        if (!isDryRunMode) {
          StateManager.clearHistoryResumeState();
          var compPersist = StateManager.enqueuePendingMessages(discoveredIds, nowMs, {
            maxItems: opts.maxPendingItems
          });
          if (compPersist.allPersisted && !compPersist.writeFailed) {
            if (recoveryStartHistoryId) {
              StateManager.setLastHistoryId(recoveryStartHistoryId);
            }
            if (compensationTruncated && compRemainingToken) {
              StateManager.setHistoryCompensationState({
                query: 'in:inbox newer_than:2d',
                nextPageToken: compRemainingToken,
                scannedCount: discoveredIds.length,
                recoveryStartHistoryId: recoveryStartHistoryId,
                startedAtMs: nowMs
              });
            } else {
              StateManager.clearHistoryCompensationState();
            }
          } else {
            historyBackpressure = true;
            AppLogger.warn('queue_backpressure', {
              outcome: 'cursor_held_compensation',
              skipReason: 'overflow=' + compPersist.overflowCount + (compPersist.writeFailed ? ',write_failed=true' : '')
            });
          }
        }
        AppLogger.warn('history_expired_compensation', {
          outcome: isDryRunMode ? 'dry_run:compensation_scan' : (compensationTruncated ? 'compensation_scan_truncated' : 'compensation_scan'),
          skipReason: 'candidates=' + discoveredIds.length + (compensationTruncated ? ',truncated_at=' + compCap : ''),
          dryRun: isDryRunMode
        });
      } else {
        discoveredIds = hist.messageIds || [];
        if (!isDryRunMode) {
          var persistRes = StateManager.enqueuePendingMessages(discoveredIds, nowMs, {
            maxItems: opts.maxPendingItems
          });

          if (!persistRes.allPersisted || persistRes.writeFailed) {
            // Queue full or storage write failed -> DO NOT commit historyId and DO NOT advance pageToken!
            historyBackpressure = true;
            AppLogger.warn('queue_backpressure', {
              outcome: 'cursor_held',
              skipReason: 'overflow=' + persistRes.overflowCount + ',queueSize=' + persistRes.size + (persistRes.writeFailed ? ',write_failed=true' : '')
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

          // If an earlier History-expired compensation scan had remaining pages, continue one bounded recovery batch!
          if (!historyBackpressure && StateManager.getHistoryCompensationState()) {
            var compResume = resumeHistoryCompensation({
              _lockHeld: true,
              nowMs: nowMs,
              maxPendingItems: opts.maxPendingItems
            });
            if (compResume && compResume.hasMore) {
              compensationTruncated = true;
            }
          }
        }
      }

      if (discoveredIds.length > 0 && !isDryRunMode) {
        UsageManager.recordEvent({ newEmails: discoveredIds.length });
      }

      // Build due candidate list with fair interleaving (pending vs due retries) so retries never starve!
      var pendingPool = StateManager.getDuePendingIds(nowMs).slice();
      if (isDryRunMode) {
        for (var d = 0; d < discoveredIds.length; d++) {
          if (discoveredIds[d] && pendingPool.indexOf(discoveredIds[d]) === -1) {
            pendingPool.push(discoveredIds[d]);
          }
        }
      }
      var retryPool = StateManager.getDueRetryIds(nowMs).slice();
      var candidateIds = [];
      var seen = {};
      var pIdx = 0;
      var rIdx = 0;
      while (pIdx < pendingPool.length || rIdx < retryPool.length) {
        // Interleave up to 2 new messages then 1 retry so both progress fairly
        for (var pTake = 0; pTake < 2 && pIdx < pendingPool.length; pTake++) {
          var pid = pendingPool[pIdx++];
          if (pid && !seen[pid]) {
            seen[pid] = true;
            candidateIds.push(pid);
          }
        }
        if (rIdx < retryPool.length) {
          var rid = retryPool[rIdx++];
          if (rid && !seen[rid]) {
            seen[rid] = true;
            candidateIds.push(rid);
          }
        }
      }

      var labelContext = null;

      // Always drain due 0-token category migration retries BEFORE idle exit!
      // Ensures failed category migrations recover even when ZERO new emails arrive.
      var catRetryRes = { processed: 0, succeeded: 0, failed: 0, cancelled: 0 };
      if (!isDryRunMode && (Date.now() - started) < timeBudgetMs) {
        var dueCatRetries = StateManager.getDueCategoryRetries(nowMs);
        if (dueCatRetries.length > 0) {
          labelContext = LabelManager.buildLabelContext(cfg);
          var catRetryBudgetMs = Math.min(15000, Math.max(2000, Math.floor(timeBudgetMs * 0.3)));
          catRetryRes = processDueCategoryRetries({
            _lockHeld: true,
            nowMs: nowMs,
            startedMs: started,
            labelContext: labelContext,
            maxDurationMs: catRetryBudgetMs
          });
        }
      }

      // Fast exit: ZERO due candidates -> ZERO AI API calls (unless a background historical batch is running)
      if (candidateIds.length === 0) {
        var bgBatchIdle = maybeContinueBackgroundBatch(started, timeBudgetMs, isInteractive);
        var idleMsg = bgBatchIdle
          ? ('无新邮件；后台历史整理进度 ' + bgBatchIdle.processed + '/' + bgBatchIdle.maxCount)
          : (catRetryRes.processed > 0
            ? ('无新邮件；完成 ' + catRetryRes.succeeded + '/' + catRetryRes.processed + ' 封分类重试（0 Token）')
            : '无新增待处理邮件');
        var idleRun = {
          at: new Date(nowMs).toISOString(),
          status: 'ok_no_new_mail',
          durationMs: Date.now() - started,
          checked: 0,
          classified: 0,
          skipped: 0,
          errors: 0,
          categoryRetriesProcessed: catRetryRes.processed || 0,
          categoryRetriesSucceeded: catRetryRes.succeeded || 0,
          compensationTruncated: compensationTruncated,
          batchProgress: bgBatchIdle ? (bgBatchIdle.processed + '/' + bgBatchIdle.maxCount) : '',
          message: idleMsg
        };
        StateManager.setLastRunInfo(idleRun);
        UsageManager.recordEvent({ runtimeMs: idleRun.durationMs });
        return idleRun;
      }

      if (!labelContext) {
        labelContext = LabelManager.buildLabelContext(cfg);
      }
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
          var runDeadlineMs = started + timeBudgetMs;
          var runAiMarginMs = timeBudgetMs > 6000 ? 4000 : 0;
          res = processSingleMessage(candidateIds[idx], {
            _lockHeld: true,
            labelContext: labelContext,
            nowMs: nowMs,
            dryRun: isDryRunMode,
            deadlineMs: runDeadlineMs,
            minAiMarginMs: runAiMarginMs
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
        else if (res.status === 'deferred' || res.status === 'deferred_budget' || res.status === 'deferred_time_budget') deferred++;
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
        categoryRetriesProcessed: catRetryRes.processed || 0,
        categoryRetriesSucceeded: catRetryRes.succeeded || 0,
        compensationTruncated: compensationTruncated,
        remainingPending: StateManager.getPendingQueue().length,
        message: '检查 ' + checked + ' 封：分类 ' + classified + '，跳过 ' + skipped +
          (deferred ? '，缓冲/延期 ' + deferred : '') +
          (errors ? '，错误 ' + errors : '') +
          (catRetryRes.processed ? '，分类重试 ' + catRetryRes.succeeded + '/' + catRetryRes.processed : '') +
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
        var tabId = activeTabs[tq];
        // Do not exclude -category:updates by default since Gmail shows many CATEGORY_UPDATES mails in Primary
        if (tabId === 'CATEGORY_UPDATES' && cfg.skipUpdatesCategory !== true) {
          continue;
        }
        if (tabQueryMap[tabId]) {
          parts.push(tabQueryMap[tabId]);
        }
      }
    }

    parts.push('-in:spam -in:trash');
    return parts.join(' ');
  }

  function startBatchJob(params, runOptions) {
    var initResult = withUserLock(runOptions, function () {
      var cfg = ConfigManager.getConfig();
      var query = buildBatchQuery(params);
      var maxCount = Math.min(Math.max(parseInt(params.maxCount, 10) || 30, 1), 200);
      var batchSize = Math.min(Math.max(parseInt(params.batchSize, 10) || 15, 1), 50);
      var dryRun = Boolean(cfg.dryRun) || (params.dryRun !== false);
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

      return runNextBatchStep(Object.assign({}, runOptions || {}, { _lockHeld: true }));
    });
    return initResult;
  }

  /**
   * Executes one bounded batch step safely:
   * - Acquires user lock FIRST and reads batch state INSIDE the lock (prevents race with pause/reset).
   * - Fetches a page into pendingBatchIds ONLY when pendingBatchIds is empty.
   * - Consumes pendingBatchIds one by one; if execution time budget hits mid-page,
   *   unprocessed IDs remain in pendingBatchIds and are NEVER skipped!
   * - In background trigger mode (opts.isBackground), advances across multiple pages up to maxStepMessages.
   */
  function runNextBatchStep(options) {
    var opts = options || {};
    var lockResult = withUserLock(opts, function () {
      var state = StateManager.getBatchState();
      if (state.status !== 'running') {
        return state;
      }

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

      // Protect formal live batch job progress if global dryRun was turned ON mid-job!
      if (!state.dryRun && cfg.dryRun === true) {
        state.status = 'paused';
        state.lastMessage = '已暂停：全局试运行已开启，为保护正式进度已暂停批处理 / Paused: global dry-run active';
        return StateManager.setBatchState(state);
      }

      // Background auto-continue must respect stop-automation flag consistently
      if (opts.isBackground) {
        var stopAtBatch = StateManager.getStopRequestedAt();
        if (!cfg.enabled || (stopAtBatch > 0 && stopAtBatch >= started)) {
          return state;
        }
      }

      var labelContext = LabelManager.buildLabelContext(cfg);
      var stepCap = opts.maxStepMessages
        ? Math.min(opts.maxStepMessages, remainingAllowed)
        : Math.min(state.batchSize || 15, remainingAllowed);
      var processedThisStep = 0;

      while (processedThisStep < stepCap && state.processed < state.maxCount) {
        // Re-check persisted batch status & global dryRun/stop flags so pause/stop is honored immediately
        var freshBatchState = StateManager.getBatchState();
        if (freshBatchState.status !== 'running') {
          return freshBatchState;
        }
        var freshCfgLoop = ConfigManager.getConfig();
        if (!state.dryRun && freshCfgLoop.dryRun === true) {
          state.status = 'paused';
          state.lastMessage = '已暂停：全局试运行已开启，为保护正式进度已暂停批处理 / Paused: global dry-run active';
          return StateManager.setBatchState(state);
        }
        if (opts.isBackground && !freshCfgLoop.enabled) {
          return state;
        }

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
          var effectiveBatchDryRun = Boolean(cfg.dryRun) || Boolean(state.dryRun);
          var batchDeadlineMs = started + timeBudgetMs;
          var batchAiMarginMs = timeBudgetMs > 6000 ? 4000 : 0;
          res = processSingleMessage(mid, {
            _lockHeld: true,
            isBatch: true,
            dryRun: effectiveBatchDryRun,
            labelContext: labelContext,
            ignoreProcessed: effectiveBatchDryRun,
            deadlineMs: batchDeadlineMs,
            minAiMarginMs: batchAiMarginMs
          });
        } catch (batchErr) {
          res = { status: 'error', error: String(batchErr && batchErr.message ? batchErr.message : batchErr) };
        }

        if (res.status === 'deferred_time_budget') {
          // Leave unprocessed ID at head of pendingBatchIds without pausing
          break;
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

    return lockResult && lockResult.status === 'locked' ? StateManager.getBatchState() : lockResult;
  }

  function pauseBatchJob(options) {
    var lockResult = withUserLock(options, function () {
      var state = StateManager.getBatchState();
      if (state.status === 'running') {
        return StateManager.setBatchState(Object.assign({}, state, {
          status: 'paused',
          lastMessage: '已暂停批量任务 / Batch paused'
        }));
      }
      return state;
    });
    return lockResult && lockResult.status === 'locked' ? StateManager.getBatchState() : lockResult;
  }

  function resumeBatchJob(options) {
    var lockResult = withUserLock(options, function () {
      var state = StateManager.getBatchState();
      if (state.status === 'paused') {
        StateManager.setBatchState(Object.assign({}, state, { status: 'running' }));
        return runNextBatchStep(Object.assign({}, options || {}, { _lockHeld: true }));
      }
      return state;
    });
    return lockResult && lockResult.status === 'locked' ? StateManager.getBatchState() : lockResult;
  }

  function retryFailedBatch(options) {
    var opts = options || {};
    var lockResult = withUserLock(opts, function () {
      var state = StateManager.getBatchState();
      if (!state.failedIds || state.failedIds.length === 0) return state;

      var started = Date.now();
      var timeBudgetMs = opts.maxDurationMs || INTERACTIVE_MAX_DURATION_MS;
      var cfg = ConfigManager.getConfig();

      // Protect formal batch failedIds/counts if global dryRun or dryRun option is active (#7)!
      if (!state.dryRun && (cfg.dryRun === true || opts.dryRun === true)) {
        state.status = 'paused';
        state.lastMessage = '已暂停：全局试运行已开启，为保护正式失败重试队列已暂停 / Paused: global dry-run active';
        return StateManager.setBatchState(state);
      }

      var labelContext = LabelManager.buildLabelContext(cfg);
      var remainingFailed = [];
      var recovered = 0;

      for (var i = 0; i < state.failedIds.length; i++) {
        if ((Date.now() - started) >= timeBudgetMs) {
          remainingFailed = remainingFailed.concat(state.failedIds.slice(i));
          break;
        }
        var mid = state.failedIds[i];
        var effectiveRetryDryRun = Boolean(cfg.dryRun) || Boolean(state.dryRun) || Boolean(opts.dryRun);
        var res = processSingleMessage(mid, {
          _lockHeld: true,
          isBatch: true,
          dryRun: effectiveRetryDryRun,
          labelContext: labelContext,
          ignoreProcessed: true
        });
        if (res.status === 'error' || res.status === 'deferred_budget' || res.status === 'deferred_time_budget') {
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

    return lockResult && lockResult.status === 'locked' ? StateManager.getBatchState() : lockResult;
  }

  function resetBatchJob(options) {
    var lockResult = withUserLock(options, function () {
      return StateManager.setBatchState(StateManager.getDefaultBatchState());
    });
    return lockResult && lockResult.status === 'locked' ? StateManager.getBatchState() : lockResult;
  }

  function checkExistingUpdatesCategory(message, targetCategory) {
    var ids = Array.isArray(message.labelIds) ? message.labelIds : [];
    if (targetCategory !== 'CATEGORY_UPDATES' || ids.indexOf(targetCategory) === -1) return null;

    // Removing Updates can undo a user's native Gmail tab move even if the label is reapplied.
    var result = GmailService.verifyThreadCategory(message.threadId || '', message.id, targetCategory);
    return result.status === 'mismatch' ? null : result;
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
      var effectiveDryRun = Boolean(cfg.dryRun) || Boolean(opts.dryRun);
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
      var stillInPrimary = 0;
      var fetchErrors = 0;
      var alreadyVerifiedCount = 0;
      var sampleVerifiedCategory = '';
      var hasMore = false;

      // In-page resumable cursor anchored by targetLabelId (safe even if user reorders labels) + pendingMessageIds!
      var savedCursor = (!opts.resetCursor && !effectiveDryRun) ? StateManager.getCategorySyncState() : null;
      var startLabelIdx = 0;
      var currentPageToken = '';
      var currentNextPageToken = '';
      var currentPendingIds = [];
      if (savedCursor && savedCursor.filterLabelId === filterLabelId && (Date.now() - (savedCursor.updatedAtMs || 0)) < 24 * 60 * 60 * 1000) {
        var resolvedIdx = -1;
        if (savedCursor.targetLabelId) {
          for (var fi = 0; fi < targetLabels.length; fi++) {
            if (targetLabels[fi].gmailLabelId === savedCursor.targetLabelId) {
              resolvedIdx = fi;
              break;
            }
          }
        } else if (savedCursor.targetLabelIndex >= 0 && savedCursor.targetLabelIndex < targetLabels.length) {
          resolvedIdx = savedCursor.targetLabelIndex;
        }
        if (resolvedIdx >= 0) {
          startLabelIdx = resolvedIdx;
          currentPageToken = savedCursor.pageToken || '';
          currentNextPageToken = savedCursor.nextPageToken || '';
          currentPendingIds = Array.isArray(savedCursor.pendingMessageIds) ? savedCursor.pendingMessageIds.slice() : [];
        }
      }
      var nextCursorState = null;

      for (var t = startLabelIdx; t < targetLabels.length; t++) {
        if ((Date.now() - started) >= timeBudgetMs || checked >= maxMessages) {
          hasMore = true;
          nextCursorState = {
            filterLabelId: filterLabelId,
            targetLabelId: targetLabels[t].gmailLabelId,
            targetLabelIndex: t,
            pageToken: (t === startLabelIdx) ? currentPageToken : '',
            nextPageToken: (t === startLabelIdx) ? currentNextPageToken : '',
            pendingMessageIds: (t === startLabelIdx) ? currentPendingIds.slice() : []
          };
          break;
        }
        var targetLbl = targetLabels[t];
        var targetCat = String(targetLbl.gmailCategory);
        var pageToken = (t === startLabelIdx) ? currentPageToken : '';
        var nextToken = (t === startLabelIdx) ? currentNextPageToken : '';
        var pendingIds = (t === startLabelIdx) ? currentPendingIds.slice() : [];
        var hasFetchedPageForLabel = (t === startLabelIdx && (pendingIds.length > 0 || Boolean(pageToken) || Boolean(nextToken)));
        var labelDone = false;

        while (!labelDone) {
          if (pendingIds.length === 0) {
            if (hasFetchedPageForLabel && !nextToken) {
              labelDone = true;
              break;
            }
            if ((Date.now() - started) >= timeBudgetMs || checked >= maxMessages) {
              hasMore = true;
              nextCursorState = {
                filterLabelId: filterLabelId,
                targetLabelId: targetLbl.gmailLabelId,
                targetLabelIndex: t,
                pageToken: nextToken || pageToken,
                nextPageToken: nextToken || '',
                pendingMessageIds: []
              };
              break;
            }

            var fetchToken = hasFetchedPageForLabel ? nextToken : pageToken;
            var remaining = maxMessages - checked;
            var listRes = GmailService.listMessages('', Math.min(remaining, 50), fetchToken, ['INBOX', targetLbl.gmailLabelId]);
            var items = (listRes && Array.isArray(listRes.messages)) ? listRes.messages : [];
            hasFetchedPageForLabel = true;
            pageToken = fetchToken;
            nextToken = (listRes && listRes.nextPageToken) ? String(listRes.nextPageToken) : '';
            pendingIds = items.map(function (it) { return it && it.id; }).filter(Boolean);
            if (pendingIds.length === 0) {
              if (!nextToken) {
                labelDone = true;
              }
              continue;
            }
          }

          var stoppedMidPage = false;
          while (pendingIds.length > 0) {
            if ((Date.now() - started) >= timeBudgetMs || checked >= maxMessages) {
              hasMore = true;
              stoppedMidPage = true;
              nextCursorState = {
                filterLabelId: filterLabelId,
                targetLabelId: targetLbl.gmailLabelId,
                targetLabelIndex: t,
                pageToken: pageToken,
                nextPageToken: nextToken,
                pendingMessageIds: pendingIds.slice()
              };
              break;
            }
            var mid = pendingIds.shift();
            if (!mid || seenMsgIds[mid]) continue;
            seenMsgIds[mid] = true;

            var liveMsg;
            try {
              liveMsg = GmailService.getMessage(mid, 'minimal');
            } catch (e) {
              fetchErrors++;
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
            var existingUpdates = checkExistingUpdatesCategory(liveMsg, targetCat);
            if (existingUpdates) {
              if (existingUpdates.verified) {
                alreadyVerifiedCount++;
                if (!sampleVerifiedCategory) sampleVerifiedCategory = targetCat;
              } else {
                checked++;
                if (existingUpdates.status === 'still_in_primary') {
                  stillInPrimary++;
                  if (!effectiveDryRun) StateManager.removeCategoryRetry(mid);
                } else {
                  fetchErrors++;
                  skipped++;
                }
              }
              continue;
            }
            // Verify live thread state before skipping on reset marker (#5):
            // Never skip blindly if a new message joined the thread or any INBOX sibling lacks exclusive targetCat!
            if (alreadyTaggedOnly && targetCat !== 'CATEGORY_UPDATES' && StateManager.isCategoryResetDone(mid, targetCat)) {
              var skipVerified = false;
              if (liveMsg.threadId) {
                var preSkipThreadMeta = GmailService.getThreadMessagesMetadata(liveMsg.threadId);
                if (!preSkipThreadMeta.ok) {
                  // Fail Closed: cannot verify thread hasn't changed!
                  if (!effectiveDryRun) {
                    StateManager.scheduleCategoryRetry(mid, liveMsg.threadId, targetCat, 'thread_meta_read_error: ' + (preSkipThreadMeta.error || 'read_error'));
                  }
                  fetchErrors++;
                  skipped++;
                  continue;
                }
                var threadCountMatches = StateManager.isCategoryResetDone(mid, targetCat, preSkipThreadMeta.messages.length);
                var allInboxExclusive = true;
                for (var pm = 0; pm < preSkipThreadMeta.messages.length; pm++) {
                  var pmIds = Array.isArray(preSkipThreadMeta.messages[pm] && preSkipThreadMeta.messages[pm].labelIds)
                    ? preSkipThreadMeta.messages[pm].labelIds
                    : [];
                  if (pmIds.indexOf('INBOX') === -1) continue;
                  var pmCats = pmIds.filter(function (c) { return allCategories.indexOf(c) !== -1; });
                  if (pmCats.length !== 1 || pmCats[0] !== targetCat) {
                    allInboxExclusive = false;
                    break;
                  }
                }
                skipVerified = threadCountMatches && allInboxExclusive;
              } else {
                var singleCats = liveIds.filter(function (c) { return allCategories.indexOf(c) !== -1; });
                skipVerified = singleCats.length === 1 && singleCats[0] === targetCat;
              }
              if (skipVerified) {
                alreadyVerifiedCount++;
                if (!sampleVerifiedCategory) sampleVerifiedCategory = targetCat;
                continue;
              }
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

            // Thread-level sibling safety check BEFORE mutating thread categories (FAIL CLOSED!)
            if (liveMsg.threadId) {
              var syncThreadMeta = GmailService.getThreadMessagesMetadata(liveMsg.threadId);
              if (!syncThreadMeta.ok) {
                // Fail Closed: cannot verify sibling safety -> DO NOT mutate thread; enqueue 0-token retry
                if (!effectiveDryRun) {
                  StateManager.scheduleCategoryRetry(mid, liveMsg.threadId, targetCat, 'thread_meta_read_error: ' + (syncThreadMeta.error || 'read_error'));
                }
                fetchErrors++;
                skipped++;
                continue;
              }
              if (syncThreadMeta.messages.length > 1) {
                var syncSiblingCheck = RuleEngine.checkThreadSiblingCategorySafety(
                  syncThreadMeta.messages,
                  mid,
                  targetCat,
                  cfg,
                  labelContext
                );
                if (!syncSiblingCheck.safe) {
                  skipped++;
                  skippedConflict++;
                  continue;
                }
              }
            }

            var removeCats = [];
            var prevCats = [];
            for (var c = 0; c < allCategories.length; c++) {
              var cid = allCategories[c];
              if (liveIds.indexOf(cid) !== -1) prevCats.push(cid);
              if (cid === targetCat) continue;
              if (cid === 'CATEGORY_PERSONAL' || liveIds.indexOf(cid) !== -1) {
                removeCats.push(cid);
              }
            }

            if (!effectiveDryRun) {
              try {
                if (alreadyTaggedOnly && targetCat !== 'CATEGORY_UPDATES') {
                  // Explicit 2-step repair ONLY for stuck emails already carrying targetCat without CATEGORY_PERSONAL
                  GmailService.reassignCategoryTwoStep(mid, liveMsg.threadId || '', targetCat, prevCats);
                } else {
                  GmailService.modifyMessage(mid, [targetCat], removeCats);
                  if (liveMsg.threadId) {
                    GmailService.modifyThreadCategory(liveMsg.threadId, targetCat, removeCats);
                  }
                }
              } catch (syncModErr) {
                StateManager.scheduleCategoryRetry(mid, liveMsg.threadId || '', targetCat, String(syncModErr && syncModErr.message ? syncModErr.message : syncModErr));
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

              // Re-read FINAL thread state AFTER all modify calls; ONLY mark versioned reset done when verified!
              var syncVerify = GmailService.verifyThreadCategory(liveMsg.threadId || '', mid, targetCat);
              if (syncVerify.status === 'still_in_primary') {
                stillInPrimary++;
                StateManager.removeCategoryRetry(mid);
                continue;
              }
              if (syncVerify.status === 'read_error') {
                StateManager.scheduleCategoryRetry(mid, liveMsg.threadId || '', targetCat, syncVerify.error || 'read_error');
                AppLogger.warn('gmail_category_verify_read_failed', {
                  messageId: mid,
                  outcome: 'gmail_category_verify_read_failed',
                  targetGmailCategory: targetCat,
                  categoryVerifyStatus: 'read_error',
                  error: syncVerify.error
                });
                fetchErrors++;
                skipped++;
                continue;
              }
              if (!syncVerify.verified) {
                StateManager.scheduleCategoryRetry(mid, liveMsg.threadId || '', targetCat, 'mismatch:' + (syncVerify.actualCategories || []).join(','));
                unchangedByGmail++;
                continue;
              }
              StateManager.markCategoryResetDone(mid, {
                threadId: liveMsg.threadId || '',
                targetCategory: targetCat,
                threadMessageCount: syncVerify.threadMessageCount || 0
              });
              StateManager.removeCategoryRetry(mid);
            }
            moved++;
          }

          if (stoppedMidPage) {
            break;
          }
          if (!nextToken) {
            labelDone = true;
            currentPageToken = '';
            currentNextPageToken = '';
            currentPendingIds = [];
          }
        }
        if (hasMore) break;
      }

      if (!effectiveDryRun) {
        if (hasMore && nextCursorState) {
          StateManager.setCategorySyncState(nextCursorState);
        } else {
          StateManager.resetCategorySyncState();
        }
      }

      // Only claim alreadyInTargetTab when the FULL scan completed with zero remaining pages,
      // zero skipped/conflicts/unchanged/fetchErrors, and we genuinely observed verified emails!
      var alreadyInTargetTab = (
        !hasMore &&
        moved === 0 &&
        skipped === 0 &&
        skippedConflict === 0 &&
        unchangedByGmail === 0 &&
        stillInPrimary === 0 &&
        fetchErrors === 0 &&
        alreadyVerifiedCount > 0
      );
      var sampleTargetCategory = alreadyInTargetTab ? sampleVerifiedCategory : '';

      AppLogger.info('sync_gmail_categories', {
        outcome: effectiveDryRun ? 'dry_run:sync_gmail_categories' : 'sync_gmail_categories',
        reason: 'moved=' + moved + ', skipped=' + skipped + ', conflict=' + skippedConflict +
          (fetchErrors > 0 ? ', fetch_errors=' + fetchErrors : '') +
          (unchangedByGmail > 0 ? ', gmail_unchanged=' + unchangedByGmail : '') +
          (stillInPrimary > 0 ? ', still_in_primary=' + stillInPrimary : '') +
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
        fetchErrors: fetchErrors,
        unchangedByGmail: unchangedByGmail,
        stillInPrimary: stillInPrimary,
        alreadyInTargetTab: alreadyInTargetTab,
        sampleTargetCategory: sampleTargetCategory,
        hasMore: hasMore,
        targetLabels: targetLabels.length,
        durationMs: Date.now() - started
      };
    });
  }

  /**
   * 0-Token retry processor for Gmail native category migrations that failed verification.
   * Re-checks stop-automation state, live Inbox state, user rules, and fail-closed thread safety.
   */
  function processDueCategoryRetries(options) {
    var opts = options || {};
    return withUserLock(opts, function () {
      var started = opts.startedMs || Date.now();
      var nowMs = opts.nowMs || Date.now();
      var cfg = ConfigManager.getConfig();
      if (cfg.dryRun || opts.dryRun) {
        return { status: 'dry_run_skipped', processed: 0, succeeded: 0, failed: 0, cancelled: 0 };
      }
      var stopAt = StateManager.getStopRequestedAt();
      if (!cfg.enabled || (stopAt > 0 && stopAt >= started)) {
        return { status: 'stopped', processed: 0, succeeded: 0, failed: 0, cancelled: 0 };
      }
      var timeBudgetMs = opts.maxDurationMs || 15000;
      var due = StateManager.getDueCategoryRetries(nowMs);
      if (due.length === 0) {
        return { status: 'ok', processed: 0, succeeded: 0, failed: 0, cancelled: 0 };
      }
      var labelContext = opts.labelContext || LabelManager.buildLabelContext(cfg);
      var processed = 0;
      var succeeded = 0;
      var failed = 0;
      var cancelled = 0;
      for (var i = 0; i < due.length; i++) {
        if ((Date.now() - started) >= timeBudgetMs) break;
        // Re-check automation stop state between items
        if (!ConfigManager.getConfig().enabled) break;
        var item = due[i];
        processed++;
        var res = resyncSingleMessageCategory(item.messageId, {
          _lockHeld: true,
          targetCategory: item.targetCategory,
          labelContext: labelContext,
          nowMs: nowMs,
          fromRetryQueue: true
        });
        if (res && res.verified) {
          succeeded++;
        } else if (res && res.cancelled) {
          cancelled++;
        } else {
          failed++;
        }
      }
      return { status: 'ok', processed: processed, succeeded: succeeded, failed: failed, cancelled: cancelled };
    });
  }

  /**
   * 0-Token single-message Gmail category repair / diagnostic resync.
   * Never calls AI; ALWAYS re-validates live user rules (active tabs, label bindings, protected labels,
   * excluded labels/senders, AI/Skip) and fail-closed thread sibling safety before mutating.
   */
  function resyncSingleMessageCategory(messageId, options) {
    var opts = options || {};
    return withUserLock(opts, function () {
      var nowMs = opts.nowMs || Date.now();
      var cfg = ConfigManager.getConfig();
      var effectiveDryRun = Boolean(cfg.dryRun) || Boolean(opts.dryRun);
      var labelContext = opts.labelContext || LabelManager.buildLabelContext(cfg);

      var liveMsg;
      try {
        liveMsg = GmailService.getMessage(messageId, 'metadata');
      } catch (err) {
        var msg = String(err && err.message ? err.message : err);
        if (msg.indexOf('404') !== -1 || /not\s*found/i.test(msg)) {
          if (!effectiveDryRun) {
            StateManager.removeCategoryRetry(messageId);
          }
          return { ok: true, verified: false, cancelled: true, status: 'cancelled_not_found', dryRun: effectiveDryRun };
        }
        // Apply unified exponential backoff on transient fetch failure so retry queue never hot-loops!
        if (!effectiveDryRun && opts.fromRetryQueue && opts.targetCategory) {
          StateManager.scheduleCategoryRetry(messageId, '', String(opts.targetCategory), 'fetch_error: ' + msg, nowMs);
        }
        return { ok: false, verified: false, cancelled: false, status: 'fetch_error', error: msg, dryRun: effectiveDryRun };
      }

      var liveIds = Array.isArray(liveMsg && liveMsg.labelIds) ? liveMsg.labelIds : [];
      if (liveIds.indexOf('INBOX') === -1 || liveIds.indexOf('TRASH') !== -1 || liveIds.indexOf('SPAM') !== -1 || liveIds.indexOf('DRAFT') !== -1) {
        if (!effectiveDryRun) StateManager.removeCategoryRetry(messageId);
        return { ok: true, verified: false, cancelled: true, status: 'skipped_not_in_inbox', dryRun: effectiveDryRun };
      }

      if (labelContext.skipLabelId && liveIds.indexOf(labelContext.skipLabelId) !== -1) {
        if (!effectiveDryRun) StateManager.removeCategoryRetry(messageId);
        return { ok: true, verified: false, cancelled: true, status: 'skipped_ai_skip_label', dryRun: effectiveDryRun };
      }
      var excludedLabelIds = cfg.excludedLabelIds || [];
      for (var ex = 0; ex < excludedLabelIds.length; ex++) {
        if (liveIds.indexOf(excludedLabelIds[ex]) !== -1) {
          if (!effectiveDryRun) StateManager.removeCategoryRetry(messageId);
          return { ok: true, verified: false, cancelled: true, status: 'skipped_excluded_label', dryRun: effectiveDryRun };
        }
      }

      // Re-check excludedSenders against live From header
      var headers = (liveMsg && liveMsg.payload && Array.isArray(liveMsg.payload.headers)) ? liveMsg.payload.headers : [];
      var fromHeader = MailPreprocessor.getHeader(headers, 'From');
      if (fromHeader && Array.isArray(cfg.excludedSenders) && cfg.excludedSenders.length > 0) {
        var fromLower = String(fromHeader).toLowerCase();
        for (var es = 0; es < cfg.excludedSenders.length; es++) {
          var pat = String(cfg.excludedSenders[es] || '').trim().toLowerCase();
          if (pat && fromLower.indexOf(pat) !== -1) {
            if (!effectiveDryRun) StateManager.removeCategoryRetry(messageId);
            return { ok: true, verified: false, cancelled: true, status: 'cancelled_excluded_sender', dryRun: effectiveDryRun };
          }
        }
      }

      // Build live config lookup by gmailLabelId and re-validate current user labels on this message!
      var cfgByLabelId = {};
      var allCfgLabels = Array.isArray(cfg.labels) ? cfg.labels : [];
      for (var ci = 0; ci < allCfgLabels.length; ci++) {
        if (allCfgLabels[ci] && allCfgLabels[ci].gmailLabelId) {
          cfgByLabelId[allCfgLabels[ci].gmailLabelId] = allCfgLabels[ci];
        }
      }
      var activeTabs = Array.isArray(cfg.enabledGmailCategoryTabs)
        ? cfg.enabledGmailCategoryTabs
        : ConfigManager.DEFAULT_ENABLED_GMAIL_TABS;

      var userIds = LabelManager.getUserContentLabelIds(liveIds, labelContext, cfg);
      var boundSet = {};
      var hasUnboundOrUnknown = false;
      for (var u = 0; u < userIds.length; u++) {
        var lcfg = cfgByLabelId[userIds[u]];
        if (lcfg && lcfg.protectedCategory) {
          // User added a protected label (e.g. Finance / Security) -> CANCEL category migration!
          if (!effectiveDryRun) StateManager.removeCategoryRetry(messageId);
          return { ok: true, verified: false, cancelled: true, status: 'cancelled_protected_label', dryRun: effectiveDryRun };
        }
        if (lcfg && lcfg.gmailCategory && activeTabs.indexOf(lcfg.gmailCategory) !== -1) {
          boundSet[lcfg.gmailCategory] = true;
        } else {
          hasUnboundOrUnknown = true;
        }
      }
      var boundKeys = Object.keys(boundSet);

      var targetCat = opts.targetCategory ? String(opts.targetCategory) : '';
      if (!targetCat) {
        var latestLog = AppLogger.getLatestLogForMessage(messageId);
        if (latestLog && latestLog.targetGmailCategory) {
          targetCat = latestLog.targetGmailCategory;
        }
      }
      if (!targetCat && boundKeys.length === 1 && !hasUnboundOrUnknown) {
        targetCat = boundKeys[0];
      }

      if (!targetCat) {
        if (!effectiveDryRun) StateManager.removeCategoryRetry(messageId);
        return { ok: false, verified: false, cancelled: true, status: 'no_target_category', dryRun: effectiveDryRun };
      }

      // Re-validate that targetCat is STILL enabled in activeTabs!
      if (activeTabs.indexOf(targetCat) === -1) {
        if (!effectiveDryRun) StateManager.removeCategoryRetry(messageId);
        return { ok: true, verified: false, cancelled: true, status: 'cancelled_tab_disabled', targetGmailCategory: targetCat, dryRun: effectiveDryRun };
      }

      // If this message carries user content labels, ALL of them must still agree on targetCat
      // (catches user unbinding a label's Gmail category or adding an unbound/conflicting label after queueing!)
      if (userIds.length > 0) {
        if (hasUnboundOrUnknown || boundKeys.length !== 1 || boundKeys[0] !== targetCat) {
          if (!effectiveDryRun) StateManager.removeCategoryRetry(messageId);
          return { ok: true, verified: false, cancelled: true, status: 'cancelled_rule_changed', targetGmailCategory: targetCat, dryRun: effectiveDryRun };
        }
      }

      // Thread sibling safety check (FAIL CLOSED!)
      if (liveMsg.threadId) {
        var tMeta = GmailService.getThreadMessagesMetadata(liveMsg.threadId);
        if (!tMeta.ok) {
          var metaRetryRes = null;
          if (!effectiveDryRun) {
            metaRetryRes = StateManager.scheduleCategoryRetry(messageId, liveMsg.threadId, targetCat, 'thread_meta_read_error: ' + (tMeta.error || 'read_error'), nowMs);
          }
          return {
            ok: false,
            verified: false,
            cancelled: false,
            status: 'read_error',
            targetGmailCategory: targetCat,
            retryPersisted: Boolean(metaRetryRes && (metaRetryRes.scheduled || metaRetryRes.movedToFailed)),
            error: tMeta.error || 'thread_metadata_read_failed',
            dryRun: effectiveDryRun
          };
        }
        if (tMeta.messages.length > 1) {
          var sib = RuleEngine.checkThreadSiblingCategorySafety(tMeta.messages, messageId, targetCat, cfg, labelContext);
          if (!sib.safe) {
            if (!effectiveDryRun) StateManager.removeCategoryRetry(messageId);
            return { ok: true, verified: false, cancelled: true, status: sib.conflictReason, targetGmailCategory: targetCat, dryRun: effectiveDryRun };
          }
        }
      }

      var allCategories = ['CATEGORY_PERSONAL', 'CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS'];
      var prevCats = liveIds.filter(function (id) { return allCategories.indexOf(id) !== -1; });
      var removeCats = allCategories.filter(function (c) { return c !== targetCat; });
      var alreadyTaggedOnly = liveIds.indexOf(targetCat) !== -1 && liveIds.indexOf('CATEGORY_PERSONAL') === -1;

      if (effectiveDryRun) {
        return {
          ok: true,
          verified: false,
          cancelled: false,
          status: 'dry_run',
          targetGmailCategory: targetCat,
          actualGmailCategories: prevCats,
          dryRun: true
        };
      }

      var existingUpdates = checkExistingUpdatesCategory(liveMsg, targetCat);
      if (!existingUpdates) {
        try {
          if (alreadyTaggedOnly && targetCat !== 'CATEGORY_UPDATES' && !opts.fromRetryQueue && opts.allowTwoStepRepair !== false) {
            GmailService.reassignCategoryTwoStep(messageId, liveMsg.threadId || '', targetCat, prevCats);
          } else {
            GmailService.modifyMessage(messageId, [targetCat], removeCats);
            if (liveMsg.threadId) {
              GmailService.modifyThreadCategory(liveMsg.threadId, targetCat, removeCats);
            }
          }
        } catch (modErr) {
          var modErrMsg = String(modErr && modErr.message ? modErr.message : modErr);
          StateManager.scheduleCategoryRetry(messageId, liveMsg.threadId || '', targetCat, modErrMsg, nowMs);
          AppLogger.warn('category_resync_failed', {
            messageId: messageId,
            outcome: 'category_resync_write_error',
            targetGmailCategory: targetCat,
            categoryVerifyStatus: 'write_error',
            error: modErrMsg
          });
          return { ok: false, verified: false, cancelled: false, status: 'write_error', targetGmailCategory: targetCat, error: modErrMsg, dryRun: false };
        }
      }

      var verifyRes = existingUpdates || GmailService.verifyThreadCategory(liveMsg.threadId || '', messageId, targetCat);
      if (verifyRes.verified) {
        StateManager.markCategoryResetDone(messageId, {
          threadId: liveMsg.threadId || '',
          targetCategory: targetCat,
          threadMessageCount: verifyRes.threadMessageCount || 0
        });
        StateManager.removeCategoryRetry(messageId);
        AppLogger.info('category_resync_verified', {
          messageId: messageId,
          outcome: 'category_resync_verified',
          targetGmailCategory: targetCat,
          appliedGmailCategory: targetCat,
          actualGmailCategories: verifyRes.actualCategories || [],
          categoryVerifyStatus: 'verified',
          tokens: 0,
          usageSource: 'local'
        });
        return {
          ok: true,
          verified: true,
          cancelled: false,
          status: 'verified',
          targetGmailCategory: targetCat,
          appliedGmailCategory: targetCat,
          actualGmailCategories: verifyRes.actualCategories || [],
          modified: !existingUpdates,
          dryRun: false
        };
      }

      var stillInPrimary = verifyRes.status === 'still_in_primary';
      if (stillInPrimary) {
        StateManager.removeCategoryRetry(messageId);
      } else {
        StateManager.scheduleCategoryRetry(messageId, liveMsg.threadId || '', targetCat, verifyRes.error || verifyRes.status, nowMs);
      }
      AppLogger.warn('category_resync_unverified', {
        messageId: messageId,
        outcome: 'category_resync_' + verifyRes.status,
        targetGmailCategory: targetCat,
        actualGmailCategories: verifyRes.actualCategories || [],
        categoryVerifyStatus: verifyRes.status,
        error: verifyRes.error || ''
      });
      return {
        ok: false,
        verified: false,
        cancelled: stillInPrimary,
        status: verifyRes.status,
        targetGmailCategory: targetCat,
        appliedGmailCategory: '',
        actualGmailCategories: verifyRes.actualCategories || [],
        error: verifyRes.error || '',
        dryRun: false
      };
    });
  }

  /**
   * Resumes an incomplete History-expired compensation scan from its persisted pageToken (#8).
   * Respects critical storage health, global dry-run, and pendingQueue backpressure.
   */
  function resumeHistoryCompensation(options) {
    var opts = options || {};
    return withUserLock(opts, function () {
      var nowMs = opts.nowMs || Date.now();
      var cfg = ConfigManager.getConfig();
      if (cfg.dryRun || opts.dryRun) {
        return { status: 'dry_run_skipped', added: 0, hasMore: Boolean(StateManager.getHistoryCompensationState()) };
      }
      if (StateManager.checkCriticalStorageHealth) {
        var health = StateManager.checkCriticalStorageHealth();
        if (!health.healthy) {
          return { status: 'storage_corrupted', added: 0, hasMore: true, corruptedKeys: health.corruptedKeys };
        }
      }
      var compState = StateManager.getHistoryCompensationState();
      if (!compState || !compState.nextPageToken) {
        return { status: 'idle', added: 0, hasMore: false };
      }
      var compCap = opts.maxMessages || cfg.maxCompensationMessages || 30;
      var query = compState.query || 'in:inbox newer_than:2d';
      var pageToken = compState.nextPageToken;
      var discovered = [];
      var nextToken = '';

      while (discovered.length < compCap) {
        var page = GmailService.listMessages(query, Math.min(compCap - discovered.length, 50), pageToken);
        var msgs = (page && Array.isArray(page.messages)) ? page.messages : [];
        for (var i = 0; i < msgs.length; i++) {
          if (msgs[i].id) discovered.push(msgs[i].id);
        }
        if (page && page.nextPageToken) {
          if (discovered.length >= compCap) {
            nextToken = String(page.nextPageToken);
            break;
          }
          pageToken = page.nextPageToken;
        } else {
          nextToken = '';
          break;
        }
      }

      var persistRes = StateManager.enqueuePendingMessages(discovered, nowMs, {
        maxItems: opts.maxPendingItems
      });
      if (!persistRes.allPersisted || persistRes.writeFailed) {
        AppLogger.warn('history_compensation_backpressure', {
          outcome: 'compensation_resume_held',
          skipReason: 'overflow=' + persistRes.overflowCount + (persistRes.writeFailed ? ',write_failed=true' : '')
        });
        return {
          status: persistRes.writeFailed ? 'write_failed' : 'backpressure',
          added: persistRes.addedCount,
          hasMore: true
        };
      }

      if (nextToken) {
        StateManager.setHistoryCompensationState(Object.assign({}, compState, {
          nextPageToken: nextToken,
          scannedCount: (compState.scannedCount || 0) + discovered.length
        }));
      } else {
        StateManager.clearHistoryCompensationState();
      }
      AppLogger.info('history_compensation_resumed', {
        outcome: nextToken ? 'partial_resumed' : 'compensation_completed',
        skipReason: 'added=' + persistRes.addedCount + ',hasMore=' + Boolean(nextToken)
      });
      return {
        status: 'ok',
        added: persistRes.addedCount,
        discovered: discovered.length,
        hasMore: Boolean(nextToken)
      };
    });
  }

  /**
   * Inspects & requeues both standard failed tasks and category failed tasks under user lock (#9).
   */
  function getFailedTasksSummary() {
    return StateManager.getFailedTasksSummary();
  }

  function requeueFailedTasks(options) {
    var opts = options || {};
    return withUserLock(opts, function () {
      var cfg = ConfigManager.getConfig();
      if (cfg.dryRun || opts.dryRun) {
        return { status: 'dry_run_skipped', requeued: 0, remaining: StateManager.getFailedQueue().length };
      }
      var res = StateManager.requeueFailedTasks(opts.nowMs || Date.now(), opts);
      return Object.assign({ status: res.writeFailed ? 'write_failed' : 'ok' }, res);
    });
  }

  function requeueCategoryFailedTasks(options) {
    var opts = options || {};
    return withUserLock(opts, function () {
      var cfg = ConfigManager.getConfig();
      if (cfg.dryRun || opts.dryRun) {
        return { status: 'dry_run_skipped', requeued: 0, remaining: StateManager.getCategoryFailedQueue().length };
      }
      var res = StateManager.requeueCategoryFailedTasks(opts.nowMs || Date.now(), opts);
      return Object.assign({ status: res.writeFailed ? 'write_failed' : 'ok' }, res);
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
    syncLabeledEmailsToGmailCategories: syncLabeledEmailsToGmailCategories,
    processDueCategoryRetries: processDueCategoryRetries,
    resyncSingleMessageCategory: resyncSingleMessageCategory,
    resumeHistoryCompensation: resumeHistoryCompensation,
    getFailedTasksSummary: getFailedTasksSummary,
    requeueFailedTasks: requeueFailedTasks,
    requeueCategoryFailedTasks: requeueCategoryFailedTasks
  };
})();
