/**
 * AI LabelKit - LabelsUI.gs (UI/UX 2.1)
 * - Clean paginated & filterable Gmail label list (all / enabled / disabled / automated)
 * - Preserves filter & page when editing label details
 * - Displays actual Gmail label colors, distinct category icons, and semantic level tags
 * - Dedicated Label Detail editor card with protected-category safety banner
 * - Low-frequency mode/presets/add-custom tools isolated into secondary cards
 */

var LabelsUI = (function () {
  var PAGE_SIZE = 10;

  function getModeLabel(mode, lang) {
    if (mode === 'existing') return I18n.t('modeExisting', lang);
    if (mode === 'default') return I18n.t('modeDefault', lang);
    return I18n.t('modeHybrid', lang);
  }

  function getModeDesc(mode, lang) {
    if (mode === 'existing') return I18n.t('modeExistingDesc', lang);
    if (mode === 'default') return I18n.t('modeDefaultDesc', lang);
    return I18n.t('modeHybridDesc', lang);
  }

  function buildLabelsCard(lang, filterMode, pageIndex, banner) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var allLabels = cfg.labels || [];
    var filter = filterMode || 'all';
    var page = Math.max(0, parseInt(pageIndex, 10) || 0);

    var enabledCount = 0;
    var automatedCount = 0;
    for (var k = 0; k < allLabels.length; k++) {
      if (allLabels[k].enabled) {
        enabledCount++;
        if (allLabels[k].automationLevel && allLabels[k].automationLevel !== 'label_only') {
          automatedCount++;
        }
      }
    }

    var filtered = allLabels.filter(function (l) {
      if (filter === 'enabled') return Boolean(l.enabled);
      if (filter === 'disabled') return !l.enabled;
      if (filter === 'automated') return Boolean(l.enabled && l.automationLevel && l.automationLevel !== 'label_only');
      return true;
    });

    var totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    if (page >= totalPages) page = totalPages - 1;
    var start = page * PAGE_SIZE;
    var pageItems = filtered.slice(start, start + PAGE_SIZE);

    var filterInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('labelFilterLabel'))
      .setFieldName('labelFilter')
      .addItem(t('filterAll') + ' (' + allLabels.length + ')', 'all', filter === 'all')
      .addItem(t('filterEnabled') + ' (' + enabledCount + ')', 'enabled', filter === 'enabled')
      .addItem(t('filterDisabled') + ' (' + (allLabels.length - enabledCount) + ')', 'disabled', filter === 'disabled')
      .addItem(t('filterAutomated') + ' (' + automatedCount + ')', 'automated', filter === 'automated')
      .setOnChangeAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onLabelsFilterChange'));

    var controlSection = CardService.newCardSection();
    if (banner && banner.text) {
      controlSection.addWidget(UITheme.noticeBanner(banner.kind || 'success', banner.text));
    }
    controlSection.addWidget(filterInput);

    var listHeader = t('labelsSubtitle') + ' (' + filtered.length + ')' +
      (totalPages > 1 ? ' · ' + (page + 1) + '/' + totalPages : '');
    var listSection = CardService.newCardSection().setHeader(listHeader);

    if (pageItems.length === 0) {
      listSection.addWidget(UITheme.emptyState(t('labelsEmpty')));
    } else {
      for (var i = 0; i < pageItems.length; i++) {
        var lbl = pageItems[i];
        var dot = UITheme.gmailColorDot(lbl.colorBg);
        var stateLabel = lbl.enabled ? t('labelEnabled') : t('labelDisabled');
        var levelHtml = lbl.enabled
          ? UITheme.levelTag(lbl.automationLevel, lang)
          : UITheme.muted(stateLabel);
        var nameHtml = lbl.enabled ? UITheme.bold(lbl.name) : UITheme.muted(lbl.name);
        var titleHtml = dot + nameHtml + '  ' + levelHtml;
        var topParts = [stateLabel];
        if (lbl.protectedCategory) {
          topParts.push(lang === 'en' ? 'Protected' : '安全保护');
        }
        if (lbl.gmailCategory) {
          topParts.push(I18n.formatGmailCategoryShort(lbl.gmailCategory, lang));
        }
        var topText = topParts.join(' · ');

        listSection.addWidget(CardService.newDecoratedText()
          .setStartIcon(UITheme.labelIcon(lbl))
          .setTopLabel(topText)
          .setText(titleHtml)
          .setBottomLabel((lbl.description || '').slice(0, 68))
          .setWrapText(true)
          .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
            .setFunctionName('onOpenLabelDetailAction')
            .setParameters({
              gmailLabelId: lbl.gmailLabelId,
              filter: filter,
              page: String(page)
            })));
      }
    }

    if (totalPages > 1) {
      var pager = CardService.newButtonSet();
      if (page > 0) {
        pager.addButton(CardService.newTextButton()
          .setText(t('btnPrevPage'))
          .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
            .setFunctionName('onLabelsPageChange')
            .setParameters({ filter: filter, page: String(page - 1) })));
      }
      if (page < totalPages - 1) {
        pager.addButton(CardService.newTextButton()
          .setText(t('btnNextPage'))
          .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
            .setFunctionName('onLabelsPageChange')
            .setParameters({ filter: filter, page: String(page + 1) })));
      }
      listSection.addWidget(pager);
    }

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnSyncLabels'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onSyncLabelsAction')),
      CardService.newTextButton()
        .setText(t('btnLabelOptions'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onOpenLabelOptionsAction'))
    );

    return CardService.newCardBuilder()
      .addSection(HomeUI.buildNavSection('labels', lang))
      .addSection(controlSection)
      .addSection(listSection)
      .setFixedFooter(footer)
      .build();
  }

  /**
   * Dedicated secondary card for low-frequency label configuration
   * (classification mode, recommendations wizard, color presets, and creating custom labels).
   */
  function buildLabelOptionsCard(lang, banner) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var allLabels = cfg.labels || [];
    var enabledCount = allLabels.filter(function (l) { return l.enabled; }).length;

    var iconToggle = CardService.newSwitch()
      .setFieldName('labelIconsEnabled')
      .setValue('true')
      .setSelected(cfg.labelIconsEnabled !== false)
      .setOnChangeAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onToggleLabelIconsAction'));

    var section = CardService.newCardSection();
    if (banner && banner.text) {
      section.addWidget(UITheme.noticeBanner(banner.kind || 'success', banner.text));
    }
    section
      .addWidget(CardService.newDecoratedText()
        .setTopLabel(t('labelModeSummary'))
        .setText(UITheme.bold(getModeLabel(cfg.labelMode, lang)))
        .setBottomLabel(t('labelOptionsStats', { enabled: enabledCount, total: allLabels.length }))
        .setWrapText(true))
      .addWidget(CardService.newDecoratedText()
        .setText(UITheme.esc(t('labelIconsToggle')))
        .setBottomLabel(t('labelIconsToggleHint'))
        .setWrapText(true)
        .setSwitchControl(iconToggle))
      .addWidget(CardService.newDivider())
      .addWidget(UITheme.navListItem(
        t('btnRunModeWizard'),
        getModeDesc(cfg.labelMode, lang),
        CardService.Icon.STAR,
        'onOpenLabelInitPlanAction',
        { fromOnboarding: 'false' }
      ))
      .addWidget(UITheme.navListItem(
        t('btnAddCustomLabel'),
        lang === 'en' ? 'Create a new Gmail label and enable it for AI' : '创建新 Gmail 标签并加入 AI 语义分类',
        CardService.Icon.BOOKMARK,
        'onOpenAddLabelAction'
      ))
      .addWidget(UITheme.navListItem(
        t('btnApplyDefaultColors'),
        t('applyDefaultColorsSub'),
        CardService.Icon.OFFER,
        'onApplyDefaultColorsAction'
      ));

    return CardService.newCardBuilder()
      .setHeader(UITheme.subHeader(t('labelOptionsTitle')))
      .addSection(section)
      .build();
  }

  function buildLabelDetailCard(gmailLabelId, lang, returnFilter, returnPage, banner) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var target = null;
    for (var i = 0; i < cfg.labels.length; i++) {
      if (cfg.labels[i].gmailLabelId === gmailLabelId) {
        target = cfg.labels[i];
        break;
      }
    }
    if (!target) {
      return buildLabelsCard(lang, returnFilter || 'all', returnPage || 0);
    }

    var enableSwitch = CardService.newSwitch()
      .setFieldName('label_enabled')
      .setValue('true')
      .setSelected(Boolean(target.enabled));

    var levelInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.RADIO_BUTTON)
      .setTitle(t('labelLevelField'))
      .setFieldName('automationLevel')
      .addItem(t('levelLabelOnly'), 'label_only', target.automationLevel === 'label_only')
      .addItem(t('levelSilentRead'), 'silent_read', target.automationLevel === 'silent_read')
      .addItem(t('levelAutoArchive'), 'auto_archive', target.automationLevel === 'auto_archive');

    var currentColorId = LabelManager.findColorPresetIdByHex(target.colorBg);
    var colorInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('labelColorField'))
      .setFieldName('colorPresetId');
    if (currentColorId === 'keep') {
      colorInput.addItem(t('labelColorKeep'), 'keep', true);
    }
    for (var cp = 0; cp < LabelManager.GMAIL_COLOR_PRESETS.length; cp++) {
      var preset = LabelManager.GMAIL_COLOR_PRESETS[cp];
      colorInput.addItem(lang === 'en' ? preset.nameEn : preset.nameZh, preset.id, currentColorId === preset.id);
    }

    var nameParts = LabelManager.extractLabelIconAndBaseName(target.name);
    var currentIconId = LabelManager.findIconPresetIdByChar(nameParts.icon);
    var iconInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('newLabelIconField'))
      .setFieldName('iconPresetId');
    if (currentIconId === 'keep' && nameParts.icon) {
      iconInput.addItem(t('labelIconKeep', { icon: nameParts.icon }), 'keep', true);
    }
    for (var ip = 0; ip < LabelManager.LABEL_ICON_PRESETS.length; ip++) {
      var ic = LabelManager.LABEL_ICON_PRESETS[ip];
      iconInput.addItem(lang === 'en' ? ic.nameEn : ic.nameZh, ic.id, currentIconId === ic.id);
    }

    var gmailCatInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('labelGmailCategoryField'))
      .setFieldName('gmailCategory');
    for (var gc = 0; gc < ConfigManager.ALLOWED_GMAIL_CATEGORIES.length; gc++) {
      var catId = ConfigManager.ALLOWED_GMAIL_CATEGORIES[gc];
      gmailCatInput.addItem(I18n.formatGmailCategoryName(catId, lang), catId, (target.gmailCategory || '') === catId);
    }

    var section = CardService.newCardSection();
    if (banner && banner.text) {
      section.addWidget(UITheme.noticeBanner(banner.kind || 'success', banner.text));
    }
    section.addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.labelIcon(target))
        .setTopLabel(t('labelCurrentPreview'))
        .setText(UITheme.gmailColorDot(target.colorBg) + UITheme.bold(target.name))
        .setWrapText(true));

    if (target.protectedCategory) {
      section.addWidget(UITheme.noticeBanner('warning', t('labelProtectedNotice')));
    }

    var activeTabs = Array.isArray(cfg.enabledGmailCategoryTabs)
      ? cfg.enabledGmailCategoryTabs
      : ConfigManager.DEFAULT_ENABLED_GMAIL_TABS;
    var canSyncGmailCat = Boolean(target.gmailCategory && !target.protectedCategory && activeTabs.indexOf(target.gmailCategory) !== -1);

    section
      .addWidget(CardService.newDivider())
      .addWidget(CardService.newDecoratedText()
        .setText(UITheme.bold(t('labelEnabled')))
        .setSwitchControl(enableSwitch))
      .addWidget(iconInput)
      .addWidget(CardService.newTextInput()
        .setFieldName('labelName')
        .setTitle(t('labelNameEditable'))
        .setValue(nameParts.baseName || target.name))
      .addWidget(colorInput)
      .addWidget(gmailCatInput);

    if (canSyncGmailCat) {
      var catShort = I18n.formatGmailCategoryShort(target.gmailCategory, lang);
      section.addWidget(CardService.newTextButton()
        .setText(t('btnSyncLabelToGmailCat', { cat: catShort }))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
          .setFunctionName('onSyncLabelGmailCategoryAction')
          .setParameters({
            gmailLabelId: target.gmailLabelId,
            filter: String(returnFilter || 'all'),
            page: String(returnPage || 0)
          })));
    }

    section
      .addWidget(CardService.newTextInput()
        .setFieldName('description')
        .setTitle(t('labelDescField'))
        .setHint(t('labelDescHint'))
        .setMultiline(true)
        .setValue(target.description || ''))
      .addWidget(CardService.newDivider())
      .addWidget(levelInput);

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnSaveLabel'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
          .setFunctionName('onSaveLabelDetailAction')
          .setParameters({
            gmailLabelId: target.gmailLabelId,
            filter: String(returnFilter || 'all'),
            page: String(returnPage || 0)
          }))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.subHeader(target.name, t('editLabelTitle')))
      .addSection(section)
      .setFixedFooter(footer)
      .build();
  }

  function buildAddLabelCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var suggestedColor = LabelManager.pickDefaultColorPreset({ name: '' }, cfg.labels || []);
    var defaultColorId = (suggestedColor && suggestedColor.id) || 'blue';

    var levelInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('labelLevelField'))
      .setFieldName('automationLevel')
      .addItem(t('levelLabelOnly'), 'label_only', true)
      .addItem(t('levelSilentRead'), 'silent_read', false)
      .addItem(t('levelAutoArchive'), 'auto_archive', false);

    var colorInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('labelColorField'))
      .setFieldName('colorPresetId');
    for (var cp = 0; cp < LabelManager.GMAIL_COLOR_PRESETS.length; cp++) {
      var preset = LabelManager.GMAIL_COLOR_PRESETS[cp];
      colorInput.addItem(lang === 'en' ? preset.nameEn : preset.nameZh, preset.id, preset.id === defaultColorId);
    }

    var defaultIconId = cfg.labelIconsEnabled !== false ? 'bookmark' : 'none';
    var iconInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('newLabelIconField'))
      .setFieldName('iconPresetId');
    for (var ip = 0; ip < LabelManager.LABEL_ICON_PRESETS.length; ip++) {
      var ic = LabelManager.LABEL_ICON_PRESETS[ip];
      iconInput.addItem(lang === 'en' ? ic.nameEn : ic.nameZh, ic.id, ic.id === defaultIconId);
    }

    var gmailCatInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('labelGmailCategoryField'))
      .setFieldName('gmailCategory');
    for (var gc = 0; gc < ConfigManager.ALLOWED_GMAIL_CATEGORIES.length; gc++) {
      var catId = ConfigManager.ALLOWED_GMAIL_CATEGORIES[gc];
      gmailCatInput.addItem(I18n.formatGmailCategoryName(catId, lang), catId, catId === '');
    }

    var section = CardService.newCardSection()
      .addWidget(iconInput)
      .addWidget(CardService.newTextInput()
        .setFieldName('newLabelName')
        .setTitle(t('newLabelNameField')))
      .addWidget(CardService.newTextInput()
        .setFieldName('newLabelDesc')
        .setTitle(t('newLabelDescField'))
        .setHint(t('labelDescHint'))
        .setMultiline(true))
      .addWidget(colorInput)
      .addWidget(gmailCatInput)
      .addWidget(levelInput);

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnCreateLabel'))
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onCreateCustomLabelAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.subHeader(t('newLabelTitle')))
      .addSection(section)
      .setFixedFooter(footer)
      .build();
  }

  function buildInitPlanCard(lang, modeOverride, namingStyleOverride, fromOnboarding, includeIconsOverride) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var mode = modeOverride || cfg.labelMode || 'hybrid';
    var style = namingStyleOverride || cfg.labelNamingStyle || (lang === 'en' ? 'en' : 'zh');
    var includeIcons = includeIconsOverride !== undefined ? Boolean(includeIconsOverride) : (cfg.labelIconsEnabled !== false);
    var plan = LabelManager.buildInitializationPlan(mode, style, lang, includeIcons);

    var modeInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('labelModeSummary'))
      .setFieldName('labelMode')
      .addItem(t('modeHybrid'), 'hybrid', mode === 'hybrid')
      .addItem(t('modeExisting'), 'existing', mode === 'existing')
      .addItem(t('modeDefault'), 'default', mode === 'default')
      .setOnChangeAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
        .setFunctionName('onRefreshInitPlanAction')
        .setParameters({ fromOnboarding: fromOnboarding ? 'true' : 'false' }));

    var builder = CardService.newCardBuilder();
    if (!fromOnboarding) {
      builder.setHeader(UITheme.subHeader(t('labelOptionsTitle')));
    }

    if (fromOnboarding) {
      builder.addSection(CardService.newCardSection()
        .addWidget(UITheme.buildStepIndicator(2, lang)));
    }

    var configSection = CardService.newCardSection()
      .setHeader(fromOnboarding ? t('step2Header') : t('labelOptionsTitle'))
      .addWidget(modeInput)
      .addWidget(UITheme.emptyState(getModeDesc(mode, lang)));

    // Only show default label language & icon switch when default labels may be created/mapped
    if (mode !== 'existing') {
      var styleInput = CardService.newSelectionInput()
        .setType(CardService.SelectionInputType.DROPDOWN)
        .setTitle(t('namingStyleLabel'))
        .setFieldName('labelNamingStyle')
        .addItem(t('namingZh'), 'zh', style === 'zh')
        .addItem(t('namingEn'), 'en', style === 'en')
        .addItem(t('namingBilingual'), 'bilingual', style === 'bilingual')
        .setOnChangeAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
          .setFunctionName('onRefreshInitPlanAction')
          .setParameters({ fromOnboarding: fromOnboarding ? 'true' : 'false' }));
      configSection.addWidget(styleInput);

      var iconSwitch = CardService.newSwitch()
        .setFieldName('labelIconsEnabled')
        .setValue('true')
        .setSelected(includeIcons)
        .setOnChangeAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
          .setFunctionName('onRefreshInitPlanAction')
          .setParameters({ fromOnboarding: fromOnboarding ? 'true' : 'false' }));
      configSection.addWidget(CardService.newDecoratedText()
        .setText(UITheme.esc(t('labelIconsToggle')))
        .setBottomLabel(t('labelIconsToggleHint'))
        .setWrapText(true)
        .setSwitchControl(iconSwitch));
    }

    builder.addSection(configSection);

    if (plan.mappedExisting.length > 0) {
      var mappedSection = CardService.newCardSection()
        .setHeader(t('planMappedHeader') + ' (' + plan.mappedExisting.length + ')');
      for (var m = 0; m < plan.mappedExisting.length; m++) {
        var mp = plan.mappedExisting[m];
        var mpPreset = LabelManager.pickDefaultColorPreset(mp, []);
        var mpDot = mpPreset ? UITheme.gmailColorDot(mpPreset.backgroundColor) : '';
        mappedSection.addWidget(CardService.newDecoratedText()
          .setStartIcon(UITheme.labelIcon(mp))
          .setTopLabel(mp.name + ' → ' + mp.defaultName)
          .setText(mpDot + UITheme.esc(mp.description))
          .setWrapText(true));
      }
      builder.addSection(mappedSection);
    }

    if (plan.suggestedCreate.length > 0) {
      var createChecks = CardService.newSelectionInput()
        .setType(CardService.SelectionInputType.CHECK_BOX)
        .setTitle(t('planCreateHeader') + ' (' + plan.suggestedCreate.length + ')')
        .setFieldName('confirmedCreateKeys');
      for (var c = 0; c < plan.suggestedCreate.length; c++) {
        var cr = plan.suggestedCreate[c];
        createChecks.addItem(cr.name + ' — ' + cr.description.slice(0, 36), cr.key, true);
      }
      builder.addSection(CardService.newCardSection().addWidget(createChecks));
    }

    if (plan.extraExisting.length > 0) {
      var extraChecks = CardService.newSelectionInput()
        .setType(CardService.SelectionInputType.CHECK_BOX)
        .setTitle(t('planExtraHeader') + ' (' + plan.extraExisting.length + ')')
        .setFieldName('confirmedExtraIds');
      var maxShown = Math.min(plan.extraExisting.length, 30);
      for (var e = 0; e < maxShown; e++) {
        var ex = plan.extraExisting[e];
        extraChecks.addItem(ex.name, ex.gmailLabelId, mode === 'existing');
      }
      builder.addSection(CardService.newCardSection().addWidget(extraChecks));
    }

    var primaryBtn = CardService.newTextButton()
      .setText(t('btnConfirmLabels'))
      .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER)
        .setFunctionName('onConfirmInitPlanAction')
        .setParameters({
          mode: mode,
          namingStyle: style,
          includeIcons: includeIcons ? 'true' : 'false',
          fromOnboarding: fromOnboarding ? 'true' : 'false'
        }));

    var secondaryBtn = fromOnboarding
      ? CardService.newTextButton()
          .setText(t('btnBack'))
          .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName('onOpenOnboardingStep1'))
      : null;

    return builder.setFixedFooter(UITheme.fixedFooter(primaryBtn, secondaryBtn)).build();
  }

  return {
    PAGE_SIZE: PAGE_SIZE,
    buildLabelsCard: buildLabelsCard,
    buildLabelOptionsCard: buildLabelOptionsCard,
    buildLabelDetailCard: buildLabelDetailCard,
    buildAddLabelCard: buildAddLabelCard,
    buildInitPlanCard: buildInitPlanCard
  };
})();
