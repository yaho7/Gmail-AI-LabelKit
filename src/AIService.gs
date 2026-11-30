/**
 * AI LabelKit - AIService.gs
 * Universal OpenAI-Compatible API client (/chat/completions & /models).
 * Provider-agnostic, non-streaming, JSON Mode fallback, error classification,
 * honest token usage reporting, and strictly opt-in Backup API support.
 */

var AIService = (function () {
  function normalizeBaseUrl(rawUrl) {
    var url = Security.assertHttpsUrl(rawUrl);
    url = url.replace(/\/+$/, '');
    url = url.replace(/\/chat\/completions$/i, '');
    url = url.replace(/\/models$/i, '');
    url = url.replace(/\/+$/, '');
    return url;
  }

  function buildChatCompletionsUrl(baseUrl) {
    return normalizeBaseUrl(baseUrl) + '/chat/completions';
  }

  function buildModelsUrl(baseUrl) {
    return normalizeBaseUrl(baseUrl) + '/models';
  }

  function classifyHttpError(statusCode, bodyText) {
    var snippet = String(bodyText || '').slice(0, 220);
    if (statusCode === 401 || statusCode === 403) {
      return { code: 'auth_error', retryable: false, statusCode: statusCode, message: 'API 认证失败 (HTTP ' + statusCode + '): ' + snippet };
    }
    if (statusCode === 404) {
      return { code: 'not_found', retryable: false, statusCode: statusCode, message: '接口路径或模型不存在 (HTTP 404): ' + snippet };
    }
    if (statusCode === 429) {
      return { code: 'rate_limited', retryable: true, statusCode: statusCode, message: 'API 触发限流 (HTTP 429): ' + snippet };
    }
    if (statusCode >= 500) {
      return { code: 'server_error', retryable: true, statusCode: statusCode, message: 'API 服务端异常 (HTTP ' + statusCode + '): ' + snippet };
    }
    return { code: 'bad_request', retryable: false, statusCode: statusCode, message: 'API 请求失败 (HTTP ' + statusCode + '): ' + snippet };
  }

  function isJsonModeUnsupportedError(statusCode, bodyText) {
    if (statusCode !== 400 && statusCode !== 422) return false;
    var s = String(bodyText || '').toLowerCase();
    return s.indexOf('response_format') !== -1 ||
      s.indexOf('json_object') !== -1 ||
      s.indexOf('json mode') !== -1;
  }

  function parseUsage(jsonResp) {
    var u = jsonResp && jsonResp.usage;
    if (u && (typeof u.prompt_tokens === 'number' || typeof u.completion_tokens === 'number' || typeof u.total_tokens === 'number')) {
      var promptTokens = typeof u.prompt_tokens === 'number' ? u.prompt_tokens : 0;
      var completionTokens = typeof u.completion_tokens === 'number' ? u.completion_tokens : 0;
      var totalTokens = typeof u.total_tokens === 'number' ? u.total_tokens : (promptTokens + completionTokens);
      return {
        source: 'exact',
        promptTokens: promptTokens,
        completionTokens: completionTokens,
        totalTokens: totalTokens
      };
    }
    return {
      source: 'unknown',
      promptTokens: null,
      completionTokens: null,
      totalTokens: null
    };
  }

  function extractJsonFromText(rawText) {
    var text = String(rawText || '').trim();
    if (!text) return null;

    try {
      var direct = JSON.parse(text);
      if (direct && typeof direct === 'object' && !Array.isArray(direct)) return direct;
    } catch (e) {
      // fall through
    }

    var fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenceMatch && fenceMatch[1]) {
      try {
        var fenced = JSON.parse(fenceMatch[1].trim());
        if (fenced && typeof fenced === 'object' && !Array.isArray(fenced)) return fenced;
      } catch (e2) {
        // fall through
      }
    }

    var firstBrace = text.indexOf('{');
    var lastBrace = text.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        var sliced = JSON.parse(text.slice(firstBrace, lastBrace + 1));
        if (sliced && typeof sliced === 'object' && !Array.isArray(sliced)) return sliced;
      } catch (e3) {
        return null;
      }
    }
    return null;
  }

  function executeSingleRequest(endpointConfig, apiKey, messages, options) {
    var url;
    try {
      url = buildChatCompletionsUrl(endpointConfig.baseUrl);
    } catch (urlErr) {
      return {
        ok: false,
        error: { code: 'invalid_url', retryable: false, statusCode: 0, message: urlErr.message },
        durationMs: 0
      };
    }

    var model = String(endpointConfig.model || '').trim();
    if (!model) {
      return {
        ok: false,
        error: { code: 'missing_model', retryable: false, statusCode: 0, message: 'Model ID 不能为空 / Model ID is required.' },
        durationMs: 0
      };
    }
    if (!apiKey) {
      return {
        ok: false,
        error: { code: 'missing_api_key', retryable: false, statusCode: 0, message: 'API Key 未配置 / API Key is not configured.' },
        durationMs: 0
      };
    }

    var body = {
      model: model,
      messages: messages,
      temperature: typeof endpointConfig.temperature === 'number' ? endpointConfig.temperature : 0.1,
      max_tokens: (options && options.maxTokens) || endpointConfig.maxTokens || 300,
      stream: false
    };

    var useJsonMode = Boolean(endpointConfig.useJsonMode && !(options && options.disableJsonMode));
    if (useJsonMode) {
      body.response_format = { type: 'json_object' };
    }

    var fetchOpts = {
      method: 'post',
      contentType: 'application/json',
      headers: {
        Authorization: 'Bearer ' + apiKey
      },
      payload: JSON.stringify(body),
      muteHttpExceptions: true
    };

    var started = Date.now();
    var resp;
    try {
      resp = UrlFetchApp.fetch(url, fetchOpts);
    } catch (netErr) {
      return {
        ok: false,
        error: {
          code: 'network_error',
          retryable: true,
          statusCode: 0,
          message: '网络请求失败: ' + String(netErr && netErr.message ? netErr.message : netErr)
        },
        durationMs: Date.now() - started
      };
    }

    var statusCode = resp.getResponseCode();
    var respText = resp.getContentText();

    if (useJsonMode && isJsonModeUnsupportedError(statusCode, respText)) {
      return executeSingleRequest(endpointConfig, apiKey, messages, Object.assign({}, options, { disableJsonMode: true }));
    }

    if (statusCode < 200 || statusCode >= 300) {
      return {
        ok: false,
        error: classifyHttpError(statusCode, respText),
        durationMs: Date.now() - started
      };
    }

    var parsed;
    try {
      parsed = JSON.parse(respText);
    } catch (parseErr) {
      return {
        ok: false,
        error: { code: 'invalid_response', retryable: false, statusCode: statusCode, message: 'API 返回非合法 JSON 响应' },
        durationMs: Date.now() - started
      };
    }

    var content = '';
    if (parsed && Array.isArray(parsed.choices) && parsed.choices.length > 0 && parsed.choices[0].message) {
      content = String(parsed.choices[0].message.content || '');
    }

    return {
      ok: true,
      statusCode: statusCode,
      content: content,
      usage: parseUsage(parsed),
      usedJsonMode: useJsonMode,
      model: parsed.model || model,
      durationMs: Date.now() - started
    };
  }

  function callChatCompletions(messages, options) {
    var cfg = ConfigManager.getConfig();
    var apiCfg = (options && options.apiConfig) ? options.apiConfig : cfg.api;
    var primaryKey = (options && options.apiKeyOverride !== undefined)
      ? options.apiKeyOverride
      : Security.getPrimaryApiKey();

    var primaryResult = executeSingleRequest(apiCfg, primaryKey, messages, options);
    if (primaryResult.ok) {
      primaryResult.usedBackup = false;
      return primaryResult;
    }

    // Strictly opt-in Backup API failover only when explicitly enabled & authorized by user
    var allowBackup = !(options && options.noBackup) &&
      cfg.backupApi &&
      cfg.backupApi.enabled === true &&
      cfg.backupApi.authorizedByUser === true &&
      cfg.backupApi.baseUrl &&
      cfg.backupApi.model &&
      Security.hasBackupApiKey() &&
      primaryResult.error &&
      primaryResult.error.retryable === true;

    if (allowBackup) {
      var backupResult = executeSingleRequest(cfg.backupApi, Security.getBackupApiKey(), messages, options);
      if (backupResult.ok) {
        backupResult.usedBackup = true;
        return backupResult;
      }
    }

    primaryResult.usedBackup = false;
    return primaryResult;
  }

  function testConnection(overrideParams) {
    var cfg = ConfigManager.getConfig();
    var targetApi = Object.assign({}, cfg.api, overrideParams || {});
    var key = (overrideParams && overrideParams.apiKey)
      ? overrideParams.apiKey
      : ((overrideParams && overrideParams.useBackup)
        ? Security.getBackupApiKey()
        : Security.getPrimaryApiKey());

    var testMessages = [
      { role: 'system', content: 'Respond with valid JSON only: {"status":"ok"}' },
      { role: 'user', content: 'ping' }
    ];

    var result = executeSingleRequest(targetApi, key, testMessages, { maxTokens: 32 });
    if (!result.ok) {
      return {
        ok: false,
        code: result.error.code,
        statusCode: result.error.statusCode,
        message: result.error.message,
        durationMs: result.durationMs
      };
    }

    return {
      ok: true,
      model: result.model,
      usedJsonMode: result.usedJsonMode,
      usage: result.usage,
      durationMs: result.durationMs,
      message: '连接成功 / Connection OK (' + result.durationMs + 'ms)'
    };
  }

  function fetchModels(overrideParams) {
    var cfg = ConfigManager.getConfig();
    var baseUrl = (overrideParams && overrideParams.baseUrl) ? overrideParams.baseUrl : cfg.api.baseUrl;
    var key = (overrideParams && overrideParams.apiKey)
      ? overrideParams.apiKey
      : ((overrideParams && overrideParams.useBackup)
        ? Security.getBackupApiKey()
        : Security.getPrimaryApiKey());

    var url;
    try {
      url = buildModelsUrl(baseUrl);
    } catch (urlErr) {
      return { ok: false, unsupported: false, models: [], message: urlErr.message };
    }

    if (!key) {
      return { ok: false, unsupported: false, models: [], message: '请先填写并保存 API Key / Please configure API Key first.' };
    }

    var resp;
    try {
      resp = UrlFetchApp.fetch(url, {
        method: 'get',
        headers: { Authorization: 'Bearer ' + key },
        muteHttpExceptions: true
      });
    } catch (netErr) {
      return {
        ok: false,
        unsupported: false,
        models: [],
        message: '获取模型列表网络异常: ' + String(netErr && netErr.message ? netErr.message : netErr)
      };
    }

    var code = resp.getResponseCode();
    if (code === 404 || code === 405 || code === 501) {
      return {
        ok: false,
        unsupported: true,
        models: [],
        message: '该接口不支持 /models 列表，请手动输入 Model ID / Endpoint does not support /models; enter Model ID manually.'
      };
    }

    if (code < 200 || code >= 300) {
      var err = classifyHttpError(code, resp.getContentText());
      return { ok: false, unsupported: false, models: [], message: err.message };
    }

    try {
      var parsed = JSON.parse(resp.getContentText());
      var items = Array.isArray(parsed.data) ? parsed.data : (Array.isArray(parsed.models) ? parsed.models : []);
      var ids = items
        .map(function (m) { return typeof m === 'string' ? m : (m && (m.id || m.name) ? String(m.id || m.name) : ''); })
        .filter(function (id) { return id.length > 0; })
        .sort();
      StateManager.setCachedModels(ids);
      return {
        ok: true,
        unsupported: false,
        models: ids.slice(0, 60),
        totalCount: ids.length,
        message: '获取到 ' + ids.length + ' 个模型 / Found ' + ids.length + ' models'
      };
    } catch (e) {
      return {
        ok: false,
        unsupported: true,
        models: [],
        message: '模型列表响应格式不兼容，请手动输入 Model ID。'
      };
    }
  }

  return {
    normalizeBaseUrl: normalizeBaseUrl,
    buildChatCompletionsUrl: buildChatCompletionsUrl,
    buildModelsUrl: buildModelsUrl,
    extractJsonFromText: extractJsonFromText,
    callChatCompletions: callChatCompletions,
    testConnection: testConnection,
    fetchModels: fetchModels
  };
})();
