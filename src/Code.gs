/**
 * AI LabelKit - Code.gs
 * Top-level entrypoints for the Google Workspace Gmail Add-on:
 * - Homepage & Contextual Message Triggers (NEVER call AI on open)
 * - Hourly Background Time-Driven Trigger (runScheduledCheck)
 * - Clean root navigation (popToRoot + updateCard) & all CardService action handlers
 */

// ============================================================
// 1. Add-on Entrypoints & Background Trigger
// ============================================================

function onGmailHomepage(e) {
  var lang = I18n.resolveLanguage(e);
  if (!StateManager.isInitialized()) {
    return HomeUI.buildOnboardingStep1Card(lang);
  }
  return HomeUI.buildHomeCard(lang);
}

function onGmailMessageOpen(e) {
  var lang = I18n.resolveLanguage(e);
  if (!StateManager.isInitialized()) {
    return HomeUI.buildOnboardingStep1Card(lang);
  }
  var messageId = e && e.gmail && e.gmail.messageId ? e.gmail.messageId : '';
  if (!messageId) {
    return HomeUI.buildHomeCard(lang);
  }
  return HomeUI.buildMessageContextCard(messageId, lang, null);
}

function runScheduledCheck() {
  return Scheduler.runScheduledCheck({ manualTrigger: false });
}

// ============================================================
// 2. Root Tab Navigation & Universal Actions (no duplicate stacks)
// ============================================================

function onOpenHomeAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(HomeUI.buildHomeCard(lang)))
    .build();
}

function onOpenLabelsAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(LabelsUI.buildLabelsCard(lang, 'all', 0)))
    .build();
}

function onOpenSettingsAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(SettingsUI.buildSettingsCard(lang)))
    .build();
}

function onUniversalHomeAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newUniversalActionResponseBuilder()
    .displayAddOnCards([HomeUI.buildHomeCard(lang)])
    .build();
}

function onUniversalLabelsAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newUniversalActionResponseBuilder()
    .displayAddOnCards([LabelsUI.buildLabelsCard(lang, 'all', 0)])
    .build();
}

function onUniversalSettingsAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newUniversalActionResponseBuilder()
    .displayAddOnCards([SettingsUI.buildSettingsCard(lang)])
    .build();
}

// ============================================================
// 3. Home & Contextual Message Actions
// ============================================================

function onToggleAutoClassify(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var wantEnabled = form.auto_enabled === 'true';
  var cfg = ConfigManager.getConfig();

  if (wantEnabled) {
    var binding = Security.checkKeyHostBinding(cfg.api.baseUrl, false);
    if (!Security.hasPrimaryApiKey() || !cfg.api.model || !binding.ok || !cfg.aiDataConsent || !cfg.aiDataConsent.accepted) {
      return CardService.newActionResponseBuilder()
        .setNotification(CardService.newNotification().setText(I18n.t('needValidApiMsg', lang)))
        .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildHomeCard(lang)))
        .build();
    }
    if (!StateManager.isInitialized()) {
      Scheduler.initializeBaseline({ dryRun: cfg.dryRun });
    }
  }

  var updated = ConfigManager.saveConfig({ enabled: wantEnabled });
  Scheduler.syncTrigger(updated.enabled, updated.checkIntervalHours);

  var msg = updated.enabled
    ? I18n.t('autoEnabledMsg', lang, { n: updated.checkIntervalHours })
    : I18n.t('autoPausedMsg', lang);

  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(msg))
    .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildHomeCard(lang)))
    .build();
}

function onCheckNowAction(e) {
  var lang = I18n.resolveLanguage(e);
  var result = Scheduler.runScheduledCheck({ manualTrigger: true });
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(result.message || result.status))
    .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildHomeCard(lang)))
    .build();
}

