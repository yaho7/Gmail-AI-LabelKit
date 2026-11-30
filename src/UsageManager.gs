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
      'localSensitiveClassified', 'apiCalls', 'promptTokens', 'completionTokens',
      'totalTokens', 'estimatedTokens', 'unknownUsageCalls', 'errors', 'runtimeMs'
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

  function recordApiUsage(usageInfo) {
    if (!usageInfo) {
      return recordEvent({ apiCalls: 1, unknownUsageCalls: 1 });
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
        estimatedTokens: usageInfo.estimatedTokens || 0
      });
    }
    return recordEvent({ apiCalls: 1, unknownUsageCalls: 1 });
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

  function isDailyTokenBudgetExceeded() {
    var cfg = ConfigManager.getConfig();
    var budget = cfg.dailyTokenBudget || 0;
    if (budget <= 0) return false;
    var today = getDayRecord();
    var used = (today.totalTokens || 0) + (today.estimatedTokens || 0);
    return used >= budget;
  }

  return {
    getTodayKey: getTodayKey,
    getTodayStats: getTodayStats,
    getCumulativeStats: getCumulativeStats,
    recordEvent: recordEvent,
    recordApiUsage: recordApiUsage,
    isNearDailyRuntimeLimit: isNearDailyRuntimeLimit,
    isDailyTokenBudgetExceeded: isDailyTokenBudgetExceeded
  };
})();
