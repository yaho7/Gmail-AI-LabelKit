/**
 * AI LabelKit - StateManager.gs
 * Chunked UserProperties storage respecting Google Apps Script limits
 * (9 KB per property value, 500 KB total per property store), plus:
 * - History API pagination resume state (cursor only advances after persistence)
 * - Backpressure-safe pending & retry queues (never silently drops emails)
 * - Dedup store, batch queue state, and full user-data wipe
 */

var StateManager = (function () {
  var CHUNK_SIZE = 7000; // Safe margin under 9 KB UTF-8 limit
  var MAX_PROCESSED_IDS = 1200;
  var PROCESSED_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
  var MAX_PENDING_ITEMS = 500;
  var MAX_RETRY_ITEMS = 200;

  var KEYS = {
    LAST_HISTORY_ID: 'ALK_STATE_LAST_HISTORY_ID',
    HISTORY_RESUME: 'ALK_STATE_HISTORY_RESUME',
    INITIALIZED: 'ALK_STATE_INITIALIZED',
    INITIALIZED_AT: 'ALK_STATE_INITIALIZED_AT',
    LAST_RUN: 'ALK_STATE_LAST_RUN',
    PROCESSED_IDS: 'ALK_STATE_PROCESSED_IDS',
    PENDING_QUEUE: 'ALK_STATE_PENDING_QUEUE',
    RETRY_QUEUE: 'ALK_STATE_RETRY_QUEUE',
    BATCH_STATE: 'ALK_STATE_BATCH_STATE',
    QUOTA_PAUSED_DATE: 'ALK_STATE_QUOTA_PAUSED_DATE',
    CACHED_MODELS: 'ALK_STATE_CACHED_MODELS',
    CATEGORY_RESET_IDS: 'ALK_STATE_CATEGORY_RESET_IDS'
  };

  function getProps() {
    return PropertiesService.getUserProperties();
  }

  function writeChunkedJson(baseKey, data) {
    var props = getProps();
    var serialized = JSON.stringify(data);
    var totalChunks = Math.max(1, Math.ceil(serialized.length / CHUNK_SIZE));
    var oldCount = parseInt(props.getProperty(baseKey + '__N') || '0', 10);

    var toSet = {};
    toSet[baseKey + '__N'] = String(totalChunks);
    for (var i = 0; i < totalChunks; i++) {
      toSet[baseKey + '__' + i] = serialized.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
    }
    props.setProperties(toSet, false);

    for (var j = totalChunks; j < oldCount; j++) {
      props.deleteProperty(baseKey + '__' + j);
    }
  }

  function readChunkedJson(baseKey, fallback) {
    var props = getProps();
    var countRaw = props.getProperty(baseKey + '__N');
    if (!countRaw) return fallback;
    var totalChunks = parseInt(countRaw, 10);
    if (!totalChunks || totalChunks < 1) return fallback;

    var parts = [];
    for (var i = 0; i < totalChunks; i++) {
      var chunk = props.getProperty(baseKey + '__' + i);
      if (chunk === null || chunk === undefined) return fallback;
      parts.push(chunk);
    }
    try {
      return JSON.parse(parts.join(''));
    } catch (e) {
      return fallback;
    }
  }

  function deleteChunkedJson(baseKey) {
    var props = getProps();
    var oldCount = parseInt(props.getProperty(baseKey + '__N') || '0', 10);
    props.deleteProperty(baseKey + '__N');
    for (var i = 0; i < oldCount; i++) {
      props.deleteProperty(baseKey + '__' + i);
    }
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
    writeChunkedJson(KEYS.PENDING_QUEUE, safe);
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
    var ts = firstSeenMs || Date.now();

    for (var j = 0; j < ids.length; j++) {
      var mid = String(ids[j] || '').trim();
      if (!mid) continue;
      if (Object.prototype.hasOwnProperty.call(existing, mid)) {
        if (notBeforeMs > 0) {
          queue[existing[mid]].notBeforeMs = Math.max(queue[existing[mid]].notBeforeMs || 0, notBeforeMs);
        }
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
    }

    if (addedCount > 0 || notBeforeMs > 0) {
      setPendingQueue(queue);
    }

    return {
      allPersisted: overflowCount === 0,
      addedCount: addedCount,
      overflowCount: overflowCount,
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
    writeChunkedJson(KEYS.RETRY_QUEUE, safe);
  }

  function scheduleRetry(messageId, errorMessage, nowMs, options) {
    var ts = nowMs || Date.now();
    var maxItems = (options && options.maxItems) || MAX_RETRY_ITEMS;
    var customDelayMs = (options && options.delayMs) || 0;
    var queue = getRetryQueue();
    var maxAttempts = 3;
    var backoffMs = [5 * 60 * 1000, 30 * 60 * 1000, 60 * 60 * 1000];

    for (var i = 0; i < queue.length; i++) {
      if (queue[i].messageId === messageId) {
        var nextAttempts = (queue[i].attempts || 1) + 1;
        if (nextAttempts > maxAttempts) {
          queue.splice(i, 1);
          setRetryQueue(queue);
          return { scheduled: false, exhausted: true, queueFull: false, attempts: nextAttempts - 1 };
        }
        queue[i].attempts = nextAttempts;
        queue[i].nextRetryMs = ts + (customDelayMs || backoffMs[Math.min(nextAttempts - 1, backoffMs.length - 1)]);
        queue[i].lastError = String(errorMessage || '').slice(0, 200);
        setRetryQueue(queue);
        return { scheduled: true, exhausted: false, queueFull: false, attempts: nextAttempts };
      }
    }

    if (queue.length >= maxItems) {
      // Do NOT silently drop older retry items; signal backpressure so caller keeps it in pendingQueue
      return { scheduled: false, exhausted: false, queueFull: true, attempts: 0 };
    }

    queue.push({
      messageId: messageId,
      attempts: 1,
      nextRetryMs: ts + (customDelayMs || backoffMs[0]),
      lastError: String(errorMessage || '').slice(0, 200)
    });
    setRetryQueue(queue);
    return { scheduled: true, exhausted: false, queueFull: false, attempts: 1 };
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
    writeChunkedJson(KEYS.BATCH_STATE, merged);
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

  function isCategoryResetDone(messageId) {
    if (!messageId) return false;
    var map = readChunkedJson(KEYS.CATEGORY_RESET_IDS, {});
    return Boolean(map && map[String(messageId)]);
  }

  function markCategoryResetDone(messageId) {
    if (!messageId) return;
    var map = readChunkedJson(KEYS.CATEGORY_RESET_IDS, {});
    if (!map || typeof map !== 'object') map = {};
    map[String(messageId)] = Date.now();
    var keys = Object.keys(map);
    if (keys.length > 500) {
      keys.sort(function (a, b) { return (map[a] || 0) - (map[b] || 0); });
      var trimCount = keys.length - 400;
      for (var i = 0; i < trimCount; i++) {
        delete map[keys[i]];
      }
    }
    writeChunkedJson(KEYS.CATEGORY_RESET_IDS, map);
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
    writeChunkedJson: writeChunkedJson,
    readChunkedJson: readChunkedJson,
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
    wipeAllPluginProperties: wipeAllPluginProperties
  };
})();