function onManualClassifyMessage(e) {
  var lang = I18n.resolveLanguage(e);
  var params = (e && e.parameters) || {};
  var messageId = params.messageId || '';
  var isDryRun = params.dryRun === 'true';

  var result = Scheduler.processSingleMessage(messageId, {
    isManual: true,
    dryRun: isDryRun
  });

  var note = (result.status === 'error' || result.status === 'locked' || result.status === 'deferred_budget')
    ? (result.error || result.message || 'Error')
    : ((result.matchedLabelNames && result.matchedLabelNames.length > 0)
      ? (isDryRun ? '[' + I18n.t('statusDryRunTag', lang) + '] ' : '') + result.matchedLabelNames.join(', ')
      : I18n.t('manualNoMatch', lang));

  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(note))
    .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildMessageContextCard(messageId, lang, result)))
    .build();
}

function onAddAiSkipLabelAction(e) {
  var lang = I18n.resolveLanguage(e);
  var messageId = (e && e.parameters && e.parameters.messageId) || '';
  if (messageId) {
    LabelManager.addSkipLabelToMessage(messageId);
  }
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(I18n.t('aiSkipAddedMsg', lang)))
    .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildMessageContextCard(messageId, lang, null)))
    .build();
}

// ============================================================
// 4. First-Time 3-Step Onboarding Actions
// ============================================================

function onOpenOnboardingStep1(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildOnboardingStep1Card(lang)))
    .build();
}

function onOnboardingLanguageChange(e) {
  var form = (e && e.formInput) || {};
  var newLang = form.language === 'en' ? 'en' : 'zh-CN';
  var newStyle = newLang === 'en' ? 'en' : 'zh';
  // Preserve unsaved URL/model inputs when switching language
  ConfigManager.saveConfig({
    language: newLang,
    labelNamingStyle: newStyle,
    api: {
      provider: form.provider || undefined,
      baseUrl: form.baseUrl !== undefined ? form.baseUrl : undefined,
      model: form.model !== undefined ? form.model : undefined
    }
  });
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildOnboardingStep1Card(newLang)))
    .build();
}

function onOnboardingProviderChange(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var preset = ConfigManager.getPresetById(form.provider);
  if (preset) {
    ConfigManager.saveConfig({
      api: {
        provider: preset.id,
        baseUrl: preset.baseUrl || '',
        model: preset.defaultModel || '',
        useJsonMode: preset.useJsonMode
      }
    });
  }
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildOnboardingStep1Card(lang)))
    .build();
}

function onOnboardingStep1Submit(e) {
  var form = (e && e.formInput) || {};
  var lang = form.language === 'en' ? 'en' : (form.language === 'zh-CN' ? 'zh-CN' : I18n.resolveLanguage(e));
  var defaultStyle = lang === 'en' ? 'en' : 'zh';
  var baseUrl = String(form.baseUrl || '').trim();
  var model = String(form.model || '').trim();

  if (form.apiKey && String(form.apiKey).trim()) {
    Security.setPrimaryApiKey(form.apiKey, baseUrl);
  }

  var consentAccepted = form.aiDataConsent === 'true';
  ConfigManager.saveConfig({
    language: lang,
    labelNamingStyle: defaultStyle,
    api: {
      provider: form.provider || 'openai',
      baseUrl: baseUrl,
      model: model
    }
  });
  ConfigManager.recordAiDataConsent(consentAccepted, Security.safeExtractHost(baseUrl));

  if (!consentAccepted) {
    return CardService.newActionResponseBuilder()
      .setNotification(CardService.newNotification().setText(I18n.t('consentRequiredMsg', lang)))
      .setNavigation(CardService.newNavigation().updateCard(
        HomeUI.buildOnboardingStep1Card(lang, I18n.t('consentRequiredMsg', lang))
      ))
      .build();
  }

  // Test connection is required before enabling automation in onboarding
  var testRes = AIService.testConnection();
  if (!testRes.ok) {
    return CardService.newActionResponseBuilder()
      .setNotification(CardService.newNotification().setText(testRes.message))
      .setNavigation(CardService.newNavigation().updateCard(
        HomeUI.buildOnboardingStep1Card(lang, testRes.message)
      ))
      .build();
  }

  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(LabelsUI.buildInitPlanCard(lang, 'hybrid', defaultStyle, true)))
    .build();
}

function onOpenOnboardingStep2(e) {
  var lang = I18n.resolveLanguage(e);
  var cfg = ConfigManager.getConfig();
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(
      LabelsUI.buildInitPlanCard(lang, cfg.labelMode, cfg.labelNamingStyle, true)
    ))
    .build();
}

