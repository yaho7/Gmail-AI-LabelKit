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
      var warnMsg = I18n.t('needValidApiMsg', lang);
      return CardService.newActionResponseBuilder()
        .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildHomeCard(lang, { kind: 'warning', text: warnMsg })))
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
    .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildHomeCard(lang, { kind: updated.enabled ? 'success' : 'info', text: msg })))
    .build();
}

function onCheckNowAction(e) {
  var lang = I18n.resolveLanguage(e);
  var result = Scheduler.runScheduledCheck({ manualTrigger: true });
  var note = result.message || result.status;
  var bannerKind = (result.status === 'error' || result.status === 'locked') ? 'warning' : 'success';
  var builder = CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildHomeCard(lang, { kind: bannerKind, text: note })));
  if (result && result.classified > 0) {
    builder.setStateChanged(true);
  }
  return builder.build();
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

  var builder = CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildMessageContextCard(messageId, lang, result)));

  // Signal Gmail host that underlying message labels changed (clears contextual add-on cache)
  if (result && !result.dryRun && result.modified) {
    builder.setStateChanged(true);
  }
  return builder.build();
}

function onAddAiSkipLabelAction(e) {
  var lang = I18n.resolveLanguage(e);
  var messageId = (e && e.parameters && e.parameters.messageId) || '';
  if (messageId) {
    LabelManager.addSkipLabelToMessage(messageId);
  }
  return CardService.newActionResponseBuilder()
    .setStateChanged(true)
    .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildMessageContextCard(messageId, lang, null)))
    .build();
}

function onResyncSingleMessageCategoryAction(e) {
  var lang = I18n.resolveLanguage(e);
  var params = (e && e.parameters) || {};
  var messageId = params.messageId || '';
  var targetCategory = params.targetCategory || '';
  var res = Scheduler.resyncSingleMessageCategory(messageId, {
    targetCategory: targetCategory
  });
  var catName = I18n.formatGmailCategoryPlainName(res.targetGmailCategory || targetCategory, lang) || (res.targetGmailCategory || targetCategory);
  var note = res && res.verified
    ? I18n.t('resyncCatSuccessMsg', lang, { cat: catName })
    : res && res.status === 'still_in_primary'
      ? I18n.t('gmailCatVerifyStillInPrimary', lang)
      : I18n.t('resyncCatFailMsg', lang, { status: (res && res.status) || 'error' });

  var builder = CardService.newActionResponseBuilder()
    .setNotification(CardService.newNotification().setText(note))
    .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildMessageContextCard(messageId, lang, null)));
  if (res && res.modified && !res.dryRun) {
    builder.setStateChanged(true);
  }
  return builder.build();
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
  // Preserve unsaved URL/model/consent inputs when switching language
  ConfigManager.saveConfig({
    language: newLang,
    labelNamingStyle: newStyle,
    api: {
      provider: form.provider || undefined,
      baseUrl: form.baseUrl !== undefined ? form.baseUrl : undefined,
      model: form.model !== undefined ? form.model : undefined
    }
  });
  if (form.aiDataConsent === 'true') {
    ConfigManager.recordAiDataConsent(true, Security.safeExtractHost(form.baseUrl || ''));
  }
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
  if (form.aiDataConsent === 'true') {
    ConfigManager.recordAiDataConsent(true, Security.safeExtractHost((preset && preset.baseUrl) || ''));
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
  var form = (e && e.formInput) || {};
  var formInputs = (e && e.formInputs) || {};
  var hasFormSubmission = Object.keys(form).length > 0 || Object.keys(formInputs).length > 0;
  var current = ConfigManager.getConfig();
  var chosenHours = form.checkIntervalHours ? parseInt(form.checkIntervalHours, 10) : current.checkIntervalHours;
  var onlyPrimary = hasFormSubmission
    ? (form.onlyPrimaryCategory === 'true')
    : (current.onlyPrimaryCategory !== false);
  var gmailCatFallback = hasFormSubmission
    ? (form.gmailCategoryFallbackEnabled === 'true')
    : (current.gmailCategoryFallbackEnabled !== false);
  var enabledTabs = hasFormSubmission
    ? (Array.isArray(formInputs.enabledGmailCategoryTabs) ? formInputs.enabledGmailCategoryTabs : [])
    : (Array.isArray(current.enabledGmailCategoryTabs) ? current.enabledGmailCategoryTabs : ConfigManager.DEFAULT_ENABLED_GMAIL_TABS);
  Scheduler.initializeBaseline({ dryRun: false });
  var cfg = ConfigManager.saveConfig({
    enabled: true,
    checkIntervalHours: chosenHours || current.checkIntervalHours,
    onlyPrimaryCategory: onlyPrimary,
    gmailCategoryFallbackEnabled: gmailCatFallback,
    enabledGmailCategoryTabs: enabledTabs
  });
  Scheduler.syncTrigger(true, cfg.checkIntervalHours);

  var msg = I18n.t('autoEnabledMsg', lang, { n: cfg.checkIntervalHours });
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(HomeUI.buildHomeCard(lang, { kind: 'success', text: msg })))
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
    renamed: res.renamedCount + (res.colorSyncedCount || 0),
    added: res.addedCount
  });
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(
      LabelsUI.buildLabelsCard(lang, 'all', 0, { kind: 'success', text: msg })
    ))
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
  var params = (e && e.parameters) || {};
  var gmailLabelId = params.gmailLabelId || '';
  var returnFilter = params.filter || 'all';
  var returnPage = parseInt(params.page, 10) || 0;
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().pushCard(
      LabelsUI.buildLabelDetailCard(gmailLabelId, lang, returnFilter, returnPage)
    ))
    .build();
}

