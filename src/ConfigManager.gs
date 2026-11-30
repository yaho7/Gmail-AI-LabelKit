/**
 * AI LabelKit - ConfigManager.gs
 * Configuration management, provider presets, validation, and safe export/import.
 * Single-project Google Workspace Add-on edition:
 * - Hourly background trigger (everyHours: 1, 2, 4, 6, 12, 24; default 1 hour)
 * - API keys are stored separately via Security.gs and NEVER included in config or exports
 */

var ConfigManager = (function () {
  var CONFIG_KEY = 'ALK_CONFIG_V1';
  // Google Workspace Add-on installable time-driven trigger minimum interval is 1 hour
  var ALLOWED_INTERVAL_HOURS = [1, 2, 4, 6, 12, 24];
  var ALLOWED_MODES = ['existing', 'default', 'hybrid'];
  var ALLOWED_NAMING_STYLES = ['zh', 'en', 'bilingual'];
  var ALLOWED_AUTOMATION_LEVELS = ['label_only', 'silent_read', 'auto_archive'];

  var PROVIDER_PRESETS = [
    {
      id: 'openai',
      name: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      defaultModel: 'gpt-4o-mini',
      useJsonMode: true
    },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      defaultModel: 'deepseek-chat',
      useJsonMode: true
    },
    {
      id: 'gemini',
      name: 'Google Gemini (OpenAI Compatible)',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      defaultModel: 'gemini-2.5-flash',
      useJsonMode: true
    },
    {
      id: 'openrouter',
      name: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      defaultModel: 'openai/gpt-4o-mini',
      useJsonMode: true
    },
    {
      id: 'siliconflow',
      name: 'SiliconFlow (硅基流动)',
      baseUrl: 'https://api.siliconflow.cn/v1',
      defaultModel: 'Qwen/Qwen2.5-7B-Instruct',
      useJsonMode: true
    },
    {
      id: 'dashscope',
      name: '阿里云百炼 (DashScope)',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      defaultModel: 'qwen-plus',
      useJsonMode: true
    },
    {
      id: 'groq',
      name: 'Groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      defaultModel: 'llama-3.3-70b-versatile',
      useJsonMode: true
    },
    {
      id: 'newapi',
      name: 'New API / One API',
      baseUrl: 'https://your-gateway.example.com/v1',
      defaultModel: 'gpt-4o-mini',
      useJsonMode: true
    },
    {
      id: 'ollama',
      name: 'Ollama (HTTPS Public Gateway)',
      baseUrl: 'https://your-ollama-host.example.com/v1',
      defaultModel: 'qwen2.5:7b',
      useJsonMode: false
    },
    {
      id: 'custom',
      name: 'Custom OpenAI-Compatible API',
      baseUrl: '',
      defaultModel: '',
      useJsonMode: false
    }
  ];

  function getPresetById(id) {
    for (var i = 0; i < PROVIDER_PRESETS.length; i++) {
      if (PROVIDER_PRESETS[i].id === id) return PROVIDER_PRESETS[i];
    }
    return null;
  }

  function getDefaultConfig() {
    return {
      version: '0.2.0',
      language: 'zh-CN',
      enabled: false,
      checkIntervalHours: 1, // Default: every 1 hour (Google Workspace Add-on native trigger minimum)
      bufferSeconds: 60,
      labelMode: 'hybrid',
      labelNamingStyle: 'zh',
      allowMultiLabel: true,
      nativeFilterFirst: true,
      skipAlreadyLabeled: true,
      skipArchived: true,
      skipRead: false,
      maxBodyChars: 3000,
      maxMessagesPerRun: 20,
      maxCompensationMessages: 30,
      shortReplyContextEnabled: false,
      addNeedsReviewLabel: false,
      needsReviewLabelName: 'AI/NeedsReview',
      skipLabelName: 'AI/Skip',
      dryRun: false,
      sensitiveEmailExclusion: true,
      sensitiveLocalClassify: true,
      dailyTokenBudget: 0,
      dailyRuntimeLimitSeconds: 4500, // 75 min safe ceiling for consumer Gmail 90 min/day quota
      autoDowngradeOnQuota: true,
      logRetentionDays: 14,
      logMaxEntries: 150,
      customPrompt: '',
      excludedSenders: [],
      excludedLabelIds: [],
      statusLabelIds: [],
      api: {
        provider: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        useJsonMode: true,
        maxTokens: 300,
        temperature: 0.1
      },
      aiDataConsent: {
        accepted: false,
        acceptedAt: '',
        consentedHost: ''
      },
      apiHealth: {
        testedOk: false,
        lastErrorCode: '',
        checkedAt: ''
      },
      backupApi: {
        enabled: false,
        authorizedByUser: false,
        provider: 'custom',
        baseUrl: '',
        model: '',
        useJsonMode: false
      },
      labels: []
    };
  }

  function getConfig() {
    var saved = StateManager.readChunkedJson(CONFIG_KEY, null);
    var defaults = getDefaultConfig();
    if (!saved || typeof saved !== 'object') {
      return defaults;
    }
    var merged = Object.assign({}, defaults, saved);
    merged.api = Object.assign({}, defaults.api, saved.api || {});
    merged.aiDataConsent = Object.assign({}, defaults.aiDataConsent, saved.aiDataConsent || {});
    merged.apiHealth = Object.assign({}, defaults.apiHealth, saved.apiHealth || {});
    merged.backupApi = Object.assign({}, defaults.backupApi, saved.backupApi || {});
    merged.labels = Array.isArray(saved.labels) ? saved.labels : [];
    merged.excludedSenders = Array.isArray(saved.excludedSenders) ? saved.excludedSenders : [];
    merged.excludedLabelIds = Array.isArray(saved.excludedLabelIds) ? saved.excludedLabelIds : [];
    merged.statusLabelIds = Array.isArray(saved.statusLabelIds) ? saved.statusLabelIds : [];
    merged.nativeFilterFirst = true;
    return stripSensitiveFields(merged);
  }

  function validateAndNormalizeConfig(input, current) {
    var base = current ? Object.assign({}, current) : getConfig();
    var next = Object.assign({}, base, stripSensitiveFields(input || {}));

    next.api = Object.assign({}, base.api, stripSensitiveFields((input && input.api) || {}));
    next.aiDataConsent = Object.assign({}, base.aiDataConsent || { accepted: false, acceptedAt: '', consentedHost: '' }, stripSensitiveFields((input && input.aiDataConsent) || {}));
    next.apiHealth = Object.assign({}, base.apiHealth || { testedOk: false, lastErrorCode: '', checkedAt: '' }, stripSensitiveFields((input && input.apiHealth) || {}));
    next.backupApi = Object.assign({}, base.backupApi, stripSensitiveFields((input && input.backupApi) || {}));

    next.language = (next.language === 'en') ? 'en' : 'zh-CN';

    var hours = parseInt(next.checkIntervalHours, 10);
    if (ALLOWED_INTERVAL_HOURS.indexOf(hours) === -1) {
      hours = 1;
    }
    next.checkIntervalHours = hours;

    var buf = parseInt(next.bufferSeconds, 10);
    if (isNaN(buf) || buf < 0) buf = 60;
    if (buf > 600) buf = 600;
    next.bufferSeconds = buf;

    if (ALLOWED_MODES.indexOf(next.labelMode) === -1) {
      next.labelMode = 'hybrid';
    }
    if (ALLOWED_NAMING_STYLES.indexOf(next.labelNamingStyle) === -1) {
      next.labelNamingStyle = 'zh';
    }

    next.maxBodyChars = clampInt(next.maxBodyChars, 500, 12000, 3000);
    next.maxMessagesPerRun = clampInt(next.maxMessagesPerRun, 1, 50, 20);
    next.maxCompensationMessages = clampInt(next.maxCompensationMessages, 5, 100, 30);
    next.dailyTokenBudget = clampInt(next.dailyTokenBudget, 0, 100000000, 0);
    next.dailyRuntimeLimitSeconds = clampInt(next.dailyRuntimeLimitSeconds, 300, 21000, 4500);
    next.logRetentionDays = clampInt(next.logRetentionDays, 1, 90, 14);
    next.logMaxEntries = clampInt(next.logMaxEntries, 20, 400, 150);

    next.enabled = Boolean(next.enabled);
    next.allowMultiLabel = next.allowMultiLabel !== false;
    next.nativeFilterFirst = true;
    next.skipAlreadyLabeled = next.skipAlreadyLabeled !== false;
    next.skipArchived = next.skipArchived !== false;
    next.skipRead = Boolean(next.skipRead);
    next.shortReplyContextEnabled = Boolean(next.shortReplyContextEnabled);
    next.addNeedsReviewLabel = Boolean(next.addNeedsReviewLabel);
    next.dryRun = Boolean(next.dryRun);
    next.sensitiveEmailExclusion = next.sensitiveEmailExclusion !== false;
    next.sensitiveLocalClassify = next.sensitiveLocalClassify !== false;
    next.autoDowngradeOnQuota = next.autoDowngradeOnQuota !== false;

    next.api.provider = String(next.api.provider || 'openai').trim();
    next.api.baseUrl = String(next.api.baseUrl || '').trim();
    next.api.model = String(next.api.model || '').trim();
    next.api.useJsonMode = Boolean(next.api.useJsonMode);
    next.api.maxTokens = clampInt(next.api.maxTokens, 100, 1000, 300);
    next.api.temperature = 0.1;

    next.backupApi.authorizedByUser = Boolean(next.backupApi.authorizedByUser);
    next.backupApi.enabled = Boolean(next.backupApi.enabled && next.backupApi.authorizedByUser);
    next.backupApi.baseUrl = String(next.backupApi.baseUrl || '').trim();
    next.backupApi.model = String(next.backupApi.model || '').trim();
    next.backupApi.useJsonMode = Boolean(next.backupApi.useJsonMode);

    next.customPrompt = String(next.customPrompt || '').trim().slice(0, 1000);

    next.excludedSenders = normalizeStringArray(next.excludedSenders, 100);
    next.excludedLabelIds = normalizeStringArray(next.excludedLabelIds, 100);
    next.statusLabelIds = normalizeStringArray(next.statusLabelIds, 100);

    if (Array.isArray(next.labels)) {
      next.labels = next.labels
        .filter(function (l) { return l && typeof l === 'object' && l.gmailLabelId; })
        .map(function (l) {
          var level = ALLOWED_AUTOMATION_LEVELS.indexOf(l.automationLevel) !== -1
            ? l.automationLevel
            : 'label_only';
          return {
            key: String(l.key || l.gmailLabelId),
            gmailLabelId: String(l.gmailLabelId),
            name: String(l.name || '').trim(),
            nameZh: String(l.nameZh || l.name || '').trim(),
            nameEn: String(l.nameEn || l.name || '').trim(),
            description: String(l.description || '').trim().slice(0, 300),
            enabled: Boolean(l.enabled),
            automationLevel: level,
            isDefault: Boolean(l.isDefault),
            protectedCategory: Boolean(l.protectedCategory),
            colorBg: l.colorBg ? String(l.colorBg) : '',
            colorText: l.colorText ? String(l.colorText) : ''
          };
        });
    } else {
      next.labels = [];
    }

    return next;
  }

  function saveConfig(partialUpdate) {
    var current = getConfig();
    var normalized = validateAndNormalizeConfig(partialUpdate, current);
    StateManager.writeChunkedJson(CONFIG_KEY, normalized);
    return normalized;
  }

  function stripSensitiveFields(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    if (Array.isArray(obj)) return obj.map(stripSensitiveFields);
    var forbidden = /^(api_?key|secret|token|oauth|password|authorization|credential|bearer)/i;
    var clean = {};
    for (var k in obj) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) {
        if (forbidden.test(k)) continue;
        clean[k] = stripSensitiveFields(obj[k]);
      }
    }
    return clean;
  }

  function exportSafeConfig() {
    var cfg = getConfig();
    var exported = stripSensitiveFields(cfg);
    exported.exportedAt = new Date().toISOString();
    exported.containsSecrets = false;
    return exported;
  }

  function importSafeConfig(payload) {
    if (!payload || typeof payload !== 'object') {
      throw new Error('无效的配置 JSON / Invalid configuration payload.');
    }
    var safePayload = stripSensitiveFields(payload);
    delete safePayload.exportedAt;
    delete safePayload.containsSecrets;
    return saveConfig(safePayload);
  }

  function clampInt(val, min, max, fallback) {
    var n = parseInt(val, 10);
    if (isNaN(n)) return fallback;
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function normalizeStringArray(arr, maxLen) {
    if (typeof arr === 'string') {
      arr = arr.split(/[\n,;]+/);
    }
    if (!Array.isArray(arr)) return [];
    var seen = {};
    var out = [];
    for (var i = 0; i < arr.length && out.length < maxLen; i++) {
      var v = String(arr[i] || '').trim();
      if (v && !seen[v]) {
        seen[v] = true;
        out.push(v);
      }
    }
    return out;
  }

  function recordApiHealth(ok, errorCode) {
    return saveConfig({
      apiHealth: {
        testedOk: Boolean(ok),
        lastErrorCode: ok ? '' : String(errorCode || 'api_error'),
        checkedAt: new Date().toISOString()
      }
    });
  }

  function recordAiDataConsent(accepted, host) {
    return saveConfig({
      aiDataConsent: {
        accepted: Boolean(accepted),
        acceptedAt: accepted ? new Date().toISOString() : '',
        consentedHost: accepted ? String(host || '') : ''
      }
    });
  }

  return {
    ALLOWED_INTERVAL_HOURS: ALLOWED_INTERVAL_HOURS,
    ALLOWED_MODES: ALLOWED_MODES,
    ALLOWED_NAMING_STYLES: ALLOWED_NAMING_STYLES,
    ALLOWED_AUTOMATION_LEVELS: ALLOWED_AUTOMATION_LEVELS,
    PROVIDER_PRESETS: PROVIDER_PRESETS,
    getPresetById: getPresetById,
    getDefaultConfig: getDefaultConfig,
    getConfig: getConfig,
    saveConfig: saveConfig,
    recordApiHealth: recordApiHealth,
    recordAiDataConsent: recordAiDataConsent,
    validateAndNormalizeConfig: validateAndNormalizeConfig,
    stripSensitiveFields: stripSensitiveFields,
    exportSafeConfig: exportSafeConfig,
    importSafeConfig: importSafeConfig
  };
})();
