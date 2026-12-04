/**
 * AI LabelKit - Logger.gs
 * Structured, privacy-preserving ring-buffer logger.
 * Never stores email bodies, full prompts, or API keys.
 */

var AppLogger = (function () {
  var LOGS_KEY = 'ALK_LOGS_V1';

  function sanitizeText(str, maxLen) {
    if (!str) return '';
    var s = String(str);
    s = s.replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer [REDACTED]');
    s = s.replace(/\bsk-(?:or-v1-)?[A-Za-z0-9_\-]{8,}\b/g, 'sk-[REDACTED]');
    s = s.replace(/\bgsk_[A-Za-z0-9_\-]{8,}\b/g, 'gsk_[REDACTED]');
    s = s.replace(/\bAIza[A-Za-z0-9_\-]{12,}\b/g, 'AIza[REDACTED]');
    s = s.replace(/\bghp_[A-Za-z0-9]{12,}\b/g, 'ghp_[REDACTED]');
    s = s.replace(/(x-api-key|api[_-]?key|access[_-]?token|authorization|token)(\s*[:=]\s*)[^\s&"',;)}\]]+/gi, '$1$2[REDACTED]');
    return s.slice(0, maxLen || 240);
  }

  function readLogsRaw() {
    var list = StateManager.readChunkedJson(LOGS_KEY, []);
    return Array.isArray(list) ? list : [];
  }

  function writeLogsRaw(list) {
    StateManager.writeChunkedJson(LOGS_KEY, list);
  }

  function pruneLogs(list, cfg) {
    var retentionDays = (cfg && cfg.logRetentionDays) || 14;
    var maxEntries = (cfg && cfg.logMaxEntries) || 150;
    var cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;

    var kept = list.filter(function (item) {
      var ts = item && item.ts ? Date.parse(item.ts) : 0;
      return !isNaN(ts) && ts >= cutoffMs;
    });

    if (kept.length > maxEntries) {
      kept = kept.slice(kept.length - maxEntries);
    }
    return kept;
  }

  function log(entry) {
    var cfg = ConfigManager.getConfig();
    var list = readLogsRaw();
    var record = {
      ts: new Date().toISOString(),
      level: entry.level || 'INFO',
      event: sanitizeText(entry.event || 'process', 60),
      messageId: entry.messageId ? String(entry.messageId) : '',
      outcome: sanitizeText(entry.outcome || '', 60),
      targetGmailCategory: entry.targetGmailCategory ? String(entry.targetGmailCategory) : '',
      appliedGmailCategory: entry.appliedGmailCategory ? String(entry.appliedGmailCategory) : '',
      categoryVerifyStatus: entry.categoryVerifyStatus ? sanitizeText(entry.categoryVerifyStatus, 32) : '',
      gmailCategoryNote: entry.gmailCategoryNote ? sanitizeText(entry.gmailCategoryNote, 60) : '',
      protectionReasons: Array.isArray(entry.protectionReasons) ? entry.protectionReasons.slice(0, 5) : [],
      labelNames: Array.isArray(entry.labelNames) ? entry.labelNames.slice(0, 8) : [],
      skipReason: sanitizeText(entry.skipReason || '', 80),
      reason: sanitizeText(entry.reason || '', 120),
      requiresAction: Boolean(entry.requiresAction),
      requiresReply: Boolean(entry.requiresReply),
      apiStatus: entry.apiStatus ? String(entry.apiStatus) : '',
      tokens: typeof entry.tokens === 'number' ? entry.tokens : null,
      usageSource: entry.usageSource || '',
      durationMs: typeof entry.durationMs === 'number' ? Math.round(entry.durationMs) : 0,
      dryRun: Boolean(entry.dryRun),
      error: sanitizeText(entry.error || '', 200)
    };

    list.push(record);
    list = pruneLogs(list, cfg);
    writeLogsRaw(list);
    return record;
  }

  function info(event, details) {
    return log(Object.assign({ level: 'INFO', event: event }, details || {}));
  }

  function warn(event, details) {
    return log(Object.assign({ level: 'WARN', event: event }, details || {}));
  }

  function error(event, details) {
    return log(Object.assign({ level: 'ERROR', event: event }, details || {}));
  }

  function getRecentLogs(limit, levelFilter) {
    var list = readLogsRaw();
    if (levelFilter) {
      list = list.filter(function (item) { return item.level === levelFilter; });
    }
    var n = limit || 30;
    return list.slice(-n).reverse();
  }

  function getLatestLogForMessage(messageId) {
    if (!messageId) return null;
    var list = readLogsRaw();
    for (var i = list.length - 1; i >= 0; i--) {
      if (list[i] && list[i].messageId === messageId && list[i].event === 'message_classified') {
        return list[i];
      }
    }
    return null;
  }

  function clearLogs() {
    StateManager.deleteChunkedJson(LOGS_KEY);
  }

  return {
    log: log,
    info: info,
    warn: warn,
    error: error,
    getRecentLogs: getRecentLogs,
    getLatestLogForMessage: getLatestLogForMessage,
    clearLogs: clearLogs,
    sanitizeText: sanitizeText
  };
})();