function onSaveLabelDetailAction(e) {
  var lang = I18n.resolveLanguage(e);
  var params = (e && e.parameters) || {};
  var gmailLabelId = params.gmailLabelId || '';
  var returnFilter = params.filter || 'all';
  var returnPage = parseInt(params.page, 10) || 0;
  var form = (e && e.formInput) || {};
  var labelUpdates = {
    enabled: form.label_enabled === 'true',
    description: form.description || '',
    automationLevel: form.automationLevel || 'label_only'
  };
  if (form.gmailCategory !== undefined) {
    labelUpdates.gmailCategory = form.gmailCategory || '';
    labelUpdates.gmailCategoryExplicitNone = !labelUpdates.gmailCategory;
  }
  LabelManager.updateLabelSetting(gmailLabelId, labelUpdates);

  var gmailChanged = false;
  if (form.labelName !== undefined || form.iconPresetId !== undefined) {
    try {
      var renameRes = LabelManager.renameLabelWithIcon(gmailLabelId, form.labelName, form.iconPresetId);
      if (renameRes && renameRes.renamed) {
        gmailChanged = true;
      }
    } catch (renameErr) {
      return CardService.newActionResponseBuilder()
        .setNotification(CardService.newNotification().setText(renameErr.message || String(renameErr)))
        .build();
    }
  }

  if (form.colorPresetId && form.colorPresetId !== 'keep') {
    LabelManager.applyColorPresetToLabel(gmailLabelId, form.colorPresetId);
    gmailChanged = true;
  }
  var builder = CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().popCard().updateCard(
      LabelsUI.buildLabelsCard(lang, returnFilter, returnPage, { kind: 'success', text: I18n.t('savedOk', lang) })
    ));
  if (gmailChanged) builder.setStateChanged(true);
  return builder.build();
}

function onToggleLabelIconsAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var wantIcons = form.labelIconsEnabled === 'true';
  var cfg = ConfigManager.getConfig();
  var res = LabelManager.localizeDefaultGmailLabelNames(cfg.language, cfg.labelNamingStyle, wantIcons);
  var msg = wantIcons
    ? I18n.t('labelIconsEnabledMsg', lang, { n: res.renamedCount })
    : I18n.t('labelIconsDisabledMsg', lang, { n: res.renamedCount });
  return CardService.newActionResponseBuilder()
    .setStateChanged(true)
    .setNavigation(CardService.newNavigation().updateCard(
      LabelsUI.buildLabelOptionsCard(lang, { kind: 'success', text: msg })
    ))
    .build();
}

