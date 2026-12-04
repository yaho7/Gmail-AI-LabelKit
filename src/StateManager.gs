/**
 * AI LabelKit - StateManager.gs
 * Chunked UserProperties storage respecting Google Apps Script limits
 * (9 KB per property value, 500 KB total per property store), plus:
 * - History API pagination resume state (cursor only advances after persistence)
 * - Backpressure-safe pending & retry queues (never silently drops emails)
 * - Dedup store, batch queue state, and full user-data wipe
 */

var StateManager = (function () {
  var MAX_CHUNK_UTF8_BYTES = 7500; // Strictly under 9 KB (9216 B) UTF-8 limit per UserProperty
  var STORAGE_SOFT_LIMIT_BYTES = 420 * 1024; // Safe ceiling under 500 KB total UserProperties limit
  var STORAGE_HARD_LIMIT_BYTES = 485 * 1024; // Final pre-write guard under 500 KB total limit
  var MAX_PROCESSED_IDS = 1200;
  var PROCESSED_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
  var MAX_PENDING_ITEMS = 500;
  var MAX_RETRY_ITEMS = 200;
  var MAX_FAILED_ITEMS = 100;
  var MAX_PENDING_DECISIONS = 50;
  var PENDING_DECISION_TTL_MS = 24 * 60 * 60 * 1000;
  var CRITICAL_BACKUP_KEYS = {
    ALK_CONFIG_V1: true,
    ALK_STATE_PENDING_QUEUE: true,
    ALK_STATE_RETRY_QUEUE: true,
    ALK_STATE_FAILED_QUEUE: true,
    ALK_STATE_CATEGORY_RETRY_QUEUE: true,
    ALK_STATE_CATEGORY_FAILED_QUEUE: true,
    ALK_STATE_PENDING_DECISIONS: true,
    ALK_STATE_BATCH_STATE: true,
    ALK_STATE_HISTORY_COMP_STATE: true
  };
  var _inProcessLockDepth = 0;

  var KEYS = {
    LAST_HISTORY_ID: 'ALK_STATE_LAST_HISTORY_ID',
    HISTORY_RESUME: 'ALK_STATE_HISTORY_RESUME',
    HISTORY_COMP_STATE: 'ALK_STATE_HISTORY_COMP_STATE',
    INITIALIZED: 'ALK_STATE_INITIALIZED',
    INITIALIZED_AT: 'ALK_STATE_INITIALIZED_AT',
    LAST_RUN: 'ALK_STATE_LAST_RUN',
    PROCESSED_IDS: 'ALK_STATE_PROCESSED_IDS',
    PENDING_QUEUE: 'ALK_STATE_PENDING_QUEUE',
    RETRY_QUEUE: 'ALK_STATE_RETRY_QUEUE',
    FAILED_QUEUE: 'ALK_STATE_FAILED_QUEUE',
    PENDING_DECISIONS: 'ALK_STATE_PENDING_DECISIONS',
    BATCH_STATE: 'ALK_STATE_BATCH_STATE',
    QUOTA_PAUSED_DATE: 'ALK_STATE_QUOTA_PAUSED_DATE',
    CACHED_MODELS: 'ALK_STATE_CACHED_MODELS',
    CATEGORY_RESET_IDS: 'ALK_STATE_CATEGORY_RESET_IDS',
    CATEGORY_RETRY_QUEUE: 'ALK_STATE_CATEGORY_RETRY_QUEUE',
    CATEGORY_FAILED_QUEUE: 'ALK_STATE_CATEGORY_FAILED_QUEUE',
    CATEGORY_SYNC_STATE: 'ALK_STATE_CATEGORY_SYNC_STATE',
    API_HEALTH: 'ALK_STATE_API_HEALTH',
    STOP_REQUESTED_AT: 'ALK_STATE_STOP_AT',
    TRIGGER_ERROR: 'ALK_STATE_TRIGGER_ERROR',
    STORAGE_ERROR: 'ALK_STATE_STORAGE_ERROR'
  };

  var CATEGORY_VERIFICATION_VERSION = 2;
  var MAX_CATEGORY_RETRY_ITEMS = 100;

  function getProps() {
    return PropertiesService.getUserProperties();
  }

  /**
   * Reentrant per-execution wrapper around LockService.getUserLock() so nested saves
   * (e.g. ConfigManager.saveConfig inside Scheduler.runScheduledCheck) never self-deadlock
   * while concurrent executions remain strictly mutually exclusive.
   */
  function withUserLock(options, fn) {
    var opts = options || {};
    if (opts._lockHeld || _inProcessLockDepth > 0) {
      _inProcessLockDepth++;
      try {
        return fn();
      } finally {
        _inProcessLockDepth--;
      }
    }
    var timeoutMs = (opts.lockTimeoutMs !== undefined) ? opts.lockTimeoutMs : 5000;
    var lock = (typeof LockService !== 'undefined' && LockService.getUserLock)
      ? LockService.getUserLock()
      : null;
    if (!lock) {
      return fn();
    }
    if (!lock.tryLock(timeoutMs)) {
      return {
        status: 'locked',
        checked: 0,
        classified: 0,
        skipped: 0,
        errors: 0,
        message: '已有任务正在运行，请稍后重试 / Another task is running; please retry shortly.'
      };
    }
    _inProcessLockDepth++;
    try {
      return fn();
    } finally {
      _inProcessLockDepth--;
      lock.releaseLock();
    }
  }

  function utf8ByteLength(str) {
    var s = String(str || '');
    var bytes = 0;
    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      if (code <= 0x7F) {
        bytes += 1;
      } else if (code <= 0x7FF) {
        bytes += 2;
      } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < s.length) {
        var next = s.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          bytes += 4;
          i++;
        } else {
          bytes += 3;
        }
      } else {
        bytes += 3;
      }
    }
    return bytes;
  }

  /**
   * Splits a string into chunks strictly bounded by UTF-8 byte length (never splitting
   * multi-byte UTF-8 codepoints or UTF-16 surrogate pairs).
   */
  function splitIntoUtf8Chunks(str, maxBytes) {
    var s = String(str || '');
    var limit = Math.max(64, maxBytes || MAX_CHUNK_UTF8_BYTES);
    if (!s) return [''];
    var chunks = [];
    var start = 0;
    var currentBytes = 0;

    for (var i = 0; i < s.length; i++) {
      var code = s.charCodeAt(i);
      var charLen = 1;
      var charBytes = 1;
      if (code <= 0x7F) {
        charBytes = 1;
      } else if (code <= 0x7FF) {
        charBytes = 2;
      } else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < s.length) {
        var next = s.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          charBytes = 4;
          charLen = 2;
        } else {
          charBytes = 3;
        }
      } else {
        charBytes = 3;
      }

      if (currentBytes + charBytes > limit && i > start) {
        chunks.push(s.slice(start, i));
        start = i;
        currentBytes = 0;
      }
      currentBytes += charBytes;
      if (charLen === 2) i++;
    }
    if (start < s.length) {
      chunks.push(s.slice(start));
    }
    return chunks.length > 0 ? chunks : [''];
  }

  function estimateTotalStorageBytes() {
    var props = getProps();
    var all = props.getProperties ? props.getProperties() : {};
    var total = 0;
    for (var k in all) {
      if (Object.prototype.hasOwnProperty.call(all, k)) {
        total += utf8ByteLength(k) + utf8ByteLength(all[k]);
      }
    }
    return total;
  }

  function ensureStorageHeadroom(incomingBaseKey, incomingBytes) {
    var currentBytes = estimateTotalStorageBytes();
    if (currentBytes + (incomingBytes || 0) <= STORAGE_SOFT_LIMIT_BYTES) {
      return;
    }
    // Priority eviction: logs -> cached models -> oldest processed IDs.
    // NEVER evicts config, pendingQueue, retryQueue, or historyId!
    if (incomingBaseKey !== 'ALK_LOGS_V1') {
      var logsRes = readChunkedJsonWithStatus('ALK_LOGS_V1', []);
      if (logsRes.ok && Array.isArray(logsRes.value) && logsRes.value.length > 40) {
        writeChunkedJsonRaw('ALK_LOGS_V1', logsRes.value.slice(-40), false);
      }
    }
    if (estimateTotalStorageBytes() + (incomingBytes || 0) <= STORAGE_SOFT_LIMIT_BYTES) {
      return;
    }
    if (incomingBaseKey !== KEYS.CACHED_MODELS) {
      deleteChunkedJson(KEYS.CACHED_MODELS);
    }
    if (estimateTotalStorageBytes() + (incomingBytes || 0) <= STORAGE_SOFT_LIMIT_BYTES) {
      return;
    }
    if (incomingBaseKey !== KEYS.PROCESSED_IDS) {
      var procRes = readChunkedJsonWithStatus(KEYS.PROCESSED_IDS, {});
      if (procRes.ok && procRes.value && typeof procRes.value === 'object') {
        var entries = Object.keys(procRes.value).map(function (id) { return [id, Number(procRes.value[id]) || 0]; });
        if (entries.length > 400) {
          entries.sort(function (a, b) { return b[1] - a[1]; });
          entries = entries.slice(0, 400);
          var trimmed = {};
          for (var i = 0; i < entries.length; i++) trimmed[entries[i][0]] = entries[i][1];
          writeChunkedJsonRaw(KEYS.PROCESSED_IDS, trimmed, false);
        }
      }
    }
  }

  function writeChunkedJsonRaw(baseKey, data, saveBackup) {
    var props = getProps();
    var serialized = JSON.stringify(data);
    var chunks = splitIntoUtf8Chunks(serialized, MAX_CHUNK_UTF8_BYTES);
    var totalChunks = chunks.length;
    var oldCount = parseInt(props.getProperty(baseKey + '__N') || '0', 10);

    // Save lightweight previous-good backup for critical keys (<30KB) before overwriting
    if (saveBackup && CRITICAL_BACKUP_KEYS[baseKey] && oldCount > 0) {
      var prevParts = [];
      var prevComplete = true;
      for (var p = 0; p < oldCount; p++) {
        var pv = props.getProperty(baseKey + '__' + p);
        if (pv === null || pv === undefined) {
          prevComplete = false;
          break;
        }
        prevParts.push(pv);
      }
      if (prevComplete) {
        var prevStr = prevParts.join('');
        if (utf8ByteLength(prevStr) <= 30000) {
          try {
            JSON.parse(prevStr); // Only back up valid JSON
            var bakChunks = splitIntoUtf8Chunks(prevStr, MAX_CHUNK_UTF8_BYTES);
            var oldBakCount = parseInt(props.getProperty(baseKey + '__BAK_N') || '0', 10);
            var bakSet = {};
            bakSet[baseKey + '__BAK_N'] = String(bakChunks.length);
            for (var bi = 0; bi < bakChunks.length; bi++) {
              bakSet[baseKey + '__BAK_' + bi] = bakChunks[bi];
            }
            props.setProperties(bakSet, false);
            for (var bj = bakChunks.length; bj < oldBakCount; bj++) {
              props.deleteProperty(baseKey + '__BAK_' + bj);
            }
          } catch (bakErr) {
            // Do not overwrite good backup with corrupted previous payload
          }
        }
      }
    }

    var toSet = {};
    toSet[baseKey + '__N'] = String(totalChunks);
    for (var i = 0; i < totalChunks; i++) {
      toSet[baseKey + '__' + i] = chunks[i];
    }
    props.setProperties(toSet, false);

    for (var j = totalChunks; j < oldCount; j++) {
      props.deleteProperty(baseKey + '__' + j);
    }
  }

  function writeChunkedJson(baseKey, data) {
    var serialized = JSON.stringify(data);
    var incomingBytes = utf8ByteLength(serialized);
    ensureStorageHeadroom(baseKey, incomingBytes);
    // Final post-eviction capacity check: skip non-critical writes (logs/cache) if still near 500KB hard cap
    var remainingEst = estimateTotalStorageBytes() + incomingBytes;
    if (remainingEst > STORAGE_HARD_LIMIT_BYTES && !CRITICAL_BACKUP_KEYS[baseKey]) {
      try {
        getProps().setProperty(KEYS.STORAGE_ERROR, JSON.stringify({
          key: baseKey,
          reason: 'storage_hard_limit_reached',
          estimatedBytes: remainingEst,
          at: new Date().toISOString()
        }));
      } catch (e) { /* ignore secondary error */ }
      return false;
    }
    try {
      writeChunkedJsonRaw(baseKey, data, true);
      return true;
    } catch (writeErr) {
      try {
        getProps().setProperty(KEYS.STORAGE_ERROR, JSON.stringify({
          key: baseKey,
          reason: 'write_failed: ' + String(writeErr && writeErr.message ? writeErr.message : writeErr).slice(0, 160),
          at: new Date().toISOString()
        }));
      } catch (e2) { /* ignore secondary error */ }
      return false;
    }
  }

  /**
   * Verifies that ALL critical state stores (config, formal queues, decision cache, batch progress,
   * and history compensation state) are readable or cleanly recovered from backup.
   * If any critical store is corrupted WITHOUT valid backup, formal automation MUST halt!
   */
  function checkCriticalStorageHealth() {
    var criticalList = Object.keys(CRITICAL_BACKUP_KEYS);
    var corruptedKeys = [];
    for (var i = 0; i < criticalList.length; i++) {
      var res = readChunkedJsonWithStatus(criticalList[i], null);
      if (res.corrupted && !res.recoveredFromBackup) {
        corruptedKeys.push({ key: criticalList[i], reason: res.errorReason || 'corrupted' });
      }
    }
    return {
      healthy: corruptedKeys.length === 0,
      corruptedKeys: corruptedKeys
    };
  }

  function readChunkedJsonWithStatus(baseKey, fallback) {
    var props = getProps();
    var countRaw = props.getProperty(baseKey + '__N');
    if (!countRaw) {
      return { ok: true, missing: true, corrupted: false, recoveredFromBackup: false, value: fallback };
    }
    var totalChunks = parseInt(countRaw, 10);
    if (!totalChunks || totalChunks < 1) {
      return tryRecoverCorruptChunked(baseKey, fallback, 'invalid_chunk_count');
    }

    var parts = [];
    for (var i = 0; i < totalChunks; i++) {
      var chunk = props.getProperty(baseKey + '__' + i);
      if (chunk === null || chunk === undefined) {
        return tryRecoverCorruptChunked(baseKey, fallback, 'missing_chunk_' + i);
      }
      parts.push(chunk);
    }
    try {
      return {
        ok: true,
        missing: false,
        corrupted: false,
        recoveredFromBackup: false,
        value: JSON.parse(parts.join(''))
      };
    } catch (e) {
      return tryRecoverCorruptChunked(baseKey, fallback, 'json_parse_error');
    }
  }

  function tryRecoverCorruptChunked(baseKey, fallback, reason) {
    var props = getProps();
    props.setProperty(KEYS.STORAGE_ERROR, JSON.stringify({
      key: baseKey,
      reason: reason,
      at: new Date().toISOString()
    }));

    // Attempt recovery from backup snapshot if present
    var bakCountRaw = props.getProperty(baseKey + '__BAK_N');
    var bakCount = parseInt(bakCountRaw || '0', 10);
    if (bakCount > 0) {
      var bakParts = [];
      var complete = true;
      for (var i = 0; i < bakCount; i++) {
        var c = props.getProperty(baseKey + '__BAK_' + i);
        if (c === null || c === undefined) {
          complete = false;
          break;
        }
        bakParts.push(c);
      }
      if (complete) {
        try {
          var recovered = JSON.parse(bakParts.join(''));
          return {
            ok: true,
            missing: false,
            corrupted: true,
            recoveredFromBackup: true,
            errorReason: reason,
            value: recovered
          };
        } catch (bakParseErr) {
          // backup also corrupt
        }
      }
    }

    return {
      ok: false,
      missing: false,
      corrupted: true,
      recoveredFromBackup: false,
      errorReason: reason,
      value: fallback
    };
  }

  function readChunkedJson(baseKey, fallback) {
    return readChunkedJsonWithStatus(baseKey, fallback).value;
  }

  function deleteChunkedJson(baseKey) {
    var props = getProps();
    var oldCount = parseInt(props.getProperty(baseKey + '__N') || '0', 10);
    props.deleteProperty(baseKey + '__N');
    for (var i = 0; i < oldCount; i++) {
      props.deleteProperty(baseKey + '__' + i);
    }
    var bakCount = parseInt(props.getProperty(baseKey + '__BAK_N') || '0', 10);
    props.deleteProperty(baseKey + '__BAK_N');
    for (var b = 0; b < bakCount; b++) {
      props.deleteProperty(baseKey + '__BAK_' + b);
    }
  }

  function getLastStorageError() {
    var raw = getProps().getProperty(KEYS.STORAGE_ERROR);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }

  // --- History Cursor & Pagination Resume State ---

  function getLastHistoryId() {
    return getProps().getProperty(KEYS.LAST_HISTORY_ID) || '';
  }

  function setLastHistoryId(historyId) {
    if (historyId) {
      getProps().setProperty(KEYS.LAST_HISTORY_ID, String(historyId));
    }
  }

  function getHistoryResumeState() {
    var raw = getProps().getProperty(KEYS.HISTORY_RESUME);
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      return (parsed && parsed.startHistoryId && parsed.nextPageToken) ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function setHistoryResumeState(resumeObj) {
    if (!resumeObj || !resumeObj.nextPageToken) {
      getProps().deleteProperty(KEYS.HISTORY_RESUME);
      return;
    }
    getProps().setProperty(KEYS.HISTORY_RESUME, JSON.stringify({
      startHistoryId: String(resumeObj.startHistoryId || ''),
      nextPageToken: String(resumeObj.nextPageToken || ''),
      pendingCommitHistoryId: String(resumeObj.pendingCommitHistoryId || '')
    }));
  }

  function clearHistoryResumeState() {
    getProps().deleteProperty(KEYS.HISTORY_RESUME);
  }

  function isInitialized() {
    return getProps().getProperty(KEYS.INITIALIZED) === 'true';
  }

  function markInitialized(historyId) {
    var props = getProps();
    var toSet = {};
    toSet[KEYS.INITIALIZED] = 'true';
    toSet[KEYS.INITIALIZED_AT] = new Date().toISOString();
    if (historyId) {
      toSet[KEYS.LAST_HISTORY_ID] = String(historyId);
    }
    props.setProperties(toSet, false);
    clearHistoryResumeState();
  }

  function getInitializedAt() {
    return getProps().getProperty(KEYS.INITIALIZED_AT) || '';
  }

  function getLastRunInfo() {
    var raw = getProps().getProperty(KEYS.LAST_RUN);
    var empty = {
      at: '',
      status: 'idle',
      durationMs: 0,
      checked: 0,
      classified: 0,
      skipped: 0,
      errors: 0,
      message: ''
    };
    if (!raw) return empty;
    try {
      return Object.assign(empty, JSON.parse(raw));
    } catch (e) {
      return empty;
    }
  }

  function setLastRunInfo(info) {
    getProps().setProperty(KEYS.LAST_RUN, JSON.stringify(info));
  }

  // --- Processed Message ID Dedup Store ---

  function getProcessedMap() {
    var map = readChunkedJson(KEYS.PROCESSED_IDS, {});
    return (map && typeof map === 'object' && !Array.isArray(map)) ? map : {};
  }

  function isMessageProcessed(messageId) {
    if (!messageId) return false;
    return Boolean(getProcessedMap()[messageId]);
  }

  function markMessageProcessed(messageId, nowMs) {
    if (!messageId) return;
    var ts = nowMs || Date.now();
    var map = getProcessedMap();
    map[messageId] = ts;
    map = pruneProcessedMap(map, ts);
    writeChunkedJson(KEYS.PROCESSED_IDS, map);
  }

  function pruneProcessedMap(map, nowMs) {
    var cutoff = (nowMs || Date.now()) - PROCESSED_TTL_MS;
    var entries = [];
    for (var id in map) {
      if (Object.prototype.hasOwnProperty.call(map, id)) {
        var ts = Number(map[id]) || 0;
        if (ts >= cutoff) {
          entries.push([id, ts]);
        }
      }
    }
    if (entries.length > MAX_PROCESSED_IDS) {
      entries.sort(function (a, b) { return b[1] - a[1]; });
      entries = entries.slice(0, MAX_PROCESSED_IDS);
    }
    var pruned = {};
    for (var i = 0; i < entries.length; i++) {
      pruned[entries[i][0]] = entries[i][1];
    }
    return pruned;
  }

  // --- Backpressure-Safe Pending Queue (NEVER silently drops items!) ---

  function getPendingQueue() {
    var list = readChunkedJson(KEYS.PENDING_QUEUE, []);
    return Array.isArray(list) ? list : [];
  }

  function setPendingQueue(list) {
    var safe = Array.isArray(list) ? list : [];
    return writeChunkedJson(KEYS.PENDING_QUEUE, safe);
  }

  /**
   * Enqueues one or more message IDs without silently dropping existing entries.
   * Returns { allPersisted: boolean, addedCount, overflowCount, size } so callers
   * know whether it is safe to advance the Gmail historyId cursor.
   */
  function enqueuePendingMessages(messageIds, firstSeenMs, options) {
    var ids = Array.isArray(messageIds) ? messageIds : (messageIds ? [messageIds] : []);
    var maxItems = (options && options.maxItems) || MAX_PENDING_ITEMS;
    var notBeforeMs = (options && options.notBeforeMs) || 0;
    var queue = getPendingQueue();
    var existing = {};
    for (var i = 0; i < queue.length; i++) {
      existing[queue[i].messageId] = i;
    }

    var addedCount = 0;
    var overflowCount = 0;
    var persistedIds = [];
    var ts = firstSeenMs || Date.now();

    for (var j = 0; j < ids.length; j++) {
      var mid = String(ids[j] || '').trim();
      if (!mid) continue;
      if (Object.prototype.hasOwnProperty.call(existing, mid)) {
        if (notBeforeMs > 0) {
          queue[existing[mid]].notBeforeMs = Math.max(queue[existing[mid]].notBeforeMs || 0, notBeforeMs);
        }
        persistedIds.push(mid);
        continue;
      }
      if (queue.length >= maxItems) {
        overflowCount++;
        continue;
      }
      existing[mid] = queue.length;
      queue.push({
        messageId: mid,
        firstSeenMs: ts,
        notBeforeMs: notBeforeMs
      });
      addedCount++;
      persistedIds.push(mid);
    }

    var writeOk = true;
    if (addedCount > 0 || notBeforeMs > 0) {
      writeOk = setPendingQueue(queue);
    }
    if (!writeOk) {
      return {
        allPersisted: false,
        addedCount: 0,
        overflowCount: ids.length,
        persistedIds: [],
        writeFailed: true,
        size: queue.length - addedCount
      };
    }

    return {
      allPersisted: overflowCount === 0,
      addedCount: addedCount,
      overflowCount: overflowCount,
      persistedIds: persistedIds,
      writeFailed: false,
      size: queue.length
    };
  }

  function enqueuePendingMessage(messageId, firstSeenMs, options) {
    return enqueuePendingMessages([messageId], firstSeenMs, options);
  }

  function removePendingMessage(messageId) {
    var queue = getPendingQueue();
    var next = queue.filter(function (item) { return item.messageId !== messageId; });
    if (next.length !== queue.length) {
      setPendingQueue(next);
    }
  }

  function getDuePendingIds(nowMs) {
    var ts = nowMs || Date.now();
    var queue = getPendingQueue();
    var out = [];
    for (var i = 0; i < queue.length; i++) {
      if ((queue[i].notBeforeMs || 0) <= ts) {
        out.push(queue[i].messageId);
      }
    }
    return out;
  }

  // --- Backpressure-Safe Retry Queue (NEVER silently drops items!) ---

  function getRetryQueue() {
    var list = readChunkedJson(KEYS.RETRY_QUEUE, []);
    return Array.isArray(list) ? list : [];
  }

  function setRetryQueue(list) {
    var safe = Array.isArray(list) ? list : [];
    return writeChunkedJson(KEYS.RETRY_QUEUE, safe);
  }

  function scheduleRetry(messageId, errorMessage, nowMs, options) {
    var ts = nowMs || Date.now();
    var maxItems = (options && options.maxItems) || MAX_RETRY_ITEMS;
    var maxFailedItems = (options && options.maxFailedItems) || MAX_FAILED_ITEMS;
    var customDelayMs = (options && options.delayMs) || 0;
    var queue = getRetryQueue();
    var maxAttempts = 3;
    var backoffMs = [5 * 60 * 1000, 30 * 60 * 1000, 60 * 60 * 1000];

    for (var i = 0; i < queue.length; i++) {
      if (queue[i].messageId === messageId) {
        var nextAttempts = (queue[i].attempts || 1) + 1;
        if (nextAttempts > maxAttempts) {
          var exhaustedItem = queue[i];
          // Two-phase safe handoff: MUST persist into FAILED_QUEUE FIRST before removing from RETRY_QUEUE!
          var failRes = addFailedTask(
            messageId,
            errorMessage || exhaustedItem.lastError || 'max_retries_exhausted',
            nextAttempts - 1,
            ts,
            { maxItems: maxFailedItems }
          );
          if (!failRes || !failRes.added) {
            // Target failed queue is full or storage write failed -> KEEP in retryQueue with backoff!
            queue[i].attempts = maxAttempts;
            queue[i].nextRetryMs = ts + 60 * 60 * 1000;
            queue[i].lastError = String(errorMessage || exhaustedItem.lastError || 'failed_queue_full').slice(0, 200);
            var keptOk = setRetryQueue(queue);
            return {
              scheduled: false,
              exhausted: false,
              movedToFailed: false,
              queueFull: Boolean(failRes && failRes.queueFull),
              writeFailed: Boolean((failRes && failRes.writeFailed) || !keptOk),
              attempts: maxAttempts
            };
          }
          queue.splice(i, 1);
          var rmOk = setRetryQueue(queue);
          return {
            scheduled: false,
            exhausted: true,
            movedToFailed: true,
            queueFull: false,
            writeFailed: !rmOk,
            attempts: nextAttempts - 1
          };
        }
        queue[i].attempts = nextAttempts;
        queue[i].nextRetryMs = ts + (customDelayMs || backoffMs[Math.min(nextAttempts - 1, backoffMs.length - 1)]);
        queue[i].lastError = String(errorMessage || '').slice(0, 200);
        var updOk = setRetryQueue(queue);
        return { scheduled: updOk, exhausted: false, queueFull: false, writeFailed: !updOk, attempts: nextAttempts };
      }
    }

    if (queue.length >= maxItems) {
      // Do NOT silently drop older retry items; signal backpressure so caller keeps it in pendingQueue
      return { scheduled: false, exhausted: false, queueFull: true, writeFailed: false, attempts: 0 };
    }

    queue.push({
      messageId: messageId,
      attempts: 1,
      nextRetryMs: ts + (customDelayMs || backoffMs[0]),
      lastError: String(errorMessage || '').slice(0, 200)
    });
    var pushOk = setRetryQueue(queue);
    return { scheduled: pushOk, exhausted: false, queueFull: false, writeFailed: !pushOk, attempts: pushOk ? 1 : 0 };
  }

  function removeRetry(messageId) {
    var queue = getRetryQueue();
    var next = queue.filter(function (item) { return item.messageId !== messageId; });
    if (next.length !== queue.length) {
      setRetryQueue(next);
    }
  }

  function getDueRetryIds(nowMs) {
    var ts = nowMs || Date.now();
    var queue = getRetryQueue();
    var due = [];
    for (var i = 0; i < queue.length; i++) {
      if ((queue[i].nextRetryMs || 0) <= ts) {
        due.push(queue[i].messageId);
      }
    }
    return due;
  }

  // --- Historical Batch Processing State (with safe pendingBatchIds queue) ---

  function getDefaultBatchState() {
    return {
      status: 'idle', // idle | running | paused | completed | error
      query: '',
      timeRange: '7d',
      labelFilter: '',
      maxCount: 30,
      batchSize: 15,
      dryRun: true,
      autoContinueInBackground: true,
      processed: 0,
      classified: 0,
      skipped: 0,
      errors: 0,
      estimatedTotal: 0,
      nextPageToken: '',
      hasFetchedFirstPage: false,
      pendingBatchIds: [],
      startedAt: '',
      updatedAt: '',
      lastMessage: '',
      failedIds: []
    };
  }

  function getBatchState() {
    var saved = readChunkedJson(KEYS.BATCH_STATE, null);
    if (!saved || typeof saved !== 'object') {
      return getDefaultBatchState();
    }
    var merged = Object.assign(getDefaultBatchState(), saved);
    merged.pendingBatchIds = Array.isArray(saved.pendingBatchIds) ? saved.pendingBatchIds : [];
    merged.failedIds = Array.isArray(saved.failedIds) ? saved.failedIds : [];
    return merged;
  }

  function setBatchState(state) {
    var merged = Object.assign(getDefaultBatchState(), state || {});
    merged.updatedAt = new Date().toISOString();
    merged.pendingBatchIds = Array.isArray(merged.pendingBatchIds) ? merged.pendingBatchIds : [];
    if (Array.isArray(merged.failedIds) && merged.failedIds.length > 200) {
      merged.failedIds = merged.failedIds.slice(0, 200);
    }
    var persisted = writeChunkedJson(KEYS.BATCH_STATE, merged);
    merged._persisted = persisted;
    return merged;
  }

  function getQuotaPausedDate() {
    return getProps().getProperty(KEYS.QUOTA_PAUSED_DATE) || '';
  }

  function setQuotaPausedDate(dateStr) {
    if (!dateStr) {
      getProps().deleteProperty(KEYS.QUOTA_PAUSED_DATE);
    } else {
      getProps().setProperty(KEYS.QUOTA_PAUSED_DATE, String(dateStr));
    }
  }

  function getCachedModels() {
    var list = readChunkedJson(KEYS.CACHED_MODELS, []);
    return Array.isArray(list) ? list : [];
  }

  function setCachedModels(models) {
    var safe = Array.isArray(models) ? models.slice(0, 60) : [];
    writeChunkedJson(KEYS.CACHED_MODELS, safe);
  }

  function isCategoryResetDone(messageId, expectedTargetCategory, expectedThreadCount) {
    if (!messageId) return false;
    var map = readChunkedJson(KEYS.CATEGORY_RESET_IDS, {});
    var entry = map && map[String(messageId)];
    if (!entry) return false;
    // Deprecate legacy v1 numeric timestamps that could be written prior to final thread verification
    if (typeof entry !== 'object') return false;
    if ((entry.verificationVersion || 0) < CATEGORY_VERIFICATION_VERSION) return false;
    if (expectedTargetCategory && entry.targetCategory && entry.targetCategory !== String(expectedTargetCategory)) {
      return false;
    }
    if (expectedThreadCount && entry.threadMessageCount && entry.threadMessageCount !== expectedThreadCount) {
      return false;
    }
    return true;
  }

  function markCategoryResetDone(messageId, meta) {
    if (!messageId) return;
    var map = readChunkedJson(KEYS.CATEGORY_RESET_IDS, {});
    if (!map || typeof map !== 'object') map = {};
    var info = meta && typeof meta === 'object' ? meta : {};
    map[String(messageId)] = {
      messageId: String(messageId),
      threadId: String(info.threadId || ''),
      targetCategory: String(info.targetCategory || ''),
      threadMessageCount: info.threadMessageCount ? Number(info.threadMessageCount) : 0,
      verifiedAt: Date.now(),
      verificationVersion: CATEGORY_VERIFICATION_VERSION
    };
    var keys = Object.keys(map);
    if (keys.length > 500) {
      keys.sort(function (a, b) {
        var ta = (map[a] && typeof map[a] === 'object') ? (map[a].verifiedAt || 0) : (Number(map[a]) || 0);
        var tb = (map[b] && typeof map[b] === 'object') ? (map[b].verifiedAt || 0) : (Number(map[b]) || 0);
        return ta - tb;
      });
      var trimCount = keys.length - 400;
      for (var i = 0; i < trimCount; i++) {
        delete map[keys[i]];
      }
    }
    writeChunkedJson(KEYS.CATEGORY_RESET_IDS, map);
  }

  // --- Independent 0-Token Category Migration Retry Queue & Dead-Letter Category Failed List ---

  function getCategoryRetryQueue() {
    var q = readChunkedJson(KEYS.CATEGORY_RETRY_QUEUE, []);
    return Array.isArray(q) ? q : [];
  }

  function setCategoryRetryQueue(queue) {
    var list = Array.isArray(queue) ? queue : [];
    return writeChunkedJson(KEYS.CATEGORY_RETRY_QUEUE, list);
  }

  function getCategoryFailedQueue() {
    var q = readChunkedJson(KEYS.CATEGORY_FAILED_QUEUE, []);
    return Array.isArray(q) ? q : [];
  }

  function addCategoryFailedTask(entry, options) {
    if (!entry || !entry.messageId) return { added: false, queueFull: false, writeFailed: false };
    var maxItems = (options && options.maxItems) || MAX_CATEGORY_RETRY_ITEMS;
    var list = getCategoryFailedQueue();
    var existingIdx = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].messageId === String(entry.messageId)) {
        existingIdx = i;
        break;
      }
    }
    var rec = {
      messageId: String(entry.messageId),
      threadId: String(entry.threadId || ''),
      targetCategory: String(entry.targetCategory || ''),
      status: 'failed',
      attempts: entry.attempts || 3,
      lastError: String(entry.lastError || '').slice(0, 160),
      failedAtMs: entry.failedAtMs || Date.now()
    };
    if (existingIdx >= 0) {
      list[existingIdx] = rec;
    } else {
      if (list.length >= maxItems) {
        return { added: false, queueFull: true, writeFailed: false };
      }
      list.push(rec);
    }
    var ok = writeChunkedJson(KEYS.CATEGORY_FAILED_QUEUE, list);
    return { added: ok, queueFull: false, writeFailed: !ok };
  }

  function removeCategoryFailedTask(messageId) {
    if (!messageId) return true;
    var list = getCategoryFailedQueue();
    var next = list.filter(function (item) { return item && item.messageId !== String(messageId); });
    if (next.length !== list.length) {
      return writeChunkedJson(KEYS.CATEGORY_FAILED_QUEUE, next);
    }
    return true;
  }

  function scheduleCategoryRetry(messageId, threadId, targetCategory, errorMsg, nowMs, options) {
    if (!messageId || !targetCategory) return { scheduled: false, exhausted: false, movedToFailed: false, queueFull: false, writeFailed: false };
    var ts = nowMs || Date.now();
    var maxItems = (options && options.maxItems) || MAX_CATEGORY_RETRY_ITEMS;
    var maxFailedItems = (options && options.maxFailedItems) || MAX_CATEGORY_RETRY_ITEMS;
    var queue = getCategoryRetryQueue();
    var existingIdx = -1;
    for (var i = 0; i < queue.length; i++) {
      if (queue[i].messageId === String(messageId)) {
        existingIdx = i;
        break;
      }
    }
    var attempts = existingIdx >= 0 ? (queue[existingIdx].attempts || 0) + 1 : 1;
    if (attempts > 3) {
      // Two-phase safe handoff: MUST persist into CATEGORY_FAILED_QUEUE FIRST before removing from CATEGORY_RETRY_QUEUE!
      var catFailRes = addCategoryFailedTask({
        messageId: String(messageId),
        threadId: String(threadId || ''),
        targetCategory: String(targetCategory),
        attempts: attempts - 1,
        lastError: String(errorMsg || 'max_category_retries_exhausted'),
        failedAtMs: ts
      }, { maxItems: maxFailedItems });

      if (!catFailRes || !catFailRes.added) {
        if (existingIdx >= 0) {
          queue[existingIdx].attempts = 3;
          queue[existingIdx].nextRetryMs = ts + 180 * 60 * 1000;
          queue[existingIdx].lastError = String(errorMsg || 'category_failed_queue_full').slice(0, 160);
          queue[existingIdx].updatedAtMs = ts;
          setCategoryRetryQueue(queue);
        }
        return {
          scheduled: false,
          exhausted: false,
          movedToFailed: false,
          queueFull: Boolean(catFailRes && catFailRes.queueFull),
          writeFailed: Boolean(catFailRes && catFailRes.writeFailed),
          status: (catFailRes && catFailRes.writeFailed) ? 'write_failed' : 'failed_queue_full',
          attempts: 3
        };
      }

      if (existingIdx >= 0) {
        queue.splice(existingIdx, 1);
        setCategoryRetryQueue(queue);
      }
      return { scheduled: false, exhausted: true, movedToFailed: true, queueFull: false, writeFailed: false, status: 'failed', attempts: attempts - 1 };
    }
    var backoffMinutes = attempts === 1 ? 15 : (attempts === 2 ? 60 : 180);
    var entry = {
      messageId: String(messageId),
      threadId: String(threadId || ''),
      targetCategory: String(targetCategory),
      status: 'retry_waiting',
      attempts: attempts,
      nextRetryMs: ts + backoffMinutes * 60 * 1000,
      lastError: String(errorMsg || '').slice(0, 160),
      updatedAtMs: ts
    };
    if (existingIdx >= 0) {
      queue[existingIdx] = entry;
    } else {
      // Backpressure protection: NEVER silently shift()/drop existing tasks when queue is full!
      if (queue.length >= maxItems) {
        return { scheduled: false, exhausted: false, movedToFailed: false, queueFull: true, writeFailed: false, status: 'queue_full', attempts: 0 };
      }
      queue.push(entry);
    }
    var savedOk = setCategoryRetryQueue(queue);
    if (!savedOk) {
      return { scheduled: false, exhausted: false, movedToFailed: false, queueFull: false, writeFailed: true, status: 'write_failed', attempts: 0 };
    }
    removeCategoryFailedTask(messageId);
    return { scheduled: true, exhausted: false, movedToFailed: false, queueFull: false, writeFailed: false, status: 'retry_waiting', attempts: attempts, nextRetryMs: entry.nextRetryMs };
  }

  function requeueCategoryFailedTasks(nowMs, options) {
    var ts = nowMs || Date.now();
    var opts = options || {};
    var maxItems = opts.maxItems || MAX_CATEGORY_RETRY_ITEMS;
    var failedList = getCategoryFailedQueue();
    if (failedList.length === 0) return { requeued: 0, remaining: 0, queueFull: false, writeFailed: false };

    var retryQueue = getCategoryRetryQueue();
    var existingMap = {};
    for (var i = 0; i < retryQueue.length; i++) {
      if (retryQueue[i] && retryQueue[i].messageId) {
        existingMap[retryQueue[i].messageId] = i;
      }
    }

    var requeuedIds = {};
    var requeuedCount = 0;
    var queueFull = false;

    for (var j = 0; j < failedList.length; j++) {
      var item = failedList[j];
      if (!item || !item.messageId || !item.targetCategory) continue;
      if (Object.prototype.hasOwnProperty.call(existingMap, item.messageId)) {
        retryQueue[existingMap[item.messageId]].nextRetryMs = ts;
        retryQueue[existingMap[item.messageId]].attempts = 1;
        requeuedIds[item.messageId] = true;
        requeuedCount++;
        continue;
      }
      if (retryQueue.length >= maxItems) {
        queueFull = true;
        continue;
      }
      existingMap[item.messageId] = retryQueue.length;
      retryQueue.push({
        messageId: item.messageId,
        threadId: item.threadId || '',
        targetCategory: item.targetCategory,
        status: 'retry_waiting',
        attempts: 1,
        nextRetryMs: ts,
        lastError: item.lastError || '',
        updatedAtMs: ts
      });
      requeuedIds[item.messageId] = true;
      requeuedCount++;
    }

    if (requeuedCount > 0) {
      var savedRetryOk = setCategoryRetryQueue(retryQueue);
      if (!savedRetryOk) {
        return { requeued: 0, remaining: failedList.length, queueFull: queueFull, writeFailed: true };
      }
      var kept = failedList.filter(function (f) { return !requeuedIds[f.messageId]; });
      if (kept.length === 0) {
        deleteChunkedJson(KEYS.CATEGORY_FAILED_QUEUE);
      } else {
        writeChunkedJson(KEYS.CATEGORY_FAILED_QUEUE, kept);
      }
      return { requeued: failedList.length - kept.length, remaining: kept.length, queueFull: queueFull, writeFailed: false };
    }
    return { requeued: 0, remaining: failedList.length, queueFull: queueFull, writeFailed: false };
  }

  function removeCategoryRetry(messageId) {
    if (!messageId) return;
    var queue = getCategoryRetryQueue();
    var next = queue.filter(function (item) { return item && item.messageId !== String(messageId); });
    if (next.length !== queue.length) {
      setCategoryRetryQueue(next);
    }
  }

  function getDueCategoryRetries(nowMs) {
    var ts = nowMs || Date.now();
    var queue = getCategoryRetryQueue();
    var due = [];
    for (var i = 0; i < queue.length; i++) {
      if (queue[i] && (queue[i].nextRetryMs || 0) <= ts) {
        due.push(queue[i]);
      }
    }
    return due;
  }

  function hasPendingCategoryRetry(messageId) {
    if (!messageId) return false;
    var queue = getCategoryRetryQueue();
    for (var i = 0; i < queue.length; i++) {
      if (queue[i] && queue[i].messageId === String(messageId)) return true;
    }
    return false;
  }

  // --- Paginated History Category Sync Cursor State ---

  function getCategorySyncState() {
    var state = readChunkedJson(KEYS.CATEGORY_SYNC_STATE, null);
    return (state && typeof state === 'object') ? state : null;
  }

  function setCategorySyncState(state) {
    if (!state || typeof state !== 'object') {
      deleteChunkedJson(KEYS.CATEGORY_SYNC_STATE);
      return null;
    }
    var copy = Object.assign({}, state, { updatedAtMs: Date.now() });
    var persisted = writeChunkedJson(KEYS.CATEGORY_SYNC_STATE, copy);
    copy._persisted = persisted;
    return copy;
  }

  function resetCategorySyncState() {
    deleteChunkedJson(KEYS.CATEGORY_SYNC_STATE);
  }

  // --- Dead-Letter Failed Task Queue (Preserves exhausted tasks for user visibility & recovery) ---

  function getFailedQueue() {
    var list = readChunkedJson(KEYS.FAILED_QUEUE, []);
    return Array.isArray(list) ? list : [];
  }

  function addFailedTask(messageId, errorMessage, attempts, nowMs, options) {
    if (!messageId) return { added: false, queueFull: false, writeFailed: false };
    var ts = nowMs || Date.now();
    var maxItems = (options && options.maxItems) || MAX_FAILED_ITEMS;
    var list = getFailedQueue();
    var existingIdx = -1;
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].messageId === String(messageId)) {
        existingIdx = i;
        break;
      }
    }
    var rec = {
      messageId: String(messageId),
      attempts: attempts || 3,
      lastError: String(errorMessage || '').slice(0, 200),
      failedAtMs: ts
    };
    if (existingIdx >= 0) {
      list[existingIdx] = rec;
    } else {
      if (list.length >= maxItems) {
        return { added: false, queueFull: true, writeFailed: false };
      }
      list.push(rec);
    }
    var ok = writeChunkedJson(KEYS.FAILED_QUEUE, list);
    return { added: ok, queueFull: false, writeFailed: !ok };
  }

  function removeFailedTask(messageId) {
    if (!messageId) return true;
    var list = getFailedQueue();
    var next = list.filter(function (item) { return item && item.messageId !== String(messageId); });
    if (next.length !== list.length) {
      return writeChunkedJson(KEYS.FAILED_QUEUE, next);
    }
    return true;
  }

  function requeueFailedTasks(nowMs, options) {
    var list = getFailedQueue();
    if (list.length === 0) return { requeued: 0, remaining: 0, writeFailed: false };
    var ids = list.map(function (item) { return item.messageId; }).filter(Boolean);
    var res = enqueuePendingMessages(ids, nowMs || Date.now(), options);
    if (res.writeFailed) {
      return { requeued: 0, remaining: list.length, writeFailed: true };
    }
    var persistedSet = {};
    var pIds = Array.isArray(res.persistedIds) ? res.persistedIds : [];
    for (var i = 0; i < pIds.length; i++) {
      persistedSet[pIds[i]] = true;
    }
    var kept = list.filter(function (item) { return !persistedSet[item.messageId]; });
    if (kept.length === 0) {
      deleteChunkedJson(KEYS.FAILED_QUEUE);
    } else {
      writeChunkedJson(KEYS.FAILED_QUEUE, kept);
    }
    return { requeued: list.length - kept.length, remaining: kept.length, writeFailed: false };
  }

  function getFailedTasksSummary() {
    var failedTasks = getFailedQueue();
    var categoryFailedTasks = getCategoryFailedQueue();
    return {
      failedTasks: failedTasks,
      categoryFailedTasks: categoryFailedTasks,
      failedCount: failedTasks.length,
      categoryFailedCount: categoryFailedTasks.length,
      totalFailed: failedTasks.length + categoryFailedTasks.length
    };
  }

  // --- History Expired Compensation Incomplete State ---

  function getHistoryCompensationState() {
    var state = readChunkedJson(KEYS.HISTORY_COMP_STATE, null);
    return (state && typeof state === 'object' && state.active) ? state : null;
  }

  function setHistoryCompensationState(state) {
    if (!state || typeof state !== 'object' || !state.nextPageToken) {
      deleteChunkedJson(KEYS.HISTORY_COMP_STATE);
      return true;
    }
    var copy = Object.assign({}, state, { active: true, updatedAtMs: Date.now() });
    return writeChunkedJson(KEYS.HISTORY_COMP_STATE, copy);
  }

  function clearHistoryCompensationState() {
    deleteChunkedJson(KEYS.HISTORY_COMP_STATE);
  }

  // --- Persisted AI Classification Decision Cache (0-Token recovery if Gmail write/refetch fails) ---

  function getPendingDecisionsMap() {
    var map = readChunkedJson(KEYS.PENDING_DECISIONS, {});
    return (map && typeof map === 'object' && !Array.isArray(map)) ? map : {};
  }

  function sanitizeDecisionForCache(classification) {
    if (!classification || typeof classification !== 'object') return null;
    var cleanReason = String(classification.reason || '');
    if (typeof Security !== 'undefined' && Security.redactSensitiveText) {
      cleanReason = Security.redactSensitiveText(cleanReason, false).text;
    }
    if (typeof AppLogger !== 'undefined' && AppLogger.sanitizeText) {
      cleanReason = AppLogger.sanitizeText(cleanReason, 120);
    } else {
      cleanReason = cleanReason.slice(0, 120);
    }
    return {
      label_ids: Array.isArray(classification.label_ids) ? classification.label_ids.slice() : [],
      gmail_category: classification.gmail_category ? String(classification.gmail_category) : '',
      priority: String(classification.priority || 'normal'),
      requires_action: Boolean(classification.requires_action),
      requires_reply: Boolean(classification.requires_reply),
      requires_attention: Boolean(classification.requires_attention),
      uncertain: Boolean(classification.uncertain),
      forceLabelOnly: Boolean(classification.forceLabelOnly),
      reason: cleanReason
    };
  }

  function savePendingDecision(messageId, aiOutcome, nowMs) {
    if (!messageId || !aiOutcome || !aiOutcome.ok) return;
    var ts = nowMs || Date.now();
    var map = getPendingDecisionsMap();
    map[String(messageId)] = {
      savedAtMs: ts,
      source: aiOutcome.source || 'ai',
      validSchema: aiOutcome.validSchema !== false,
      parseError: aiOutcome.parseError || '',
      unknownLabelIds: Array.isArray(aiOutcome.unknownLabelIds) ? aiOutcome.unknownLabelIds : [],
      classification: sanitizeDecisionForCache(aiOutcome.classification),
      usage: aiOutcome.usage || null,
      usedBackup: Boolean(aiOutcome.usedBackup)
    };
    // Prune expired & cap count
    var keys = Object.keys(map);
    var cutoff = ts - PENDING_DECISION_TTL_MS;
    for (var i = 0; i < keys.length; i++) {
      if ((map[keys[i]].savedAtMs || 0) < cutoff) delete map[keys[i]];
    }
    var remainingKeys = Object.keys(map);
    if (remainingKeys.length > MAX_PENDING_DECISIONS) {
      remainingKeys.sort(function (a, b) { return (map[a].savedAtMs || 0) - (map[b].savedAtMs || 0); });
      for (var j = 0; j < remainingKeys.length - MAX_PENDING_DECISIONS; j++) {
        delete map[remainingKeys[j]];
      }
    }
    return writeChunkedJson(KEYS.PENDING_DECISIONS, map);
  }

  function getPendingDecision(messageId, nowMs) {
    if (!messageId) return null;
    var map = getPendingDecisionsMap();
    var entry = map[String(messageId)];
    if (!entry) return null;
    if (((nowMs || Date.now()) - (entry.savedAtMs || 0)) > PENDING_DECISION_TTL_MS) {
      removePendingDecision(messageId);
      return null;
    }
    return Object.assign({ ok: true, reusedDecision: true }, entry);
  }

  function removePendingDecision(messageId) {
    if (!messageId) return;
    var map = getPendingDecisionsMap();
    if (Object.prototype.hasOwnProperty.call(map, String(messageId))) {
      delete map[String(messageId)];
      writeChunkedJson(KEYS.PENDING_DECISIONS, map);
    }
  }

  // --- Separate Runtime API Health, Stop Flag & Trigger Error State ---

  function getApiHealth() {
    var raw = getProps().getProperty(KEYS.API_HEALTH);
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function setApiHealth(healthObj) {
    if (!healthObj || typeof healthObj !== 'object') {
      getProps().deleteProperty(KEYS.API_HEALTH);
      return;
    }
    getProps().setProperty(KEYS.API_HEALTH, JSON.stringify({
      testedOk: Boolean(healthObj.testedOk),
      lastErrorCode: String(healthObj.lastErrorCode || ''),
      checkedAt: String(healthObj.checkedAt || new Date().toISOString())
    }));
  }

  function setStopRequestedAt(tsMs) {
    if (!tsMs) {
      getProps().deleteProperty(KEYS.STOP_REQUESTED_AT);
    } else {
      getProps().setProperty(KEYS.STOP_REQUESTED_AT, String(tsMs));
    }
  }

  function getStopRequestedAt() {
    return parseInt(getProps().getProperty(KEYS.STOP_REQUESTED_AT) || '0', 10) || 0;
  }

  function setTriggerError(errMsg) {
    if (!errMsg) {
      getProps().deleteProperty(KEYS.TRIGGER_ERROR);
    } else {
      getProps().setProperty(KEYS.TRIGGER_ERROR, JSON.stringify({
        error: String(errMsg).slice(0, 240),
        at: new Date().toISOString()
      }));
    }
  }

  function getTriggerError() {
    var raw = getProps().getProperty(KEYS.TRIGGER_ERROR);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }

  /**
   * Deletes ALL plugin-owned ALK_* keys from the current user's UserProperties.
   * Never touches Gmail emails or Gmail labels.
   */
  function wipeAllPluginProperties() {
    var props = getProps();
    var all = props.getProperties ? props.getProperties() : {};
    var deletedCount = 0;
    for (var k in all) {
      if (Object.prototype.hasOwnProperty.call(all, k) && k.indexOf('ALK_') === 0) {
        props.deleteProperty(k);
        deletedCount++;
      }
    }
    return deletedCount;
  }

  return {
    MAX_PENDING_ITEMS: MAX_PENDING_ITEMS,
    MAX_RETRY_ITEMS: MAX_RETRY_ITEMS,
    MAX_CHUNK_UTF8_BYTES: MAX_CHUNK_UTF8_BYTES,
    STORAGE_SOFT_LIMIT_BYTES: STORAGE_SOFT_LIMIT_BYTES,
    withUserLock: withUserLock,
    utf8ByteLength: utf8ByteLength,
    splitIntoUtf8Chunks: splitIntoUtf8Chunks,
    estimateTotalStorageBytes: estimateTotalStorageBytes,
    checkCriticalStorageHealth: checkCriticalStorageHealth,
    getLastStorageError: getLastStorageError,
    writeChunkedJson: writeChunkedJson,
    readChunkedJson: readChunkedJson,
    readChunkedJsonWithStatus: readChunkedJsonWithStatus,
    deleteChunkedJson: deleteChunkedJson,
    getLastHistoryId: getLastHistoryId,
    setLastHistoryId: setLastHistoryId,
    getHistoryResumeState: getHistoryResumeState,
    setHistoryResumeState: setHistoryResumeState,
    clearHistoryResumeState: clearHistoryResumeState,
    isInitialized: isInitialized,
    markInitialized: markInitialized,
    getInitializedAt: getInitializedAt,
    getLastRunInfo: getLastRunInfo,
    setLastRunInfo: setLastRunInfo,
    isMessageProcessed: isMessageProcessed,
    markMessageProcessed: markMessageProcessed,
    getProcessedMap: getProcessedMap,
    getPendingQueue: getPendingQueue,
    setPendingQueue: setPendingQueue,
    enqueuePendingMessages: enqueuePendingMessages,
    enqueuePendingMessage: enqueuePendingMessage,
    removePendingMessage: removePendingMessage,
    getDuePendingIds: getDuePendingIds,
    getRetryQueue: getRetryQueue,
    setRetryQueue: setRetryQueue,
    scheduleRetry: scheduleRetry,
    removeRetry: removeRetry,
    getDueRetryIds: getDueRetryIds,
    getBatchState: getBatchState,
    setBatchState: setBatchState,
    getDefaultBatchState: getDefaultBatchState,
    getQuotaPausedDate: getQuotaPausedDate,
    setQuotaPausedDate: setQuotaPausedDate,
    getCachedModels: getCachedModels,
    setCachedModels: setCachedModels,
    isCategoryResetDone: isCategoryResetDone,
    markCategoryResetDone: markCategoryResetDone,
    CATEGORY_VERIFICATION_VERSION: CATEGORY_VERIFICATION_VERSION,
    getCategoryRetryQueue: getCategoryRetryQueue,
    setCategoryRetryQueue: setCategoryRetryQueue,
    getCategoryFailedQueue: getCategoryFailedQueue,
    addCategoryFailedTask: addCategoryFailedTask,
    removeCategoryFailedTask: removeCategoryFailedTask,
    requeueCategoryFailedTasks: requeueCategoryFailedTasks,
    scheduleCategoryRetry: scheduleCategoryRetry,
    removeCategoryRetry: removeCategoryRetry,
    getDueCategoryRetries: getDueCategoryRetries,
    hasPendingCategoryRetry: hasPendingCategoryRetry,
    getCategorySyncState: getCategorySyncState,
    setCategorySyncState: setCategorySyncState,
    resetCategorySyncState: resetCategorySyncState,
    getFailedQueue: getFailedQueue,
    addFailedTask: addFailedTask,
    removeFailedTask: removeFailedTask,
    requeueFailedTasks: requeueFailedTasks,
    getFailedTasksSummary: getFailedTasksSummary,
    getHistoryCompensationState: getHistoryCompensationState,
    setHistoryCompensationState: setHistoryCompensationState,
    clearHistoryCompensationState: clearHistoryCompensationState,
    savePendingDecision: savePendingDecision,
    getPendingDecision: getPendingDecision,
    removePendingDecision: removePendingDecision,
    getApiHealth: getApiHealth,
    setApiHealth: setApiHealth,
    setStopRequestedAt: setStopRequestedAt,
    getStopRequestedAt: getStopRequestedAt,
    setTriggerError: setTriggerError,
    getTriggerError: getTriggerError,
    wipeAllPluginProperties: wipeAllPluginProperties
  };
})();
