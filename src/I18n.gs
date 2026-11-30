/**
 * AI LabelKit - I18n.gs
 * Full Simplified Chinese (zh-CN) and English (en) internationalization.
 * Auto-detects Gmail user locale on first use and respects user language setting.
 */

var I18n = (function () {
  var DICT = {
    'zh-CN': {
      appName: 'AI 邮件标签助手',
      appSubtitle: 'AI LabelKit · 你的邮箱，你的规则，你的 AI',
      navHome: '首页',
      navLabels: '标签',
      navSettings: '设置',
      // Onboarding
      onboardTitle: '欢迎使用 AI 邮件标签助手',
      onboardSubtitle: '3 步完成配置，后续每小时后台自动分类',
      onboardStep1Title: '第 1 步 / 共 3 步：连接 AI',
      onboardStep2Title: '第 2 步 / 共 3 步：初始化标签',
      onboardStep3Title: '第 3 步 / 共 3 步：启动自动分类',
      privacyNotice: '隐私提示：用于语义分类的精简邮件内容将发送至您自行配置的 AI API 服务商（不包含附件内容，敏感验证码默认本地识别不上传）。本插件无任何开发者中转服务器。',
      btnTestAndNext: '测试连接并继续',
      btnSkipTestNext: '保存并进入下一步',
      btnConfirmLabels: '确认标签方案并继续',
      btnStartAuto: '启动自动分类',
      btnBack: '上一步',
      // Home
      statusSection: '运行状态',
      autoClassifyToggle: '自动语义分类',
      statusRunning: '运行中（每 {n} 小时自动检查）',
      statusPaused: '已暂停',
      statusDryRun: '试运行模式（仅记录，不修改邮件）',
      statusQuotaPaused: '今日运行时间已达上限，已自动暂停',
      checkIntervalLabel: '检查频率',
      everyNHours: '每 {n} 小时一次',
      lastRunLabel: '上次运行',
      neverRun: '尚未运行',
      todayStatsSection: '今日统计',
      todayNewEmails: '今日新增邮件',
      todaySkippedNative: '原生规则跳过',
      todayAiClassified: 'AI 分类数量',
      todayTokens: '今日 Token 用量',
      tokensUnknown: '未知（接口未返回）',
      tokensEstimated: '{n}（估算）',
      tokensExact: '{n}（输入 {in} / 输出 {out}）',
      btnCheckNow: '立即检查新邮件',
      btnBatchClassify: '历史邮件批量分类',
      recentLogsSection: '最近处理记录',
      noRecentLogs: '暂无处理记录',
      // Contextual email card
      currentEmailSection: '当前邮件手动分类',
      currentSubject: '主题',
      currentFrom: '发件人',
      currentLabels: '现有用户标签',
      noUserLabels: '无',
      btnClassifyThis: '立即 AI 分类此邮件',
      btnDryRunThis: '试运行（仅预览）',
      manualResultTitle: '分类结果',
      manualAppliedLabels: '匹配标签',
      manualActionLevel: '执行方式',
      manualReason: '分类依据',
      manualNoMatch: '未匹配到明确标签（保留收件箱）',
      manualProtected: '已触发安全保护（仅打标签，不自动已读/归档）',
      // Labels
      labelsTitle: '标签管理',
      labelModeTitle: '分类模式',
      modeExisting: '现有标签模式（不新建标签）',
      modeDefault: '默认标签模式（10 个通用标签）',
      modeHybrid: '混合模式（推荐：优先复用已有标签）',
      namingStyleTitle: '默认标签语言',
      namingZh: '中文（如：财务账单）',
      namingEn: '英文（如：Finance）',
      namingBilingual: '中英双语（如：财务账单 / Finance）',
      btnSyncLabels: '同步 Gmail 标签',
      btnInitLabels: '重新生成标签建议',
      btnAddLabel: '新增自定义分类',
      labelListSection: '已配置的分类标签',
      noLabelsConfigured: '尚未配置标签，请点击下方初始化标签。',
      labelEnabled: '参与 AI 分类',
      labelDisabled: '未启用',
      levelLabelOnly: '仅分类（推荐默认）',
      levelSilentRead: '静默通知（加标签 + 标记已读）',
      levelAutoArchive: '自动处理（加标签 + 已读 + 归档）',
      editLabelTitle: '编辑标签设置',
      labelNameField: '标签名称（只读，随 Gmail 同步）',
      labelDescField: '语义描述（指导 AI 分类）',
      labelLevelField: '自动化处理方式',
      btnSaveLabel: '保存标签设置',
      addLabelTitle: '添加新分类标签',
      newLabelNameField: '新标签名称（支持嵌套，如 工作/财务）',
      newLabelDescField: '语义描述',
      btnCreateLabel: '创建并启用',
      planMappedHeader: '建议映射的已有标签',
      planCreateHeader: '建议补充创建的默认标签',
      planExtraHeader: '其他已有 Gmail 标签（可选启用）',
      planEmpty: '无',
      // Settings
      settingsTitle: '基础设置',
      languageField: '界面与标签语言',
      providerField: 'AI 服务商快捷预设',
      baseUrlField: 'API Base URL (HTTPS)',
      apiKeyField: 'API Key（留空保持不变）',
      apiKeyStatusConfigured: '已保存：{masked}',
      apiKeyStatusMissing: '尚未配置 API Key',
      btnClearApiKey: '清除 API Key',
      modelField: 'Model ID（可手动输入）',
      cachedModelsField: '从已获取的模型列表中选择',
      btnFetchModels: '获取模型列表',
      btnTestConnection: '测试连接',
      intervalField: '后台自动检查频率',
      btnSaveSettings: '保存设置',
      // Advanced settings
      advancedSection: '高级设置（默认折叠）',
      dryRunField: '试运行模式（仅分类预览，不修改邮件）',
      useJsonModeField: '启用 JSON Mode（不支持时自动兼容回退）',
      multiLabelField: '允许单封邮件多标签',
      skipAlreadyLabeledField: '跳过已有用户标签的邮件（原生过滤器优先）',
      skipArchivedField: '跳过已归档邮件',
      skipReadField: '跳过已读邮件（默认关闭）',
      sensitiveExclusionField: '敏感邮件本地识别（验证码/重置密码不上传 AI）',
      needsReviewField: '无法确定分类时添加 AI/NeedsReview 标签',
      shortReplyField: '极短回复按需补充 1 条上下文',
      maxBodyCharsField: '正文最大字符数（默认 3000）',
      bufferSecondsField: '原生过滤器缓冲秒数（默认 60）',
      dailyTokenBudgetField: '每日 Token 预算上限（0 为不限）',
      excludedSendersField: '排除发件人/域名（逗号分隔）',
      customPromptField: '补充分类偏好 Prompt（可选）',
      btnSaveAdvanced: '保存高级设置',
      btnOpenBatch: '历史邮件批量分类',
      btnOpenLogs: '查看运行日志',
      btnOpenBackupApi: '备用 API 设置（默认关闭）',
      btnOpenImportExport: '配置导入 / 导出',
      // Batch
      batchTitle: '历史邮件批量分类',
      batchNote: '历史批量分类仅由您手动触发，默认仅添加标签，不修改原有已读与归档状态。',
      batchRangeField: '时间范围',
      batchRange7d: '最近 7 天',
      batchRange30d: '最近 30 天',
      batchRange90d: '最近 90 天',
      batchLabelField: '限定 Gmail 标签（可选）',
      batchQueryField: '额外搜索条件（可选，如 in:inbox）',
      batchMaxCountField: '最大处理数量（1-200）',
      batchDryRunField: '试运行（推荐先试运行）',
      btnBatchStart: '开始批量分类',
      btnBatchNext: '继续下一批',
      btnBatchPause: '暂停',
      btnBatchResume: '恢复',
      btnBatchRetry: '重试失败邮件',
      btnBatchReset: '重置任务',
      // Backup API
      backupTitle: '备用 API 设置',
      backupWarn: '未经您的明确勾选授权，插件绝不会将邮件发送至备用服务商。仅在主 API 发生限流或 5xx 异常时启用。',
      backupAuthorizeField: '我明确授权在主 API 故障时将精简邮件发送至备用服务商',
      backupEnableField: '启用备用 API',
      backupApiKeyField: '备用 API Key（留空保持不变）',
      btnSaveBackup: '保存备用 API',
      // Logs & Import/Export
      logsTitle: '运行日志',
      logsNote: '仅保留元信息与分类结果，绝不记录邮件正文或 API Key。',
      btnClearLogs: '清空日志',
      importExportTitle: '配置导入与导出',
      exportNote: '导出的配置 JSON 不包含任何 API Key 或敏感凭据。',
      importField: '粘贴配置 JSON 进行导入',
      btnImportConfig: '导入配置',
      // Notifications & Outcomes
      savedOk: '设置已保存',
      autoEnabledMsg: '已开启自动分类（每 {n} 小时运行一次）',
      autoPausedMsg: '已暂停后台自动分类',
      labelsSyncedMsg: '同步完成：更新名称 {renamed} 个，新增发现 {added} 个，已失效 {missing} 个',
      labelCreatedMsg: '标签已创建并启用',
      logsClearedMsg: '日志已清空',
      importSuccessMsg: '配置导入成功',
      keyClearedMsg: 'API Key 已清除',
      apiKeyRequiredMsg: '请先配置 API Key 和 Model ID',
      skipReasons: {
        skipped_trash: '垃圾箱跳过',
        skipped_spam: '垃圾邮件跳过',
        skipped_draft: '草稿跳过',
        skipped_ai_skip_label: 'AI/Skip 排除',
        skipped_excluded_label: '排除标签跳过',
        skipped_excluded_sender: '排除发件人跳过',
        skipped_already_processed: '已处理去重跳过',
        skipped_archived: '已归档跳过',
        skipped_already_labeled: '原生规则/已有标签跳过',
        skipped_read: '已读跳过',
        deferred_buffer_window: '60 秒缓冲等待'
      }
    },
    en: {
      appName: 'AI LabelKit',
      appSubtitle: 'Your Mail. Your Rules. Your AI.',
      navHome: 'Home',
      navLabels: 'Labels',
      navSettings: 'Settings',
      // Onboarding
      onboardTitle: 'Welcome to AI LabelKit',
      onboardSubtitle: '3 quick steps to start hourly AI semantic labeling',
      onboardStep1Title: 'Step 1 of 3: Connect AI',
      onboardStep2Title: 'Step 2 of 3: Initialize Labels',
      onboardStep3Title: 'Step 3 of 3: Start Auto-Labeling',
      privacyNotice: 'Privacy Notice: Preprocessed email text for classification is sent only to the AI API provider you configure (attachments are never uploaded; OTP/password-reset emails stay local by default). No third-party developer server is used.',
      btnTestAndNext: 'Test Connection & Continue',
      btnSkipTestNext: 'Save & Continue',
      btnConfirmLabels: 'Confirm Labels & Continue',
      btnStartAuto: 'Enable Auto-Labeling',
      btnBack: 'Back',
      // Home
      statusSection: 'Status',
      autoClassifyToggle: 'Auto Semantic Labeling',
      statusRunning: 'Active (runs every {n}h)',
      statusPaused: 'Paused',
      statusDryRun: 'Dry-Run Mode (preview only, no Gmail changes)',
      statusQuotaPaused: 'Paused for today (daily runtime safety limit reached)',
      checkIntervalLabel: 'Check Frequency',
      everyNHours: 'Every {n} hour(s)',
      lastRunLabel: 'Last Run',
      neverRun: 'Not run yet',
      todayStatsSection: "Today's Overview",
      todayNewEmails: 'New Emails',
      todaySkippedNative: 'Skipped by Native Rules',
      todayAiClassified: 'AI Classified',
      todayTokens: "Today's Tokens",
      tokensUnknown: 'Unknown (not returned by API)',
      tokensEstimated: '{n} (estimated)',
      tokensExact: '{n} (in {in} / out {out})',
      btnCheckNow: 'Check Now',
      btnBatchClassify: 'Batch Historical Emails',
      recentLogsSection: 'Recent Activity',
      noRecentLogs: 'No activity recorded yet',
      // Contextual email card
      currentEmailSection: 'Classify Current Email',
      currentSubject: 'Subject',
      currentFrom: 'From',
      currentLabels: 'Existing User Labels',
      noUserLabels: 'None',
      btnClassifyThis: 'Classify This Email Now',
      btnDryRunThis: 'Preview (Dry-Run)',
      manualResultTitle: 'Classification Result',
      manualAppliedLabels: 'Matched Labels',
      manualActionLevel: 'Action',
      manualReason: 'Reason',
      manualNoMatch: 'No confident match (kept in Inbox)',
      manualProtected: 'Safety guard active (label only; no auto-read/archive)',
      // Labels
      labelsTitle: 'Labels',
      labelModeTitle: 'Classification Mode',
      modeExisting: 'Existing Labels Only (no new labels)',
      modeDefault: 'Default Labels (10 universal categories)',
      modeHybrid: 'Hybrid Mode (Recommended: reuse existing + suggest missing)',
      namingStyleTitle: 'Default Label Language',
      namingZh: 'Chinese (e.g. 财务账单)',
      namingEn: 'English (e.g. Finance)',
      namingBilingual: 'Bilingual (e.g. 财务账单 / Finance)',
      btnSyncLabels: 'Sync Gmail Labels',
      btnInitLabels: 'Review Label Recommendations',
      btnAddLabel: 'Add Custom Label',
      labelListSection: 'Configured Labels',
      noLabelsConfigured: 'No labels configured yet. Initialize labels below.',
      labelEnabled: 'Enabled for AI',
      labelDisabled: 'Disabled',
      levelLabelOnly: 'Label Only (Default)',
      levelSilentRead: 'Silent (Label + Mark Read)',
      levelAutoArchive: 'Auto-Process (Label + Read + Archive)',
      editLabelTitle: 'Edit Label Settings',
      labelNameField: 'Label Name (synced by Gmail Label ID)',
      labelDescField: 'Semantic Description (guides AI)',
      labelLevelField: 'Automation Level',
      btnSaveLabel: 'Save Label',
      addLabelTitle: 'Add Custom Label',
      newLabelNameField: 'Label Name (supports nested, e.g. Work/Finance)',
      newLabelDescField: 'Semantic Description',
      btnCreateLabel: 'Create & Enable',
      planMappedHeader: 'Recommended Existing Label Mappings',
      planCreateHeader: 'Suggested Default Labels to Create',
      planExtraHeader: 'Other Existing Gmail Labels (Optional)',
      planEmpty: 'None',
      // Settings
      settingsTitle: 'Settings',
      languageField: 'UI & Default Label Language',
      providerField: 'AI Provider Preset',
      baseUrlField: 'API Base URL (HTTPS)',
      apiKeyField: 'API Key (leave blank to keep existing)',
      apiKeyStatusConfigured: 'Saved: {masked}',
      apiKeyStatusMissing: 'No API Key configured',
      btnClearApiKey: 'Clear API Key',
      modelField: 'Model ID (manual input supported)',
      cachedModelsField: 'Pick from fetched models',
      btnFetchModels: 'Fetch Models',
      btnTestConnection: 'Test Connection',
      intervalField: 'Background Check Frequency',
      btnSaveSettings: 'Save Settings',
      // Advanced settings
      advancedSection: 'Advanced Settings',
      dryRunField: 'Dry-Run Mode (log only, never modify Gmail)',
      useJsonModeField: 'Use JSON Mode (auto-fallback if unsupported)',
      multiLabelField: 'Allow Multiple Labels per Email',
      skipAlreadyLabeledField: 'Skip Emails with Existing User Labels (Native Filter First)',
      skipArchivedField: 'Skip Archived Emails',
      skipReadField: 'Skip Read Emails (off by default)',
      sensitiveExclusionField: 'Local Sensitive Email Protection (OTP/reset never uploaded)',
      needsReviewField: 'Add AI/NeedsReview Label When Uncertain',
      shortReplyField: 'Include 1 Preceding Snippet for Short Replies',
      maxBodyCharsField: 'Max Body Length (chars, default 3000)',
      bufferSecondsField: 'Native Filter Grace Buffer (seconds, default 60)',
      dailyTokenBudgetField: 'Daily Token Budget (0 = unlimited)',
      excludedSendersField: 'Excluded Senders / Domains (comma-separated)',
      customPromptField: 'Optional Custom Classification Guidelines',
      btnSaveAdvanced: 'Save Advanced Settings',
      btnOpenBatch: 'Historical Batch Classification',
      btnOpenLogs: 'View Logs',
      btnOpenBackupApi: 'Backup API (Off by Default)',
      btnOpenImportExport: 'Import / Export Config',
      // Batch
      batchTitle: 'Historical Batch Classification',
      batchNote: 'Runs only on explicit user action. Defaults to Label Only without changing read/archive status.',
      batchRangeField: 'Time Range',
      batchRange7d: 'Last 7 days',
      batchRange30d: 'Last 30 days',
      batchRange90d: 'Last 90 days',
      batchLabelField: 'Restrict to Gmail Label (optional)',
      batchQueryField: 'Extra Search Query (optional, e.g. in:inbox)',
      batchMaxCountField: 'Max Emails to Process (1-200)',
      batchDryRunField: 'Dry-Run Mode (recommended first)',
      btnBatchStart: 'Start Batch',
      btnBatchNext: 'Process Next Batch',
      btnBatchPause: 'Pause',
      btnBatchResume: 'Resume',
      btnBatchRetry: 'Retry Failed',
      btnBatchReset: 'Reset Job',
      // Backup API
      backupTitle: 'Backup API Settings',
      backupWarn: 'Emails are NEVER sent to another provider without your explicit authorization. Used only on primary rate-limit or 5xx failure.',
      backupAuthorizeField: 'I explicitly authorize sending emails to this backup provider if primary fails',
      backupEnableField: 'Enable Backup API',
      backupApiKeyField: 'Backup API Key (leave blank to keep existing)',
      btnSaveBackup: 'Save Backup API',
      // Logs & Import/Export
      logsTitle: 'Execution Logs',
      logsNote: 'Stores metadata and outcomes only. Email bodies and API keys are never logged.',
      btnClearLogs: 'Clear Logs',
      importExportTitle: 'Import / Export Configuration',
      exportNote: 'Exported JSON NEVER contains API keys or sensitive credentials.',
      importField: 'Paste safe configuration JSON to import',
      btnImportConfig: 'Import Config',
      // Notifications & Outcomes
      savedOk: 'Settings saved',
      autoEnabledMsg: 'Auto-labeling enabled (runs every {n}h)',
      autoPausedMsg: 'Auto-labeling paused',
      labelsSyncedMsg: 'Synced: {renamed} renamed, {added} discovered, {missing} missing',
      labelCreatedMsg: 'Label created and enabled',
      logsClearedMsg: 'Logs cleared',
      importSuccessMsg: 'Configuration imported',
      keyClearedMsg: 'API Key cleared',
      apiKeyRequiredMsg: 'Please configure API Key and Model ID first',
      skipReasons: {
        skipped_trash: 'Skipped (Trash)',
        skipped_spam: 'Skipped (Spam)',
        skipped_draft: 'Skipped (Draft)',
        skipped_ai_skip_label: 'Skipped (AI/Skip)',
        skipped_excluded_label: 'Skipped (Excluded Label)',
        skipped_excluded_sender: 'Skipped (Excluded Sender)',
        skipped_already_processed: 'Skipped (Already Processed)',
        skipped_archived: 'Skipped (Archived)',
        skipped_already_labeled: 'Skipped (Native Rule / Labeled)',
        skipped_read: 'Skipped (Already Read)',
        deferred_buffer_window: 'Deferred (60s Buffer)'
      }
    }
  };

  function detectLocaleFromEvent(e) {
    var locale = '';
    if (e && e.commonEventObject && e.commonEventObject.userLocale) {
      locale = String(e.commonEventObject.userLocale);
    } else if (typeof Session !== 'undefined' && Session.getActiveUserLocale) {
      try {
        locale = String(Session.getActiveUserLocale() || '');
      } catch (err) {
        locale = '';
      }
    }
    return /^zh/i.test(locale) ? 'zh-CN' : 'en';
  }

  /**
   * Resolves effective language: uses saved config language if initialized/set,
   * otherwise auto-detects from Gmail userLocale and aligns default label naming style!
   */
  function resolveLanguage(e) {
    var savedRaw = StateManager.readChunkedJson('ALK_CONFIG_V1', null);
    if (savedRaw && (savedRaw.language === 'zh-CN' || savedRaw.language === 'en')) {
      return savedRaw.language;
    }
    var detected = detectLocaleFromEvent(e);
    var defaultStyle = detected === 'zh-CN' ? 'zh' : 'en';
    ConfigManager.saveConfig({ language: detected, labelNamingStyle: defaultStyle });
    return detected;
  }

  function t(key, lang, vars) {
    var l = (lang === 'en') ? 'en' : 'zh-CN';
    var bundle = DICT[l] || DICT['zh-CN'];
    var val = bundle[key];
    if (val === undefined) val = DICT['en'][key] || key;
    if (typeof val !== 'string') return val;
    if (vars && typeof vars === 'object') {
      for (var k in vars) {
        if (Object.prototype.hasOwnProperty.call(vars, k)) {
          val = val.replace(new RegExp('\\{' + k + '\\}', 'g'), String(vars[k]));
        }
      }
    }
    return val;
  }

  function formatSkipReason(reasonKey, lang) {
    var l = (lang === 'en') ? 'en' : 'zh-CN';
    var map = (DICT[l] && DICT[l].skipReasons) || {};
    return map[reasonKey] || reasonKey || '';
  }

  function formatLevelName(level, lang) {
    if (level === 'silent_read') return t('levelSilentRead', lang);
    if (level === 'auto_archive') return t('levelAutoArchive', lang);
    return t('levelLabelOnly', lang);
  }

  return {
    detectLocaleFromEvent: detectLocaleFromEvent,
    resolveLanguage: resolveLanguage,
    t: t,
    formatSkipReason: formatSkipReason,
    formatLevelName: formatLevelName
  };
})();