function onApplyDefaultColorsAction(e) {
  var lang = I18n.resolveLanguage(e);
  var res = LabelManager.applyRecommendedColorsToDefaults();
  var msg = I18n.t('colorsAppliedMsg', lang, { n: res.updatedCount });
  return CardService.newActionResponseBuilder()
    .setStateChanged(true)
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(
      LabelsUI.buildLabelsCard(lang, 'all', 0, { kind: 'success', text: msg })
    ))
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
    var iconPreset = form.iconPresetId ? LabelManager.getIconPresetById(form.iconPresetId) : null;
    var finalName = iconPreset && iconPreset.icon
      ? LabelManager.applyIconToLabelName(form.newLabelName, iconPreset.icon)
      : form.newLabelName;
    LabelManager.addCustomLabel(
      finalName,
      form.newLabelDesc,
      form.automationLevel || 'label_only',
      form.colorPresetId || '',
      form.gmailCategory || ''
    );
    return CardService.newActionResponseBuilder()
      .setStateChanged(true)
      .setNavigation(CardService.newNavigation().popToRoot().updateCard(
        LabelsUI.buildLabelsCard(lang, 'all', 0, { kind: 'success', text: I18n.t('labelCreatedMsg', lang) })
      ))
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
  var includeIcons = form.labelIconsEnabled === 'true';
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(
      LabelsUI.buildInitPlanCard(lang, form.labelMode, form.labelNamingStyle, fromOnboarding, includeIcons)
    ))
    .build();
}

function onConfirmInitPlanAction(e) {
  var lang = I18n.resolveLanguage(e);
  var params = (e && e.parameters) || {};
  var form = (e && e.formInput) || {};
  var formInputs = (e && e.formInputs) || {};
  var fromOnboarding = params.fromOnboarding === 'true';
  var mode = params.mode || 'hybrid';
  var namingStyle = params.namingStyle || (lang === 'en' ? 'en' : 'zh');
  var includeIcons = params.includeIcons !== undefined
    ? params.includeIcons === 'true'
    : (form.labelIconsEnabled !== undefined ? form.labelIconsEnabled === 'true' : undefined);

  var plan = LabelManager.buildInitializationPlan(mode, namingStyle, lang, includeIcons);
  var confirmedCreateKeys = Array.isArray(formInputs.confirmedCreateKeys) ? formInputs.confirmedCreateKeys : [];
  var confirmedExtraIds = Array.isArray(formInputs.confirmedExtraIds) ? formInputs.confirmedExtraIds : [];

  LabelManager.applyInitializationPlan(plan, confirmedCreateKeys, confirmedExtraIds);

  if (fromOnboarding) {
    return CardService.newActionResponseBuilder()
      .setNavigation(CardService.newNavigation().updateCard(HomeUI.buildOnboardingStep3Card(lang)))
      .build();
  }

  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().popToRoot().updateCard(
      LabelsUI.buildLabelsCard(lang, 'all', 0, { kind: 'success', text: I18n.t('savedOk', lang) })
    ))
    .build();
}

// ============================================================
// 6. Settings & Advanced Tool Secondary Card Actions
// ============================================================

function onSettingsProviderChange(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var preset = ConfigManager.getPresetById(form.provider);
  // Clear cached model list from previous provider to prevent picking mismatched model IDs
  StateManager.setCachedModels([]);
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

function onSettingsModelPickAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var picked = String(form.pickedModel || '').trim();
  var draft = {
    provider: form.provider,
    baseUrl: form.baseUrl !== undefined ? String(form.baseUrl).trim() : undefined,
    model: picked || String(form.model || '').trim(),
    checkIntervalHours: form.checkIntervalHours,
    language: form.language
  };
  var banner = picked
    ? { kind: 'info', text: I18n.t('modelPickedMsg', lang, { model: picked }) }
    : null;
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildSettingsCard(lang, banner, draft)))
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

  // Bind new API Key strictly to the target Base URL host; NEVER silently transfer data consent to a new host!
  var targetHost = Security.safeExtractHost(baseUrl);
  var prevConsentedHost = (cfg.aiDataConsent && cfg.aiDataConsent.consentedHost)
    ? String(cfg.aiDataConsent.consentedHost).trim().toLowerCase()
    : '';
  if (form.apiKey && String(form.apiKey).trim()) {
    Security.setPrimaryApiKey(form.apiKey, baseUrl);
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
  var consentHostMismatch = Boolean(
    saved.aiDataConsent && saved.aiDataConsent.accepted === true &&
    targetHost && prevConsentedHost && targetHost !== prevConsentedHost
  );
  var banner;
  if (!binding.ok && binding.hostMismatch) {
    banner = {
      kind: 'warning',
      text: I18n.t('apiKeyHostChangedWarn', newLang, {
        newHost: binding.targetHost || '-',
        oldHost: binding.boundHost || '-'
      })
    };
  } else if (consentHostMismatch) {
    banner = {
      kind: 'warning',
      text: newLang === 'en'
        ? ('Saved. AI provider host changed to ' + targetHost + '; please re-authorize data consent in Privacy & Safety.')
        : ('已保存。AI 服务商域名已变更为 ' + targetHost + '，请前往“隐私与安全”重新确认第三方传输授权。')
    };
  } else {
    banner = { kind: 'success', text: I18n.t('savedOk', newLang) };
  }

  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildSettingsCard(newLang, banner)))
    .build();
}

function onTestConnectionAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var cfg = ConfigManager.getConfig();
  var baseUrl = String(form.baseUrl !== undefined ? form.baseUrl : (cfg.api.baseUrl || '')).trim();
  var typedKey = form.apiKey && String(form.apiKey).trim() ? String(form.apiKey).trim() : '';

  var chosenModel = (form.pickedModel && String(form.pickedModel).trim())
    ? String(form.pickedModel).trim()
    : String(form.model !== undefined ? form.model : (cfg.api.model || '')).trim();

  // Pass typedKey transiently so testing never clobbers the user's saved production API key
  var testParams = {
    baseUrl: baseUrl,
    model: chosenModel
  };
  if (typedKey) testParams.apiKey = typedKey;
  var res = AIService.testConnection(testParams);

  var draft = {
    provider: form.provider || cfg.api.provider,
    baseUrl: baseUrl,
    model: chosenModel,
    checkIntervalHours: form.checkIntervalHours || cfg.checkIntervalHours,
    language: form.language || cfg.language
  };
  var banner = { kind: res.ok ? 'success' : 'error', text: res.message };
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildSettingsCard(lang, banner, draft)))
    .build();
}

function onFetchModelsAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var cfg = ConfigManager.getConfig();
  var baseUrl = String(form.baseUrl !== undefined ? form.baseUrl : (cfg.api.baseUrl || '')).trim();
  var typedKey = form.apiKey && String(form.apiKey).trim() ? String(form.apiKey).trim() : '';

  var fetchParams = { baseUrl: baseUrl };
  if (typedKey) fetchParams.apiKey = typedKey;
  var res = AIService.fetchModels(fetchParams);
  var draft = {
    provider: form.provider || cfg.api.provider,
    baseUrl: baseUrl,
    model: form.model !== undefined ? String(form.model).trim() : (cfg.api.model || ''),
    checkIntervalHours: form.checkIntervalHours || cfg.checkIntervalHours,
    language: form.language || cfg.language
  };
  var banner = { kind: res.ok ? 'success' : 'warning', text: res.message };
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildSettingsCard(lang, banner, draft)))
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
    dailyApiCallLimit: form.dailyApiCallLimit,
    maxBodyChars: form.maxBodyChars,
    bufferSeconds: form.bufferSeconds
  });
  var msg = I18n.t('savedOk', lang);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(
      SettingsUI.buildUsageBudgetCard(lang, { kind: 'success', text: msg })
    ))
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
  var formInputs = (e && e.formInputs) || {};
  var cfg = ConfigManager.getConfig();
  var hasTabsField = Array.isArray(formInputs.enabledGmailCategoryTabs);
  var selectedTabs = hasTabsField
    ? formInputs.enabledGmailCategoryTabs
    : (form.skipUpdatesAndForumsCategory === 'true'
      ? ['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS']
      : (Array.isArray(cfg.enabledGmailCategoryTabs) ? cfg.enabledGmailCategoryTabs : ConfigManager.DEFAULT_ENABLED_GMAIL_TABS));
  ConfigManager.saveConfig({
    dryRun: form.dryRun === 'true',
    allowMultiLabel: form.allowMultiLabel === 'true',
    skipAlreadyLabeled: form.skipAlreadyLabeled === 'true',
    skipArchived: form.skipArchived === 'true',
    skipRead: form.skipRead === 'true',
    onlyPrimaryCategory: form.onlyPrimaryCategory === 'true',
    enabledGmailCategoryTabs: selectedTabs,
    gmailCategoryFallbackEnabled: form.gmailCategoryFallbackEnabled === 'true',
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

  var msg = I18n.t('savedOk', lang);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(
      SettingsUI.buildPrivacySecurityCard(lang, { kind: 'success', text: msg })
    ))
    .build();
}