function onOnboardingComplete(e) {
  var lang = I18n.resolveLanguage(e);
  Scheduler.initializeBaseline({ dryRun: false });
  var cfg = ConfigManager.saveConfig({ enabled: true });
  Scheduler.syncTrigger(true, cfg.checkIntervalHours);

  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(I18n.t('autoEnabledMsg', lang, { n: cfg.checkIntervalHours })))
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(HomeUI.buildHomeCard(lang)))
    .build();
}

// ============================================================
// 5. Labels Management Actions (with filter & pagination)
// ============================================================

function onLabelsFilterChange(e) {
  var lang = I18n.resolveLanguage(e);
  var filter = (e && e.formInput && e.formInput.labelFilter) || 'all';
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(LabelsUI.buildLabelsCard(lang, filter, 0)))
    .build();
}

function onLabelsPageChange(e) {
  var lang = I18n.resolveLanguage(e);
  var params = (e && e.parameters) || {};
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(
      LabelsUI.buildLabelsCard(lang, params.filter || 'all', parseInt(params.page, 10) || 0)
    ))
    .build();
}

function onSyncLabelsAction(e) {
  var lang = I18n.resolveLanguage(e);
  var res = LabelManager.syncLabelsWithGmail();
  var msg = I18n.t('labelsSyncedMsg', lang, {
    renamed: res.renamedCount,
    added: res.addedCount
  });
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(msg))
    .setNavigation(CardService.newNavigation().updateCard(LabelsUI.buildLabelsCard(lang, 'all', 0)))
    .build();
}

function onOpenLabelOptionsAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(LabelsUI.buildLabelOptionsCard(lang)))
    .build();
}

function onOpenLabelDetailAction(e) {
  var lang = I18n.resolveLanguage(e);
  var gmailLabelId = (e && e.parameters && e.parameters.gmailLabelId) || '';
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(LabelsUI.buildLabelDetailCard(gmailLabelId, lang)))
    .build();
}

function onSaveLabelDetailAction(e) {
  var lang = I18n.resolveLanguage(e);
  var gmailLabelId = (e && e.parameters && e.parameters.gmailLabelId) || '';
  var form = (e && e.formInput) || {};
  LabelManager.updateLabelSetting(gmailLabelId, {
    enabled: form.label_enabled === 'true',
    description: form.description || '',
    automationLevel: form.automationLevel || 'label_only'
  });
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(I18n.t('savedOk', lang)))
    .setNavigation(CardService.newNavigation().popCard().updateCard(LabelsUI.buildLabelsCard(lang, 'all', 0)))
    .build();
}

function onOpenAddLabelAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(LabelsUI.buildAddLabelCard(lang)))
    .build();
}

function onCreateCustomLabelAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  try {
    LabelManager.addCustomLabel(form.newLabelName, form.newLabelDesc, form.automationLevel || 'label_only');
    return CardService.newActionResponseBuilder()
      .setNotification(CardService.newNotification().setText(I18n.t('labelCreatedMsg', lang)))
      .setNavigation(CardService.newNavigation().popToRoot().updateCard(LabelsUI.buildLabelsCard(lang, 'all', 0)))
      .build();
  } catch (err) {
    return CardService.newActionResponseBuilder()
      .setNotification(CardService.newNotification().setText(err.message))
      .build();
  }
}

function onOpenLabelInitPlanAction(e) {
  var lang = I18n.resolveLanguage(e);
  var cfg = ConfigManager.getConfig();
  var fromOnboarding = e && e.parameters && e.parameters.fromOnboarding === 'true';
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(
      LabelsUI.buildInitPlanCard(lang, cfg.labelMode, cfg.labelNamingStyle, fromOnboarding)
    ))
    .build();
}

function onRefreshInitPlanAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var fromOnboarding = e && e.parameters && e.parameters.fromOnboarding === 'true';
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(
      LabelsUI.buildInitPlanCard(lang, form.labelMode, form.labelNamingStyle, fromOnboarding)
    ))
    .build();
}

