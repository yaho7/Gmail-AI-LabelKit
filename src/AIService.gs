/**
 * AI LabelKit - AIService.gs
 * Universal OpenAI-Compatible API client (/chat/completions & /models).
 * Security-hardened:
 * - Enforces API Key <-> Host domain binding before sending credentials
 * - Sets followRedirects: false to prevent credential leakage via unverified HTTP redirects
 * - Automatic JSON Mode fallback, error classification, honest token usage tracking
 * - Strictly opt-in Backup API failover only when explicitly authorized by user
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

  function isRedirectStatus(statusCode) {
    return statusCode === 301 || statusCode === 302 || statusCode === 303 || statusCode === 307 || statusCode === 308;
  }

  function classifyFetchException(netErr, fallbackMessage) {
    var rawMsg = netErr && netErr.message ? String(netErr.message) : String(netErr || '');
    if (/whitelist|urlFetchWhitelist|not allowed by manifest/i.test(rawMsg)) {
      return {
        code: 'url_not_whitelisted',
        retryable: false,
        statusCode: 0,
        message: '该 API 域名不在 Marketplace 官方白名单内，请改用内置官方服务商或 GitHub 开源自部署版 / API host is not in the Marketplace whitelist; use a built-in provider or self-host.'
      };
    }
    return {
      code: 'network_error',
      retryable: true,
      statusCode: 0,
      message: fallbackMessage || ('网络请求失败 / Network error: ' + AppLogger.sanitizeText(rawMsg, 120))
    };
  }

  function classifyHttpError(statusCode, bodyText) {
    var safeDetail = AppLogger.sanitizeText(String(bodyText || ''), 180);
    if (isRedirectStatus(statusCode)) {
      return {
        code: 'redirect_blocked',
        retryable: false,
        statusCode: statusCode,
        message: '已阻止未验证的 HTTP 重定向 (HTTP ' + statusCode + ')，请使用服务商最终 HTTPS 端点 / Unverified HTTP redirect blocked.',
        detail: safeDetail
      };
    }
    if (statusCode === 401 || statusCode === 403) {
      return {
        code: 'auth_error',
        retryable: false,
        statusCode: statusCode,
        message: 'API 认证失败，请检查 API Key 权限或余额 (HTTP ' + statusCode + ')',
        detail: safeDetail
      };
    }
    if (statusCode === 404) {
      return {
        code: 'not_found',
        retryable: false,
        statusCode: statusCode,
        message: 'API 路径或 Model ID 不存在 (HTTP 404)',
        detail: safeDetail
      };
    }
    if (statusCode === 429) {
      return {
        code: 'rate_limited',
        retryable: true,
        statusCode: statusCode,
        message: 'API 触发限流，将自动延迟重试 (HTTP 429)',
        detail: safeDetail
      };
    }
    if (statusCode >= 500) {
      return {
        code: 'server_error',
        retryable: true,
        statusCode: statusCode,
        message: 'AI 服务暂时不可用，将自动延迟重试 (HTTP ' + statusCode + ')',
        detail: safeDetail
      };
    }
    return {
      code: 'bad_request',
      retryable: false,
      statusCode: statusCode,
      message: 'API 请求参数错误 (HTTP ' + statusCode + ')',
      detail: safeDetail
    };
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

  function tryParseJsonObject(str) {
    if (!str) return null;
    try {
      var obj = JSON.parse(str);
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
    } catch (e) {
      // Try removing harmless trailing commas before } or ]
      try {
        var cleaned = String(str).replace(/,\s*([}\]])/g, '$1');
        var obj2 = JSON.parse(cleaned);
        if (obj2 && typeof obj2 === 'object' && !Array.isArray(obj2)) return obj2;
      } catch (e2) {
        return null;
      }
    }
    return null;
  }

  function extractJsonFromText(rawText) {
    var text = String(rawText || '').trim();
    if (!text) return null;

    // Strip reasoning/thinking tags emitted by reasoning models (e.g. DeepSeek R1 / Qwen3 / Gemini)
    text = text.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    if (!text) return null;

    var direct = tryParseJsonObject(text);
    if (direct) return direct;

    var fenceMatches = text.match(/```(?:json)?\s*([\s\S]*?)```/gi);
    if (fenceMatches && fenceMatches.length > 0) {
      for (var f = fenceMatches.length - 1; f >= 0; f--) {
        var inner = fenceMatches[f].replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim();
        var fenced = tryParseJsonObject(inner);
        if (fenced) return fenced;
      }
    }

    // Try extracting balanced JSON objects from the end first (in case prose preceded the JSON)
    var lastBrace = text.lastIndexOf('}');
    if (lastBrace !== -1) {
      var searchFrom = lastBrace;
      for (var attempts = 0; attempts < 8; attempts++) {
        var openIdx = text.lastIndexOf('{', searchFrom);
        if (openIdx === -1) break;
        var candidate = tryParseJsonObject(text.slice(openIdx, lastBrace + 1));
        if (candidate) {
          if (Array.isArray(candidate.label_ids) || attempts === 7) return candidate;
          var outerFirst = text.indexOf('{');
          if (outerFirst !== -1 && outerFirst < openIdx) {
            var outerObj = tryParseJsonObject(text.slice(outerFirst, lastBrace + 1));
            if (outerObj) return outerObj;
          }
          return candidate;
        }
        searchFrom = openIdx - 1;
        if (searchFrom < 0) break;
      }
    }
    return null;
  }

  function executeSingleRequest(endpointConfig, apiKey, messages, options) {
    var opts = options || {};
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

    // Domain binding check: prevent leaking stored key to a different provider host
    if (!opts.skipHostBindingCheck) {
      var binding = Security.checkKeyHostBinding(endpointConfig.baseUrl, Boolean(opts.isBackup));
      if (!binding.ok && binding.hostMismatch) {
        return {
          ok: false,
          error: {
            code: 'api_key_host_mismatch',
            retryable: false,
            statusCode: 0,
            message: 'API Base URL 域名已变更，请重新输入并确认 API Key / API host changed; please re-enter API Key to confirm.'
          },
          durationMs: 0
        };
      }
    }

    var body = {
      model: model,
      messages: messages,
      temperature: typeof endpointConfig.temperature === 'number' ? endpointConfig.temperature : 0.1,
      max_tokens: opts.maxTokens || Math.max(endpointConfig.maxTokens || 2048, 2048),
      stream: false
    };

    var useJsonMode = Boolean(endpointConfig.useJsonMode && !opts.disableJsonMode);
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
      followRedirects: false,
      muteHttpExceptions: true
    };

    // Re-check daily token/call budget right before issuing HTTP call (covers retries, JSON-mode fallback, backup failover)
    if (!opts.skipBudgetCheck && typeof UsageManager !== 'undefined' && UsageManager.isDailyTokenBudgetExceeded && UsageManager.isDailyTokenBudgetExceeded()) {
      return {
        ok: false,
        error: {
          code: 'token_budget_exceeded',
          retryable: false,
          statusCode: 0,
          message: '已达到今日 Token 或调用次数预算上限 / Daily token or API call budget reached.'
        },
        durationMs: 0
      };
    }

    var started = Date.now();
    var resp;
    try {
      resp = UrlFetchApp.fetch(url, fetchOpts);
    } catch (netErr) {
      if (typeof UsageManager !== 'undefined' && UsageManager.recordHttpRequest) {
        UsageManager.recordHttpRequest(false);
      }
      return {
        ok: false,
        error: classifyFetchException(netErr),
        durationMs: Date.now() - started
      };
    }

    var statusCode = resp.getResponseCode();
    var respText = resp.getContentText();
    var isHttpOk = statusCode >= 200 && statusCode < 300;
    if (typeof UsageManager !== 'undefined' && UsageManager.recordHttpRequest) {
      UsageManager.recordHttpRequest(isHttpOk);
    }

    if (useJsonMode && isJsonModeUnsupportedError(statusCode, respText)) {
      return executeSingleRequest(endpointConfig, apiKey, messages, Object.assign({}, opts, { disableJsonMode: true }));
    }

    if (!isHttpOk) {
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
    var finishReason = '';
    if (parsed && Array.isArray(parsed.choices) && parsed.choices.length > 0) {
      finishReason = String(parsed.choices[0].finish_reason || '');
      if (parsed.choices[0].message) {
        var rawMsgContent = parsed.choices[0].message.content;
        if (Array.isArray(rawMsgContent)) {
          content = rawMsgContent.map(function (part) {
            return typeof part === 'string' ? part : (part && part.text ? String(part.text) : '');
          }).join('\n');
        } else {
          content = String(rawMsgContent || '');
        }
      }
    }

    var parsedUsage = parseUsage(parsed);
    if (parsedUsage && parsedUsage.source === 'unknown') {
      var payloadChars = (fetchOpts.payload ? fetchOpts.payload.length : 0) + (content ? content.length : 0);
      parsedUsage.estimatedFallbackTokens = (typeof UsageManager !== 'undefined' && UsageManager.estimateTokensForText)
        ? UsageManager.estimateTokensForText(payloadChars, parsed.model || model)
        : Math.max(300, Math.ceil(payloadChars * 0.8) + 250);
    }

    return {
      ok: true,
      statusCode: statusCode,
      content: content,
      finishReason: finishReason,
      usage: parsedUsage,
      usedJsonMode: useJsonMode,
      model: parsed.model || model,
      durationMs: Date.now() - started
    };
  }

  function callChatCompletions(messages, options) {
    var cfg = ConfigManager.getConfig();
    var apiCfg = (options && options.apiConfig) ? options.apiConfig : cfg.api;
    var hasOverrideKey = Boolean(options && options.apiKeyOverride !== undefined);
    var primaryKey = hasOverrideKey ? options.apiKeyOverride : Security.getPrimaryApiKey();

    var primaryResult = executeSingleRequest(
      apiCfg,
      primaryKey,
      messages,
      Object.assign({}, options, { isBackup: false, skipHostBindingCheck: hasOverrideKey })
    );
    if (primaryResult.ok) {
      primaryResult.usedBackup = false;
      ConfigManager.recordApiHealth(true, '');
      return primaryResult;
    }

    // Backup API failover ONLY when explicitly enabled, authorized, consent-host bound, & key-host bound
    var backupHost = cfg.backupApi && cfg.backupApi.baseUrl ? Security.safeExtractHost(cfg.backupApi.baseUrl) : '';
    var backupConsentedHost = cfg.backupApi && cfg.backupApi.consentedHost ? String(cfg.backupApi.consentedHost).trim().toLowerCase() : '';
    var backupConsentValid = Boolean(backupHost && backupConsentedHost && backupConsentedHost === backupHost);
    var allowBackup = !(options && options.noBackup) &&
      cfg.backupApi &&
      cfg.backupApi.enabled === true &&
      cfg.backupApi.authorizedByUser === true &&
      backupConsentValid &&
      cfg.backupApi.baseUrl &&
      cfg.backupApi.model &&
      Security.hasBackupApiKey() &&
      primaryResult.error &&
      primaryResult.error.retryable === true;

    if (allowBackup) {
      var backupResult = executeSingleRequest(
        cfg.backupApi,
        Security.getBackupApiKey(),
        messages,
        Object.assign({}, options, { isBackup: true })
      );
      if (backupResult.ok) {
        backupResult.usedBackup = true;
        ConfigManager.recordApiHealth(true, '');
        return backupResult;
      }
      // Preserve BOTH primary & backup failure details so backup key/model/quota issues are never hidden!
      primaryResult.backupError = backupResult.error || { code: 'backup_api_error', message: 'Backup API failed' };
      if (primaryResult.error && backupResult.error && backupResult.error.message) {
        primaryResult.error = Object.assign({}, primaryResult.error, {
          backupCode: backupResult.error.code || 'backup_api_error',
          message: primaryResult.error.message + ' | 备用 API 失败 / Backup failed: ' + backupResult.error.message
        });
      }
    }

    ConfigManager.recordApiHealth(false, primaryResult.error ? primaryResult.error.code : 'api_error');
    primaryResult.usedBackup = false;
    return primaryResult;
  }

  function testConnection(overrideParams) {
    var cfg = ConfigManager.getConfig();
    var targetApi = Object.assign({}, cfg.api, overrideParams || {});
    var hasExplicitKey = Boolean(overrideParams && overrideParams.apiKey);
    var isBackup = Boolean(overrideParams && overrideParams.useBackup);
    var key = hasExplicitKey
      ? overrideParams.apiKey
      : (isBackup ? Security.getBackupApiKey() : Security.getPrimaryApiKey());

    var testMessages = [
      { role: 'system', content: 'Respond with valid JSON only: {"status":"ok"}' },
      { role: 'user', content: 'ping' }
    ];

    var result = executeSingleRequest(targetApi, key, testMessages, {
      maxTokens: 256,
      isBackup: isBackup,
      skipHostBindingCheck: hasExplicitKey,
      skipBudgetCheck: true
    });
    if (!result.ok) {
      if (!isBackup) {
        ConfigManager.recordApiHealth(false, result.error ? result.error.code : 'api_error');
      }
      return {
        ok: false,
        code: result.error.code,
        statusCode: result.error.statusCode,
        message: result.error.message,
        durationMs: result.durationMs
      };
    }

    // Strict verification: HTTP 200 with empty content or non-JSON garbage must NOT pass connection test!
    var trimmedContent = String(result.content || '').trim();
    var parsedTestObj = extractJsonFromText(trimmedContent);
    if (!trimmedContent || !parsedTestObj) {
      var badOutputMsg = !trimmedContent
        ? 'API 返回 HTTP 200 但模型输出为空，请检查模型名称或配额 / HTTP 200 but empty model output.'
        : 'API 返回 HTTP 200 但未输出有效 JSON，请检查接口兼容性 / HTTP 200 but non-JSON model output.';
      if (!isBackup) {
        ConfigManager.recordApiHealth(false, 'invalid_test_output');
      }
      return {
        ok: false,
        code: 'invalid_test_output',
        statusCode: result.statusCode || 200,
        message: badOutputMsg,
        durationMs: result.durationMs
      };
    }

    if (!isBackup) {
      ConfigManager.recordApiHealth(true, '');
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
    var hasExplicitKey = Boolean(overrideParams && overrideParams.apiKey);
    var isBackup = Boolean(overrideParams && overrideParams.useBackup);
    var key = hasExplicitKey
      ? overrideParams.apiKey
      : (isBackup ? Security.getBackupApiKey() : Security.getPrimaryApiKey());

    var url;
    try {
      url = buildModelsUrl(baseUrl);
    } catch (urlErr) {
      return { ok: false, unsupported: false, models: [], message: urlErr.message };
    }

    if (!key) {
      return { ok: false, unsupported: false, models: [], message: '请先填写并保存 API Key / Please configure API Key first.' };
    }

    if (!hasExplicitKey) {
      var binding = Security.checkKeyHostBinding(baseUrl, isBackup);
      if (!binding.ok && binding.hostMismatch) {
        return {
          ok: false,
          unsupported: false,
          models: [],
          code: 'api_key_host_mismatch',
          message: 'API Base URL 域名已变更，请重新输入 API Key 后再获取模型列表 / API host changed; re-enter API Key first.'
        };
      }
    }

    var resp;
    try {
      resp = UrlFetchApp.fetch(url, {
        method: 'get',
        headers: { Authorization: 'Bearer ' + key },
        followRedirects: false,
        muteHttpExceptions: true
      });
    } catch (netErr) {
      var fetchErr = classifyFetchException(netErr, '获取模型列表网络异常 / Network error fetching models.');
      return {
        ok: false,
        unsupported: false,
        models: [],
        code: fetchErr.code,
        message: fetchErr.message
      };
    }

    var code = resp.getResponseCode();
    if (isRedirectStatus(code)) {
      return {
        ok: false,
        unsupported: false,
        models: [],
        code: 'redirect_blocked',
        message: '已阻止未验证的 HTTP 重定向 (HTTP ' + code + ')。'
      };
    }
    if (code === 404 || code === 405 || code === 501) {
      return {
        ok: false,
        unsupported: true,
        models: [],
        message: '该接口不支持模型列表，请手动输入 Model ID / Endpoint does not support /models; enter Model ID manually.'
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