function formatSyncGmailCategoriesBanner(res, lang) {
  if (!res || res.status === 'locked') {
    return { kind: 'warning', text: I18n.t('syncGmailCatLocked', lang) };
  }
  if (res.status === 'no_bound_labels') {
    return { kind: 'warning', text: I18n.t('syncGmailCatNoBound', lang) };
  }
  if (res.moved === 0 && res.skippedConflict === 0 && !res.unchangedByGmail && !res.stillInPrimary) {
    if (res.alreadyInTargetTab && res.sampleTargetCategory) {
      var catShort = I18n.formatGmailCategoryPlainName(res.sampleTargetCategory, lang) || I18n.formatGmailCategoryShort(res.sampleTargetCategory, lang);
      return { kind: 'info', text: I18n.t('syncGmailCatAlreadyInTab', lang, { cat: catShort }) };
    }
    return { kind: 'info', text: I18n.t('syncGmailCatNoneFound', lang) };
  }
  var baseKey = res.dryRun ? 'syncGmailCatDryRunDone' : 'syncGmailCatDone';
  var text = I18n.t(baseKey, lang, { moved: res.moved });
  if (res.skippedConflict > 0) {
    text += I18n.t('syncGmailCatConflictSuffix', lang, { n: res.skippedConflict });
  }
  if (res.unchangedByGmail > 0) {
    text += I18n.t('syncGmailCatUnchangedSuffix', lang, { n: res.unchangedByGmail });
  }
  if (res.stillInPrimary > 0) {
    text += I18n.t('syncGmailCatStillInPrimarySuffix', lang, { n: res.stillInPrimary });
  }
  if (res.hasMore) {
    text += I18n.t('syncGmailCatMoreSuffix', lang);
  }
  return { kind: res.stillInPrimary > 0 || (res.unchangedByGmail > 0 && res.moved === 0) ? 'warning' : (res.dryRun ? 'info' : 'success'), text: text };
}

function onSyncLabelGmailCategoryAction(e) {
  var lang = I18n.resolveLanguage(e);
  var params = (e && e.parameters) || {};
  var gmailLabelId = params.gmailLabelId || '';
  var returnFilter = params.filter || 'all';
  var returnPage = parseInt(params.page || '0', 10) || 0;

  var res = Scheduler.syncLabeledEmailsToGmailCategories({ gmailLabelId: gmailLabelId });
  var banner = formatSyncGmailCategoriesBanner(res, lang);
  var builder = CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(
      LabelsUI.buildLabelDetailCard(gmailLabelId, lang, returnFilter, returnPage, banner)
    ));
  if (res && res.moved > 0 && !res.dryRun) {
    builder.setStateChanged(true);
  }
  return builder.build();
}

function onSyncAllGmailCategoriesAction(e) {
  var lang = I18n.resolveLanguage(e);
  var res = Scheduler.syncLabeledEmailsToGmailCategories({});
  var banner = formatSyncGmailCategoriesBanner(res, lang);
  var builder = CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(
      SettingsUI.buildPrivacySecurityCard(lang, banner)
    ));
  if (res && res.moved > 0 && !res.dryRun) {
    builder.setStateChanged(true);
  }
  return builder.build();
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
    dryRun: form.batchDryRun === 'true',
    autoContinueInBackground: form.batchAutoContinue === 'true'
  });
  var builder = CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildBatchCard(lang)));
  if (!state.dryRun && state.classified > 0) builder.setStateChanged(true);
  return builder.build();
}

function onBatchNextStepAction(e) {
  var lang = I18n.resolveLanguage(e);
  var state = Scheduler.runNextBatchStep();
  var builder = CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildBatchCard(lang)));
  if (!state.dryRun && state.classified > 0) builder.setStateChanged(true);
  return builder.build();
}