function onConfirmInitPlanAction(e) {
  var lang = I18n.resolveLanguage(e);
  var params = (e && e.parameters) || {};
  var formInputs = (e && e.formInputs) || {};
  var fromOnboarding = params.fromOnboarding === 'true';
  var mode = params.mode || 'hybrid';
  var namingStyle = params.namingStyle || (lang === 'en' ? 'en' : 'zh');

  var plan = LabelManager.buildInitializationPlan(mode, namingStyle, lang);
  var confirmedCreateKeys = Array.isArray(formInputs.confirmedCreateKeys) ? formInputs.confirmedCreateKeys : [];
  var confirmedExtraIds = Array.isArray(formInputs.confirmedExtraIds) ? formInputs.confirmedExtraIds : [];

  LabelManager.applyInitializationPlan(plan, confirmedCreateKeys, confirmedExtraIds);

  if (fromOnboarding) {
    return CardService.newActionResponseBuilder()
      .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildOnboardingStep3Card(lang)))
      .build();
  }

  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(I18n.t('savedOk', lang)))
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(LabelsUI.buildLabelsCard(lang, 'all', 0)))
    .build();
}

// ============================================================
// 6. Settings & Advanced Tool Secondary Card Actions
// ============================================================

function onSettingsProviderChange(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var preset = ConfigManager.getPresetById(form.provider);
  if (preset) {
    ConfigManager.saveConfig({
      api: {
        provider: preset.id,
        baseUrl: preset.baseUrl || '',
        model: preset.defaultModel || '',
        useJsonMode: preset.useJsonMode
      }
    });
  }
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildSettingsCard(lang)))
    .build();
}

function onSaveBasicSettingsAction(e) {
  var form = (e && e.formInput) || {};
  var cfg = ConfigManager.getConfig();
  var newLang = form.language === 'en' ? 'en' : 'zh-CN';
  var baseUrl = String(form.baseUrl || '').trim();

  var nextStyle = cfg.labelNamingStyle;
  if (newLang !== cfg.language && cfg.labelNamingStyle !== 'bilingual') {
    nextStyle = newLang === 'en' ? 'en' : 'zh';
  }

  // Bind new API Key strictly to the target Base URL host
  if (form.apiKey && String(form.apiKey).trim()) {
    Security.setPrimaryApiKey(form.apiKey, baseUrl);
    if (cfg.aiDataConsent && cfg.aiDataConsent.accepted) {
      ConfigManager.recordAiDataConsent(true, Security.safeExtractHost(baseUrl));
    }
  }

  var chosenModel = (form.pickedModel && String(form.pickedModel).trim())
    ? String(form.pickedModel).trim()
    : String(form.model || '').trim();
  var nextHours = parseInt(form.checkIntervalHours, 10) || cfg.checkIntervalHours;

  var saved = ConfigManager.saveConfig({
    language: newLang,
    labelNamingStyle: nextStyle,
    checkIntervalHours: nextHours,
    api: {
      provider: form.provider || cfg.api.provider,
      baseUrl: baseUrl,
      model: chosenModel
    }
  });

  if (newLang !== cfg.language) {
    LabelManager.localizeDefaultGmailLabelNames(newLang, nextStyle);
  }

  if (saved.enabled) {
    Scheduler.syncTrigger(true, saved.checkIntervalHours);
  }

  var binding = Security.checkKeyHostBinding(saved.api.baseUrl, false);
  var banner = (!binding.ok && binding.hostMismatch)
    ? {
      kind: 'warning',
      text: I18n.t('apiKeyHostChangedWarn', newLang, {
        newHost: binding.targetHost || '-',
        oldHost: binding.boundHost || '-'
      })
    }
    : { kind: 'success', text: I18n.t('savedOk', newLang) };

  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(banner.text))
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildSettingsCard(newLang, banner)))
    .build();
}

function onTestConnectionAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var cfg = ConfigManager.getConfig();
  var baseUrl = String(form.baseUrl || cfg.api.baseUrl || '').trim();
  var typedKey = form.apiKey && String(form.apiKey).trim() ? String(form.apiKey).trim() : '';

  if (typedKey) {
    Security.setPrimaryApiKey(typedKey, baseUrl);
  }

  var chosenModel = (form.pickedModel && String(form.pickedModel).trim())
    ? String(form.pickedModel).trim()
    : String(form.model || cfg.api.model || '').trim();

  var res = AIService.testConnection({
    baseUrl: baseUrl,
    model: chosenModel
  });

  var banner = { kind: res.ok ? 'success' : 'error', text: res.message };
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(res.message))
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildSettingsCard(lang, banner)))
    .build();
}

function onFetchModelsAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var cfg = ConfigManager.getConfig();
  var baseUrl = String(form.baseUrl || cfg.api.baseUrl || '').trim();

  if (form.apiKey && String(form.apiKey).trim()) {
    Security.setPrimaryApiKey(form.apiKey, baseUrl);
  }

  var res = AIService.fetchModels({ baseUrl: baseUrl });
  var banner = { kind: res.ok ? 'success' : 'warning', text: res.message };
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(res.message))
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildSettingsCard(lang, banner)))
    .build();
}

// --- Advanced Tool: Usage & Budget ---

function onOpenUsageBudgetAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(SettingsUI.buildUsageBudgetCard(lang)))
    .build();
}

function onSaveUsageBudgetAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  ConfigManager.saveConfig({
    dailyTokenBudget: form.dailyTokenBudget,
    maxBodyChars: form.maxBodyChars,
    bufferSeconds: form.bufferSeconds
  });
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(I18n.t('savedOk', lang)))
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildUsageBudgetCard(lang)))
    .build();
}

// --- Advanced Tool: Privacy & Safety ---

function onOpenPrivacySecurityAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(SettingsUI.buildPrivacySecurityCard(lang)))
    .build();
}

function onSavePrivacySecurityAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var cfg = ConfigManager.getConfig();
  ConfigManager.saveConfig({
    dryRun: form.dryRun === 'true',
    allowMultiLabel: form.allowMultiLabel === 'true',
    skipAlreadyLabeled: form.skipAlreadyLabeled === 'true',
    skipArchived: form.skipArchived === 'true',
    skipRead: form.skipRead === 'true',
    sensitiveEmailExclusion: form.sensitiveEmailExclusion === 'true',
    addNeedsReviewLabel: form.addNeedsReviewLabel === 'true',
    shortReplyContextEnabled: form.shortReplyContextEnabled === 'true',
    excludedSenders: form.excludedSenders || '',
    customPrompt: form.customPrompt || '',
    api: {
      useJsonMode: form.useJsonMode === 'true'
    }
  });
  ConfigManager.recordAiDataConsent(form.aiDataConsent === 'true', Security.safeExtractHost(cfg.api.baseUrl));

  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(I18n.t('savedOk', lang)))
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildPrivacySecurityCard(lang)))
    .build();
}

// --- Advanced Tool: Historical Batch ---

function onOpenBatchAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(SettingsUI.buildBatchCard(lang)))
    .build();
}

function onStartBatchAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var state = Scheduler.startBatchJob({
    timeRange: form.timeRange || '7d',
    labelFilter: form.labelFilter || '',
    customQuery: form.customQuery || '',
    maxCount: form.maxCount || 30,
    dryRun: form.batchDryRun === 'true'
  });
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(state.lastMessage || state.status))
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildBatchCard(lang)))
    .build();
}

function onBatchNextStepAction(e) {
  var lang = I18n.resolveLanguage(e);
  var state = Scheduler.runNextBatchStep();
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(state.lastMessage || state.status))
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildBatchCard(lang)))
    .build();
}

function onBatchPauseAction(e) {
  var lang = I18n.resolveLanguage(e);
  var state = Scheduler.pauseBatchJob();
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(state.lastMessage))
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildBatchCard(lang)))
    .build();
}

function onBatchResumeAction(e) {
  var lang = I18n.resolveLanguage(e);
  var state = Scheduler.resumeBatchJob();
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(state.lastMessage))
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildBatchCard(lang)))
    .build();
}

function onBatchRetryAction(e) {
  var lang = I18n.resolveLanguage(e);
  var state = Scheduler.retryFailedBatch();
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(state.lastMessage))
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildBatchCard(lang)))
    .build();
}

