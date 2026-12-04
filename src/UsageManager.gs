/**
 * AI LabelKit - UsageManager.gs
 * Tracks daily email counts, API calls, exact vs estimated/unknown token usage,
 * and cumulative daily trigger runtime to protect Google Apps Script quotas.
 */

var UsageManager = (function () {
  var USAGE_KEY = 'ALK_USAGE_DAILY_V1';
  var MAX_DAYS_RETAINED = 30;

  function getTodayKey(dateObj) {
    var d = dateObj || new Date();
    var tz = (typeof Session !== 'undefined' && Session.getScriptTimeZone)
      ? Session.getScriptTimeZone()
      : 'UTC';
    if (typeof Utilities !== 'undefined' && Utilities.formatDate) {
      return Utilities.formatDate(d, tz, 'yyyy-MM-dd');
    }
    return d.toISOString().slice(0, 10);
  }

  function createEmptyDay(dateKey) {
    return {
      date: dateKey,
      newEmails: 0,
      skippedNative: 0,
      skippedOther: 0,
      aiClassified: 0,
      localSensitiveClassified: 0,
      apiCalls: 0,
      httpRequests: 0,
      httpSuccess: 0,
      httpErrors: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      estimatedTokens: 0,
      unknownUsageCalls: 0,
      errors: 0,
      runtimeMs: 0
    };
  }

  function loadAllDays() {
    var data = StateManager.readChunkedJson(USAGE_KEY, {});
    return (data && typeof data === 'object' && !Array.isArray(data)) ? data : {};
  }

  function saveAllDays(data) {
    var keys = Object.keys(data).sort();
    if (keys.length > MAX_DAYS_RETAINED) {
      var toDrop = keys.slice(0, keys.length - MAX_DAYS_RETAINED);
      for (var i = 0; i < toDrop.length; i++) {
        delete data[toDrop[i]];
      }
    }
    StateManager.writeChunkedJson(USAGE_KEY, data);
  }

  function getDayRecord(dateKey) {
    var key = dateKey || getTodayKey();
    var all = loadAllDays();
    return Object.assign(createEmptyDay(key), all[key] || {});
  }

  function recordEvent(delta, dateObj) {
    var key = getTodayKey(dateObj);
    var all = loadAllDays();
    var rec = Object.assign(createEmptyDay(key), all[key] || {});

    var numericFields = [
      'newEmails', 'skippedNative', 'skippedOther', 'aiClassified',
      'localSensitiveClassified', 'apiCalls', 'httpRequests', 'httpSuccess', 'httpErrors',
      'promptTokens', 'completionTokens', 'totalTokens', 'estimatedTokens',
      'unknownUsageCalls', 'errors', 'runtimeMs'
    ];

    for (var i = 0; i < numericFields.length; i++) {
      var f = numericFields[i];
      if (delta && typeof delta[f] === 'number' && !isNaN(delta[f])) {
        rec[f] += delta[f];
      }
    }

    all[key] = rec;
    saveAllDays(all);
    return rec;
  }

  function recordHttpRequest(ok) {
    return recordEvent({
      httpRequests: 1,
      httpSuccess: ok ? 1 : 0,
      httpErrors: ok ? 0 : 1
    });
  }

  function recordApiUsage(usageInfo, fallbackChars) {
    var conservativeEst = Math.max(250, Math.ceil((fallbackChars || 0) / 3));
    if (!usageInfo) {
      return recordEvent({ apiCalls: 1, unknownUsageCalls: 1, estimatedTokens: conservativeEst });
    }
    if (usageInfo.source === 'exact') {
      return recordEvent({
        apiCalls: 1,
        promptTokens: usageInfo.promptTokens || 0,
        completionTokens: usageInfo.completionTokens || 0,
        totalTokens: usageInfo.totalTokens || ((usageInfo.promptTokens || 0) + (usageInfo.completionTokens || 0))
      });
    }
    if (usageInfo.source === 'estimated') {
      return recordEvent({
        apiCalls: 1,
        estimatedTokens: usageInfo.estimatedTokens || conservativeEst
      });
    }
    // Provider omitted usage: track unknownUsageCalls AND add conservative estimatedTokens so dailyTokenBudget still enforces!
    var estTok = (typeof usageInfo.estimatedFallbackTokens === 'number' && usageInfo.estimatedFallbackTokens > 0)
      ? usageInfo.estimatedFallbackTokens
      : conservativeEst;
    return recordEvent({ apiCalls: 1, unknownUsageCalls: 1, estimatedTokens: estTok });
  }

  function getTodayStats() {
    var today = getDayRecord();
    var cfg = ConfigManager.getConfig();
    var runtimeSeconds = Math.round(today.runtimeMs / 1000);
    var runtimeLimit = cfg.dailyRuntimeLimitSeconds || 4500;
    return Object.assign({}, today, {
      runtimeSeconds: runtimeSeconds,
      runtimeLimitSeconds: runtimeLimit,
      runtimeRatio: runtimeLimit > 0 ? Math.min(1, runtimeSeconds / runtimeLimit) : 0,
      hasExactTokens: today.totalTokens > 0,
      hasEstimatedTokens: today.estimatedTokens > 0,
      hasUnknownUsage: today.unknownUsageCalls > 0
    });
  }

  function getCumulativeStats() {
    var all = loadAllDays();
    var totals = createEmptyDay('cumulative');
    var keys = Object.keys(all);
    for (var i = 0; i < keys.length; i++) {
      var d = all[keys[i]];
      if (!d) continue;
      totals.newEmails += d.newEmails || 0;
      totals.skippedNative += d.skippedNative || 0;
      totals.skippedOther += d.skippedOther || 0;
      totals.aiClassified += d.aiClassified || 0;
      totals.localSensitiveClassified += d.localSensitiveClassified || 0;
      totals.apiCalls += d.apiCalls || 0;
      totals.httpRequests += d.httpRequests || 0;
      totals.httpSuccess += d.httpSuccess || 0;
      totals.httpErrors += d.httpErrors || 0;
      totals.promptTokens += d.promptTokens || 0;
      totals.completionTokens += d.completionTokens || 0;
      totals.totalTokens += d.totalTokens || 0;
      totals.estimatedTokens += d.estimatedTokens || 0;
      totals.unknownUsageCalls += d.unknownUsageCalls || 0;
      totals.errors += d.errors || 0;
      totals.runtimeMs += d.runtimeMs || 0;
    }
    totals.daysTracked = keys.length;
    return totals;
  }

  function isNearDailyRuntimeLimit() {
    var cfg = ConfigManager.getConfig();
    var limitSec = cfg.dailyRuntimeLimitSeconds || 4500;
    var today = getDayRecord();
    var usedSec = today.runtimeMs / 1000;
    return {
      exceeded: usedSec >= limitSec,
      nearLimit: usedSec >= limitSec * 0.85,
      usedSeconds: Math.round(usedSec),
      limitSeconds: limitSec
    };
  }

  function estimateTokensForText(textOrChars, modelName) {
    var chars = typeof textOrChars === 'string' ? textOrChars.length : (Number(textOrChars) || 0);
    var isReasoningModel = /(reasoner|r1|o1|o3|o4|thinking|2\.5)/i.test(String(modelName || ''));
    // Conservative CJK-aware estimate (~0.8 tokens/char + output overhead; higher floor for reasoning models)
    var base = Math.ceil(chars * 0.8) + (isReasoningModel ? 600 : 250);
    return Math.max(isReasoningModel ? 650 : 300, base);
  }

  function isDailyTokenBudgetExceeded(estimatedNextTokens) {
    var cfg = ConfigManager.getConfig();
    var today = getDayRecord();
    var budget = cfg.dailyTokenBudget || 0;
    if (budget > 0) {
      var used = (today.totalTokens || 0) + (today.estimatedTokens || 0);
      if (used >= budget) return true;
      var nextEst = Number(estimatedNextTokens) || 0;
      if (used > 0 && nextEst > 0 && (used + nextEst) > budget) return true;
    }
    var callLimit = cfg.dailyApiCallLimit || 0;
    if (callLimit > 0) {
      var callsUsed = Math.max(today.httpRequests || 0, today.apiCalls || 0);
      if (callsUsed >= callLimit) return true;
    }
    return false;
  }

  return {
    getTodayKey: getTodayKey,
    getTodayStats: getTodayStats,
    getCumulativeStats: getCumulativeStats,
    recordEvent: recordEvent,
    recordHttpRequest: recordHttpRequest,
    recordApiUsage: recordApiUsage,
    estimateTokensForText: estimateTokensForText,
    isNearDailyRuntimeLimit: isNearDailyRuntimeLimit,
    isDailyTokenBudgetExceeded: isDailyTokenBudgetExceeded
  };
})();