function onBatchPauseAction(e) {
  var lang = I18n.resolveLanguage(e);
  Scheduler.pauseBatchJob();
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildBatchCard(lang)))
    .build();
}

function onBatchResumeAction(e) {
  var lang = I18n.resolveLanguage(e);
  Scheduler.resumeBatchJob();
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildBatchCard(lang)))
    .build();
}

function onBatchRetryAction(e) {
  var lang = I18n.resolveLanguage(e);
  Scheduler.retryFailedBatch();
  return CardService.newActionResponseBuilder()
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
    .setNavigation(CardService.newNavigation().pushCard(SettingsUI.buildLogsCard(lang, 'all')))
    .build();
}

function onLogsFilterChange(e) {
  var lang = I18n.resolveLanguage(e);
  var filter = (e && e.formInput && e.formInput.logFilter) || 'all';
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildLogsCard(lang, filter)))
    .build();
}

function onRefreshLogsAction(e) {
  var lang = I18n.resolveLanguage(e);
  var filter = (e && e.parameters && e.parameters.logFilter) || (e && e.formInput && e.formInput.logFilter) || 'all';
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(SettingsUI.buildLogsCard(lang, filter)))
    .build();
}

function onClearLogsAction(e) {
  var lang = I18n.resolveLanguage(e);
  AppLogger.clearLogs();
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(
      SettingsUI.buildLogsCard(lang, 'all', { kind: 'success', text: I18n.t('logsClearedMsg', lang) })
    ))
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
  var backupAuthorized = form.backupAuthorized === 'true';
  if (form.backupApiKey && String(form.backupApiKey).trim()) {
    Security.setBackupApiKey(form.backupApiKey, backupUrl);
  }
  ConfigManager.saveConfig({
    backupApi: {
      authorizedByUser: backupAuthorized,
      enabled: form.backupEnabled === 'true',
      baseUrl: backupUrl,
      model: form.backupModel || '',
      consentedHost: backupAuthorized ? Security.safeExtractHost(backupUrl) : '',
      consentedAt: backupAuthorized ? new Date().toISOString() : ''
    }
  });
  var msg = I18n.t('savedOk', lang);
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(
      SettingsUI.buildBackupApiCard(lang, { kind: 'success', text: msg })
    ))
    .build();
}

function onTestBackupConnectionAction(e) {
  var lang = I18n.resolveLanguage(e);
  var form = (e && e.formInput) || {};
  var cfg = ConfigManager.getConfig();
  var backupUrl = String(form.backupBaseUrl !== undefined ? form.backupBaseUrl : (cfg.backupApi.baseUrl || '')).trim();
  var backupModel = String(form.backupModel !== undefined ? form.backupModel : (cfg.backupApi.model || '')).trim();
  var typedKey = form.backupApiKey && String(form.backupApiKey).trim() ? String(form.backupApiKey).trim() : '';

  var testBackupParams = {
    baseUrl: backupUrl,
    model: backupModel,
    useBackup: true
  };
  if (typedKey) testBackupParams.apiKey = typedKey;
  var res = AIService.testConnection(testBackupParams);

  var draft = {
    authorizedByUser: form.backupAuthorized === 'true',
    enabled: form.backupEnabled === 'true',
    baseUrl: backupUrl,
    model: backupModel
  };
  var banner = { kind: res.ok ? 'success' : 'error', text: res.message };
  return CardService.newActionResponseBuilder()
    .setNavigation(CardService.newNavigation().updateCard(
      SettingsUI.buildBackupApiCard(lang, banner, draft)
    ))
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
    var msg = I18n.t('importSuccessMsg', lang);
    return CardService.newActionResponseBuilder()
      .setNavigation(CardService.newNavigation().updateCard(
        SettingsUI.buildImportExportCard(lang, { kind: 'success', text: msg })
      ))
      .build();
  } catch (err) {
    var errMsg = err && err.message ? err.message : String(err);
    return CardService.newActionResponseBuilder()
      .setNavigation(CardService.newNavigation().updateCard(
        SettingsUI.buildImportExportCard(lang, { kind: 'error', text: errMsg })
      ))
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