function onBatchResetAction(e) {
  var lang = I18n.resolveLanguage(e);
  Scheduler.resetBatchJob();
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildBatchCard(lang)))
    .build();
}

// --- Advanced Tool: Logs, Backup API, Import/Export ---

function onOpenLogsAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(SettingsUI.buildLogsCard(lang)))
    .build();
}

function onClearLogsAction(e) {
  var lang = I18n.resolveLanguage(e);
  AppLogger.clearLogs();
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(I18n.t('logsClearedMsg', lang)))
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildLogsCard(lang)))
    .build();
}

function onOpenBackupApiAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(SettingsUI.buildBackupApiCard(lang)))
    .build();
}

function onSaveBackupApiAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var backupUrl = String(form.backupBaseUrl || '').trim();
  if (form.backupApiKey && String(form.backupApiKey).trim()) {
    Security.setBackupApiKey(form.backupApiKey, backupUrl);
  }
  ConfigManager.saveConfig({
    backupApi: {
      authorizedByUser: form.backupAuthorized === 'true',
      enabled: form.backupEnabled === 'true',
      baseUrl: backupUrl,
      model: form.backupModel || ''
    }
  });
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(I18n.t('savedOk', lang)))
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildBackupApiCard(lang)))
    .build();
}

function onOpenImportExportAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(SettingsUI.buildImportExportCard(lang)))
    .build();
}

function onImportConfigAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  try {
    var parsed = JSON.parse(String(form.importJson || ''));
    ConfigManager.importSafeConfig(parsed);
    return CardService.newActionResponseBuilder()
      .setNotification(CardService.newNotification().setText(I18n.t('importSuccessMsg', lang)))
      .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildImportExportCard(lang)))
      .build();
  } catch (err) {
    return CardService.newActionResponseBuilder()
      .setNotification(CardService.newNotification().setText(err.message))
      .build();
  }
}

// --- Advanced Tool: Reset & Clear Plugin Data ---

function onOpenResetDataAction(e) {
  var lang = I18n.resolveLanguage(e);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(SettingsUI.buildResetDataCard(lang)))
    .build();
}

function onStopAutomationAction(e) {
  var lang = I18n.resolveLanguage(e);
  Scheduler.stopAutomationAndDeleteTriggers();
  var msg = I18n.t('stoppedAllMsg', lang);
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(msg))
    .setNavigation(CardService.newNavigation().updateCard(
      SettingsUI.buildResetDataCard(lang, { kind: 'success', text: msg })
    ))
    .build();
}

function onClearAllApiKeysAction(e) {
  var lang = I18n.resolveLanguage(e);
  Security.clearAllApiKeys();
  var msg = I18n.t('keysClearedMsg', lang);
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(msg))
    .setNavigation(CardService.newNavigation().updateCard(
      SettingsUI.buildResetDataCard(lang, { kind: 'success', text: msg })
    ))
    .build();
}

function onResetConfigAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  if (form.confirmDanger !== 'true') {
    var warn = I18n.t('dangerConfirmRequired', lang);
    return CardService.newActionResponseBuilder()
      .setNotification(CardService.newNotification().setText(warn))
      .setNavigation(CardService.newNavigation().updateCard(
        SettingsUI.buildResetDataCard(lang, { kind: 'warning', text: warn })
      ))
      .build();
  }
  Scheduler.resetConfiguration();
  var msg = I18n.t('configResetMsg', lang);
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(msg))
    .setNavigation(CardService.newNavigation().updateCard(
      SettingsUI.buildResetDataCard(lang, { kind: 'success', text: msg })
    ))
    .build();
}

function onWipeAllDataAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  if (form.confirmDanger !== 'true') {
    var warn = I18n.t('dangerConfirmRequired', lang);
    return CardService.newActionResponseBuilder()
      .setNotification(CardService.newNotification().setText(warn))
      .setNavigation(CardService.newNavigation().updateCard(
        SettingsUI.buildResetDataCard(lang, { kind: 'warning', text: warn })
      ))
      .build();
  }
  Scheduler.wipeAllPluginData();
  var msg = I18n.t('dataWipedMsg', lang);
  return CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(msg))
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(HomeUI.buildOnboardingStep1Card(lang)))
    .build();
}
