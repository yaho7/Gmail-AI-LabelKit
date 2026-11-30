/**
 * AI LabelKit - StateManager.gs
 * Chunked UserProperties storage respecting Google Apps Script limits
 * (9 KB per property value, 500 KB total per property store), plus dedup,
 * pending buffer queue, retry queue, and batch job state.
 */

var StateManager = (function () {
  var CHUNK_SIZE = 7000; // Safe margin under 9 KB UTF-8 limit
  var MAX_PROCESSED_IDS = 1200;
  var PROCESSED_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
  var MAX_PENDING_ITEMS = 200;
  var MAX_RETRY_ITEMS = 100;

  var KEYS = {
    LAST_HISTORY_ID: 'ALK_STATE_LAST_HISTORY_ID',
    INITIALIZED: 'ALK_STATE_INITIALIZED',
    INITIALIZED_AT: 'ALK_STATE_INITIALIZED_AT',
    LAST_RUN: 'ALK_STATE_LAST_RUN',
    PROCESSED_IDS: 'ALK_STATE_PROCESSED_IDS',
    PENDING_QUEUE: 'ALK_STATE_PENDING_QUEUE',
    RETRY_QUEUE: 'ALK_STATE_RETRY_QUEUE',
    BATCH_STATE: 'ALK_STATE_BATCH_STATE',
    QUOTA_PAUSED_DATE: 'ALK_STATE_QUOTA_PAUSED_DATE',
    CACHED_MODELS: 'ALK_STATE_CACHED_MODELS'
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

  function getLastHistoryId() {
    return getProps().getProperty(KEYS.LAST_HISTORY_ID) || '';
  }

  function setLastHistoryId(historyId) {
    if (historyId) {
      getProps().setProperty(KEYS.LAST_HISTORY_ID, String(historyId));
    }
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

  // --- Pending Buffer Queue (60s native-filter buffer) ---

  function getPendingQueue() {
    var list = readChunkedJson(KEYS.PENDING_QUEUE, []);
    return Array.isArray(list) ? list : [];
  }

  function setPendingQueue(list) {
    var safe = Array.isArray(list) ? list.slice(-MAX_PENDING_ITEMS) : [];
    writeChunkedJson(KEYS.PENDING_QUEUE, safe);
  }

  function enqueuePendingMessage(messageId, firstSeenMs) {
    if (!messageId) return;
    var queue = getPendingQueue();
    for (var i = 0; i < queue.length; i++) {
      if (queue[i].messageId === messageId) return;
    }
    queue.push({ messageId: messageId, firstSeenMs: firstSeenMs || Date.now() });
    setPendingQueue(queue);
  }

  function removePendingMessage(messageId) {
    var queue = getPendingQueue();
    var next = queue.filter(function (item) { return item.messageId !== messageId; });
    if (next.length !== queue.length) {
      setPendingQueue(next);
    }
  }

  // --- Retry Queue (transient API failure retry) ---

  function getRetryQueue() {
    var list = readChunkedJson(KEYS.RETRY_QUEUE, []);
    return Array.isArray(list) ? list : [];
  }

  function setRetryQueue(list) {
    var safe = Array.isArray(list) ? list.slice(-MAX_RETRY_ITEMS) : [];
    writeChunkedJson(KEYS.RETRY_QUEUE, safe);
  }

  function scheduleRetry(messageId, errorMessage, nowMs) {
    var ts = nowMs || Date.now();
    var queue = getRetryQueue();
    var maxAttempts = 3;
    var backoffMs = [5 * 60 * 1000, 30 * 60 * 1000, 60 * 60 * 1000];

    for (var i = 0; i < queue.length; i++) {
      if (queue[i].messageId === messageId) {
        var nextAttempts = (queue[i].attempts || 1) + 1;
        if (nextAttempts > maxAttempts) {
          queue.splice(i, 1);
          setRetryQueue(queue);
          return { scheduled: false, exhausted: true, attempts: nextAttempts - 1 };
        }
        queue[i].attempts = nextAttempts;
        queue[i].nextRetryMs = ts + backoffMs[Math.min(nextAttempts - 1, backoffMs.length - 1)];
        queue[i].lastError = String(errorMessage || '').slice(0, 200);
        setRetryQueue(queue);
        return { scheduled: true, exhausted: false, attempts: nextAttempts };
      }
    }

    queue.push({
      messageId: messageId,
      attempts: 1,
      nextRetryMs: ts + backoffMs[0],
      lastError: String(errorMessage || '').slice(0, 200)
    });
    setRetryQueue(queue);
    return { scheduled: true, exhausted: false, attempts: 1 };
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

  // --- Historical Batch Processing State ---

  function getDefaultBatchState() {
    return {
      status: 'idle', // idle | running | paused | completed | error
      query: '',
      timeRange: '7d',
      labelFilter: '',
      maxCount: 30,
      batchSize: 10,
      dryRun: true,
      processed: 0,
      classified: 0,
      skipped: 0,
      errors: 0,
      estimatedTotal: 0,
      nextPageToken: '',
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
    return Object.assign(getDefaultBatchState(), saved);
  }

  function setBatchState(state) {
    var merged = Object.assign(getDefaultBatchState(), state || {});
    merged.updatedAt = new Date().toISOString();
    if (Array.isArray(merged.failedIds) && merged.failedIds.length > 100) {
      merged.failedIds = merged.failedIds.slice(-100);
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

  return {
    writeChunkedJson: writeChunkedJson,
    readChunkedJson: readChunkedJson,
    deleteChunkedJson: deleteChunkedJson,
    getLastHistoryId: getLastHistoryId,
    setLastHistoryId: setLastHistoryId,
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
    enqueuePendingMessage: enqueuePendingMessage,
    removePendingMessage: removePendingMessage,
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
    setCachedModels: setCachedModels
  };
})();
