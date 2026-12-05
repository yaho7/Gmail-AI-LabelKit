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
  var ALLOWED_GMAIL_CATEGORIES = ['', 'CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS'];
  var DEFAULT_ENABLED_GMAIL_TABS = ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS'];

  // BEGIN GENERATED PROVIDER_PRESETS (scripts/sync-providers.js)
  var PROVIDER_PRESETS = [
    {
      id: 'openai',
      name: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      defaultModel: 'gpt-5.4-mini',
      useJsonMode: true
    },
    {
      id: 'deepseek',
      name: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com',
      defaultModel: 'deepseek-flash',
      useJsonMode: true
    },
    {
      id: 'gemini',
      name: 'Google Gemini (OpenAI Compatible)',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      defaultModel: 'gemini-flash-latest',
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
      name: 'SiliconFlow 硅基流动 (中国)',
      baseUrl: 'https://api.siliconflow.cn/v1',
      defaultModel: 'deepseek-ai/DeepSeek-V4.1-Flash',
      useJsonMode: true
    },
    {
      id: 'siliconflow-global',
      name: 'SiliconFlow (Global)',
      baseUrl: 'https://api.siliconflow.com/v1',
      defaultModel: 'zai-org/GLM-5.3-Flash',
      useJsonMode: true
    },
    {
      id: 'dashscope',
      name: '阿里云百炼 DashScope (中国)',
      baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      defaultModel: 'qwen3.8-flash',
      useJsonMode: true
    },
    {
      id: 'dashscope-global',
      name: 'Alibaba Model Studio (Global)',
      baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
      defaultModel: 'qwen3.8-flash',
      useJsonMode: true
    },
    {
      id: 'volcengine',
      name: '火山方舟 Volcengine Ark',
      baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
      defaultModel: 'doubao-seed-2-1-lite-260915',
      useJsonMode: true
    },
    {
      id: 'zhipu',
      name: '智谱清言 Zhipu AI (中国)',
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      defaultModel: 'glm-5.3-flash',
      useJsonMode: true
    },
    {
      id: 'zai',
      name: 'Z.AI (Global)',
      baseUrl: 'https://api.z.ai/api/paas/v4',
      defaultModel: 'glm-5.3-flash',
      useJsonMode: true
    },
    {
      id: 'moonshot',
      name: 'Moonshot Kimi (中国)',
      baseUrl: 'https://api.moonshot.cn/v1',
      defaultModel: 'kimi-k3',
      useJsonMode: true
    },
    {
      id: 'moonshot-global',
      name: 'Moonshot Kimi (Global)',
      baseUrl: 'https://api.moonshot.ai/v1',
      defaultModel: 'kimi-k3',
      useJsonMode: true
    },
    {
      id: 'groq',
      name: 'Groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      defaultModel: 'openai/gpt-oss-20b',
      useJsonMode: true
    },
    {
      id: 'xai',
      name: 'xAI (Grok)',
      baseUrl: 'https://api.x.ai/v1',
      defaultModel: 'grok-4.3',
      useJsonMode: true
    },
    {
      id: 'mistral',
      name: 'Mistral AI',
      baseUrl: 'https://api.mistral.ai/v1',
      defaultModel: 'mistral-small-latest',
      useJsonMode: true
    },
    {
      id: 'custom',
      name: 'Custom OpenAI-Compatible API',
      baseUrl: '',
      defaultModel: '',
      useJsonMode: false
    }
  ];
  // END GENERATED PROVIDER_PRESETS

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
      labelIconsEnabled: true,
      allowMultiLabel: true,
      nativeFilterFirst: true,
      skipAlreadyLabeled: true,
      skipArchived: true,
      skipRead: false,
      onlyPrimaryCategory: true,
      skipUpdatesCategory: false,
      skipUpdatesAndForumsCategory: true,
      enabledGmailCategoryTabs: ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS'],
      gmailCategoryFallbackEnabled: true,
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
      dailyApiCallLimit: 0,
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
        maxTokens: 2048,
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
        consentedHost: '',
        consentedAt: '',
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
    // Auto-migrate legacy 300/800 maxTokens ceiling so thinking/reasoning models (e.g. Gemini 2.5 Flash) never truncate JSON
    if (!merged.api.maxTokens || merged.api.maxTokens < 1500) {
      merged.api.maxTokens = 2048;
    }
    merged.aiDataConsent = Object.assign({}, defaults.aiDataConsent, saved.aiDataConsent || {});
    var separateHealth = StateManager.getApiHealth ? StateManager.getApiHealth() : null;
    merged.apiHealth = Object.assign({}, defaults.apiHealth, saved.apiHealth || {}, separateHealth || {});
    merged.backupApi = Object.assign({}, defaults.backupApi, saved.backupApi || {});
    merged.labels = Array.isArray(saved.labels) ? saved.labels.map(function (l) {
      if (l && typeof l === 'object' && (!l.gmailCategory) && !l.gmailCategoryExplicitNone) {
        if (l.key === 'promotions') return Object.assign({}, l, { gmailCategory: 'CATEGORY_PROMOTIONS' });
        if (l.key === 'notifications') return Object.assign({}, l, { gmailCategory: 'CATEGORY_UPDATES' });
        if (l.key === 'social') return Object.assign({}, l, { gmailCategory: 'CATEGORY_SOCIAL' });
        if (l.key === 'forums') return Object.assign({}, l, { gmailCategory: 'CATEGORY_FORUMS' });
      }
      return l;
    }) : [];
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
    next.dailyApiCallLimit = clampInt(next.dailyApiCallLimit, 0, 100000, 0);
    next.dailyRuntimeLimitSeconds = clampInt(next.dailyRuntimeLimitSeconds, 300, 21000, 4500);
    next.logRetentionDays = clampInt(next.logRetentionDays, 1, 90, 14);
    next.logMaxEntries = clampInt(next.logMaxEntries, 20, 400, 150);

    next.enabled = Boolean(next.enabled);
    next.labelIconsEnabled = next.labelIconsEnabled !== false;
    next.allowMultiLabel = next.allowMultiLabel !== false;
    next.nativeFilterFirst = true;
    next.skipAlreadyLabeled = next.skipAlreadyLabeled !== false;
    next.skipArchived = next.skipArchived !== false;
    next.skipRead = Boolean(next.skipRead);
    next.onlyPrimaryCategory = next.onlyPrimaryCategory !== false;
    next.skipUpdatesCategory = Boolean(next.skipUpdatesCategory);
    next.skipUpdatesAndForumsCategory = Boolean(next.skipUpdatesAndForumsCategory);
    if (Array.isArray(next.enabledGmailCategoryTabs)) {
      var validTabs = [];
      for (var gt = 0; gt < next.enabledGmailCategoryTabs.length; gt++) {
        var cid = String(next.enabledGmailCategoryTabs[gt] || '').trim();
        if (cid && ALLOWED_GMAIL_CATEGORIES.indexOf(cid) !== -1 && validTabs.indexOf(cid) === -1) {
          validTabs.push(cid);
        }
      }
      next.enabledGmailCategoryTabs = validTabs;
    } else {
      next.enabledGmailCategoryTabs = DEFAULT_ENABLED_GMAIL_TABS.slice();
    }
    // Backward compatibility: if caller explicitly toggled legacy skipUpdatesAndForumsCategory=true without passing enabledGmailCategoryTabs
    if (input && input.skipUpdatesAndForumsCategory === true && !Array.isArray(input.enabledGmailCategoryTabs)) {
      if (next.enabledGmailCategoryTabs.indexOf('CATEGORY_UPDATES') === -1) next.enabledGmailCategoryTabs.push('CATEGORY_UPDATES');
      if (next.enabledGmailCategoryTabs.indexOf('CATEGORY_FORUMS') === -1) next.enabledGmailCategoryTabs.push('CATEGORY_FORUMS');
    }
    next.skipUpdatesAndForumsCategory =
      next.enabledGmailCategoryTabs.indexOf('CATEGORY_UPDATES') !== -1 ||
      next.enabledGmailCategoryTabs.indexOf('CATEGORY_FORUMS') !== -1;
    next.gmailCategoryFallbackEnabled = next.gmailCategoryFallbackEnabled !== false;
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
    var rawMaxTok = parseInt(next.api.maxTokens, 10);
    next.api.maxTokens = clampInt((!rawMaxTok || rawMaxTok < 1500) ? 2048 : rawMaxTok, 100, 8192, 2048);
    next.api.temperature = 0.1;

    next.backupApi.authorizedByUser = Boolean(next.backupApi.authorizedByUser);
    next.backupApi.enabled = Boolean(next.backupApi.enabled && next.backupApi.authorizedByUser);
    next.backupApi.baseUrl = String(next.backupApi.baseUrl || '').trim();
    next.backupApi.model = String(next.backupApi.model || '').trim();
    next.backupApi.useJsonMode = Boolean(next.backupApi.useJsonMode);
    next.backupApi.consentedHost = String(next.backupApi.consentedHost || '').trim().toLowerCase();
    next.backupApi.consentedAt = String(next.backupApi.consentedAt || '').trim();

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
          var gmailCatExplicitNone = Boolean(l.gmailCategoryExplicitNone);
          var gmailCat = '';
          if (l.gmailCategory !== undefined && l.gmailCategory !== null && String(l.gmailCategory) !== '') {
            gmailCat = ALLOWED_GMAIL_CATEGORIES.indexOf(String(l.gmailCategory)) !== -1
              ? String(l.gmailCategory)
              : '';
            if (gmailCat) gmailCatExplicitNone = false;
          } else if (!gmailCatExplicitNone) {
            if (l.key === 'promotions') {
              gmailCat = 'CATEGORY_PROMOTIONS';
            } else if (l.key === 'notifications') {
              gmailCat = 'CATEGORY_UPDATES';
            } else if (l.key === 'social') {
              gmailCat = 'CATEGORY_SOCIAL';
            } else if (l.key === 'forums') {
              gmailCat = 'CATEGORY_FORUMS';
            }
          }
          return {
            key: String(l.key || l.gmailLabelId),
            gmailLabelId: String(l.gmailLabelId),
            name: String(l.name || '').trim(),
            nameZh: String(l.nameZh || l.name || '').trim(),
            nameEn: String(l.nameEn || l.name || '').trim(),
            description: String(l.description || '').trim().slice(0, 300),
            enabled: Boolean(l.enabled),
            automationLevel: level,
            gmailCategory: gmailCat,
            gmailCategoryExplicitNone: gmailCatExplicitNone,
            isDefault: Boolean(l.isDefault),
            protectedCategory: Boolean(l.protectedCategory),
            colorBg: l.colorBg ? String(l.colorBg) : '',
            colorText: l.colorText ? String(l.colorText) : '',
            colorExplicitNone: Boolean(l.colorExplicitNone)
          };
        });
    } else {
      next.labels = [];
    }

    return next;
  }

  function saveConfig(partialUpdate) {
    return StateManager.withUserLock({}, function () {
      var current = getConfig();
      var normalized = validateAndNormalizeConfig(partialUpdate, current);
      if (partialUpdate && partialUpdate.apiHealth && StateManager.setApiHealth) {
        StateManager.setApiHealth(normalized.apiHealth);
      }
      var written = StateManager.writeChunkedJson(CONFIG_KEY, normalized);
      if (written === false) {
        throw new Error('Failed to persist configuration to UserProperties.');
      }
      return normalized;
    });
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

  var SAFE_PORTABLE_TOP_KEYS = [
    'language', 'checkIntervalHours', 'bufferSeconds', 'labelMode', 'labelNamingStyle',
    'labelIconsEnabled', 'allowMultiLabel', 'skipAlreadyLabeled', 'skipArchived', 'skipRead',
    'onlyPrimaryCategory', 'skipUpdatesCategory', 'skipUpdatesAndForumsCategory', 'enabledGmailCategoryTabs',
    'gmailCategoryFallbackEnabled', 'maxBodyChars', 'maxMessagesPerRun', 'maxCompensationMessages',
    'shortReplyContextEnabled', 'addNeedsReviewLabel', 'needsReviewLabelName', 'skipLabelName',
    'dryRun', 'sensitiveEmailExclusion', 'sensitiveLocalClassify', 'dailyTokenBudget', 'dailyApiCallLimit',
    'dailyRuntimeLimitSeconds', 'autoDowngradeOnQuota', 'logRetentionDays', 'logMaxEntries',
    'customPrompt', 'excludedSenders', 'excludedLabelIds', 'statusLabelIds'
  ];

  var SAFE_PORTABLE_API_KEYS = ['provider', 'baseUrl', 'model', 'useJsonMode', 'maxTokens'];
  var SAFE_PORTABLE_BACKUP_API_KEYS = ['provider', 'baseUrl', 'model', 'useJsonMode'];
  var SAFE_PORTABLE_LABEL_KEYS = [
    'key', 'gmailLabelId', 'name', 'nameZh', 'nameEn', 'description',
    'enabled', 'automationLevel', 'gmailCategory', 'gmailCategoryExplicitNone',
    'isDefault', 'protectedCategory', 'colorBg', 'colorText', 'colorExplicitNone'
  ];

  function pickAllowedFields(source, allowedKeys) {
    var out = {};
    if (!source || typeof source !== 'object') return out;
    for (var i = 0; i < allowedKeys.length; i++) {
      var k = allowedKeys[i];
      if (Object.prototype.hasOwnProperty.call(source, k) && source[k] !== undefined) {
        out[k] = source[k];
      }
    }
    return out;
  }

  function normalizeLabelNameForMatch(name) {
    return String(name || '').replace(/^[^\u4e00-\u9fa5a-z0-9]+/i, '').trim().toLowerCase();
  }

  function remapImportedLabelsForCurrentAccount(importedLabels, currentConfig) {
    if (!Array.isArray(importedLabels)) return undefined;
    var gmailLabels = [];
    try {
      if (typeof GmailService !== 'undefined' && GmailService.listLabels) {
        gmailLabels = GmailService.listLabels() || [];
      }
    } catch (e) {
      gmailLabels = [];
    }

    var gmailById = {};
    var gmailByExactName = {};
    var gmailByCleanName = {};
    for (var g = 0; g < gmailLabels.length; g++) {
      var gl = gmailLabels[g];
      if (!gl || gl.type !== 'user') continue;
      gmailById[gl.id] = gl;
      gmailByExactName[String(gl.name || '').trim().toLowerCase()] = gl;
      var cleaned = normalizeLabelNameForMatch(gl.name);
      if (cleaned && !gmailByCleanName[cleaned]) gmailByCleanName[cleaned] = gl;
    }

    var localByKey = {};
    var existingLabels = (currentConfig && Array.isArray(currentConfig.labels)) ? currentConfig.labels : [];
    for (var ex = 0; ex < existingLabels.length; ex++) {
      if (existingLabels[ex] && existingLabels[ex].key) {
        localByKey[existingLabels[ex].key] = existingLabels[ex];
      }
    }

    var remapped = [];
    var seenIds = {};
    for (var i = 0; i < importedLabels.length; i++) {
      var item = pickAllowedFields(importedLabels[i], SAFE_PORTABLE_LABEL_KEYS);
      var targetId = '';
      var candidateNames = [item.name, item.nameZh, item.nameEn];
      // Prefer matching by current account's Gmail label names (cross-account safe)
      for (var n = 0; n < candidateNames.length && !targetId; n++) {
        var rawName = String(candidateNames[n] || '').trim().toLowerCase();
        if (rawName && gmailByExactName[rawName]) {
          targetId = gmailByExactName[rawName].id;
          break;
        }
        var cleanName = normalizeLabelNameForMatch(candidateNames[n]);
        if (cleanName && gmailByCleanName[cleanName]) {
          targetId = gmailByCleanName[cleanName].id;
          break;
        }
      }
      // Fallback: match existing local label by semantic key
      if (!targetId && item.key && localByKey[item.key] && localByKey[item.key].gmailLabelId) {
        var localId = localByKey[item.key].gmailLabelId;
        if (gmailLabels.length === 0 || gmailById[localId]) {
          targetId = localId;
        }
      }
      // Final fallback: keep gmailLabelId ONLY if it actually exists in this Gmail account
      if (!targetId && item.gmailLabelId && gmailById[item.gmailLabelId]) {
        targetId = item.gmailLabelId;
      }
      if (targetId && !seenIds[targetId]) {
        seenIds[targetId] = true;
        item.gmailLabelId = targetId;
        remapped.push(item);
      }
    }
    return remapped;
  }

  function exportSafeConfig() {
    var cfg = getConfig();
    var exported = pickAllowedFields(cfg, SAFE_PORTABLE_TOP_KEYS);
    exported.api = pickAllowedFields(cfg.api, SAFE_PORTABLE_API_KEYS);
    exported.backupApi = pickAllowedFields(cfg.backupApi, SAFE_PORTABLE_BACKUP_API_KEYS);
    exported.labels = Array.isArray(cfg.labels)
      ? cfg.labels.map(function (l) { return pickAllowedFields(l, SAFE_PORTABLE_LABEL_KEYS); })
      : [];
    exported = stripSensitiveFields(exported);
    exported.exportedAt = new Date().toISOString();
    exported.containsSecrets = false;
    return exported;
  }

  function importSafeConfig(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('无效的配置 JSON / Invalid configuration payload.');
    }
    var current = getConfig();
    // Strict allowlist import: NEVER inherit enabled, aiDataConsent, apiHealth, or backupApi authorization/enabled!
    var safePayload = pickAllowedFields(payload, SAFE_PORTABLE_TOP_KEYS);
    if (payload.api && typeof payload.api === 'object') {
      safePayload.api = pickAllowedFields(payload.api, SAFE_PORTABLE_API_KEYS);
    }
    if (payload.backupApi && typeof payload.backupApi === 'object') {
      safePayload.backupApi = pickAllowedFields(payload.backupApi, SAFE_PORTABLE_BACKUP_API_KEYS);
    }
    if (Array.isArray(payload.labels)) {
      safePayload.labels = remapImportedLabelsForCurrentAccount(payload.labels, current);
    }
    safePayload = stripSensitiveFields(safePayload);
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
    var nextHealth = {
      testedOk: Boolean(ok),
      lastErrorCode: ok ? '' : String(errorCode || 'api_error'),
      checkedAt: new Date().toISOString()
    };
    // Write runtime apiHealth to its dedicated property so background checks never contend with ALK_CONFIG_V1!
    if (StateManager.setApiHealth) {
      StateManager.setApiHealth(nextHealth);
      return getConfig();
    }
    return saveConfig({ apiHealth: nextHealth });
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
    ALLOWED_GMAIL_CATEGORIES: ALLOWED_GMAIL_CATEGORIES,
    DEFAULT_ENABLED_GMAIL_TABS: DEFAULT_ENABLED_GMAIL_TABS,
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
