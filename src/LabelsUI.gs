/**
 * AI LabelKit - LabelsUI.gs
 * Polished native Gmail Add-on CardService views for Labels management:
 * - Main Labels card with colored status/automation badges & FixedFooter
 * - Label detail editor (enabled toggle, semantic description, automation level)
 * - Add custom label card
 * - Initialization / Hybrid recommendation confirmation card
 */

var LabelsUI = (function () {
  function getModeLabel(mode, lang) {
    if (mode === 'existing') return I18n.t('modeExisting', lang);
    if (mode === 'default') return I18n.t('modeDefault', lang);
    return I18n.t('modeHybrid', lang);
  }

  function buildLabelsCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var labels = cfg.labels || [];
    var enabledCount = labels.filter(function (l) { return l.enabled; }).length;

    var modeSection = CardService.newCardSection()
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.STAR))
        .setTopLabel(t('labelModeTitle'))
        .setText(UITheme.bold(getModeLabel(cfg.labelMode, lang)))
        .setBottomLabel((lang === 'en' ? 'Active: ' : '已启用：') + enabledCount + ' / ' + labels.length)
        .setWrapText(true)
        .setButton(CardService.newTextButton()
          .setText(lang === 'en' ? 'Wizard' : '向导')
          .setOnClickAction(CardService.newAction()
            .setFunctionName('onOpenLabelInitPlanAction')
            .setParameters({ fromOnboarding: 'false' }))));

    var listSection = CardService.newCardSection()
      .setHeader(t('labelListSection') + ' (' + enabledCount + '/' + labels.length + ')');

    if (labels.length === 0) {
      listSection.addWidget(CardService.newTextParagraph().setText(UITheme.muted(t('noLabelsConfigured'))));
    } else {
      for (var i = 0; i < labels.length; i++) {
        var lbl = labels[i];
        var stateHtml = lbl.enabled
          ? UITheme.colorText('● ' + t('labelEnabled'), UITheme.COLORS.SUCCESS, true)
          : UITheme.muted('○ ' + t('labelDisabled'));
        var levelHtml = UITheme.levelBadge(lbl.automationLevel, lang);

        listSection.addWidget(CardService.newDecoratedText()
          .setStartIcon(UITheme.icon(CardService.Icon.BOOKMARK))
          .setTopLabel(lbl.enabled ? (I18n.formatLevelName(lbl.automationLevel, lang)) : t('labelDisabled'))
          .setText(UITheme.bold(lbl.name) + '  ' + (lbl.enabled ? UITheme.colorText('✓', UITheme.COLORS.SUCCESS, true) : UITheme.muted('—')))
          .setBottomLabel((lbl.description || '').slice(0, 68))
          .setWrapText(true)
          .setOnClickAction(CardService.newAction()
            .setFunctionName('onOpenLabelDetailAction')
            .setParameters({ gmailLabelId: lbl.gmailLabelId })));
      }
    }

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnSyncLabels'))
        .setOnClickAction(CardService.newAction().setFunctionName('onSyncLabelsAction')),
      CardService.newTextButton()
        .setText(t('btnAddLabel'))
        .setOnClickAction(CardService.newAction().setFunctionName('onOpenAddLabelAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('appName'), t('labelsTitle')))
      .addSection(HomeUI.buildNavSection('labels', lang))
      .addSection(modeSection)
      .addSection(listSection)
      .setFixedFooter(footer)
      .build();
  }

  function buildLabelDetailCard(gmailLabelId, lang) {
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
      return buildLabelsCard(lang);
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

    var section = CardService.newCardSection()
      .addWidget(CardService.newDecoratedText()
        .setStartIcon(UITheme.icon(CardService.Icon.BOOKMARK))
        .setTopLabel(t('labelNameField'))
        .setText(UITheme.bold(target.name))
        .setBottomLabel('Gmail Label ID: ' + target.gmailLabelId))
      .addWidget(CardService.newDivider())
      .addWidget(CardService.newDecoratedText()
        .setText(UITheme.bold(t('labelEnabled')))
        .setSwitchControl(enableSwitch))
      .addWidget(CardService.newTextInput()
        .setFieldName('description')
        .setTitle(t('labelDescField'))
        .setMultiline(true)
        .setValue(target.description || ''))
      .addWidget(CardService.newDivider())
      .addWidget(levelInput);

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnSaveLabel'))
        .setOnClickAction(CardService.newAction()
          .setFunctionName('onSaveLabelDetailAction')
          .setParameters({ gmailLabelId: target.gmailLabelId }))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(target.name, t('editLabelTitle')))
      .addSection(section)
      .setFixedFooter(footer)
      .build();
  }

  function buildAddLabelCard(lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };

    var levelInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('labelLevelField'))
      .setFieldName('automationLevel')
      .addItem(t('levelLabelOnly'), 'label_only', true)
      .addItem(t('levelSilentRead'), 'silent_read', false)
      .addItem(t('levelAutoArchive'), 'auto_archive', false);

    var section = CardService.newCardSection()
      .addWidget(CardService.newTextInput()
        .setFieldName('newLabelName')
        .setTitle(t('newLabelNameField')))
      .addWidget(CardService.newTextInput()
        .setFieldName('newLabelDesc')
        .setTitle(t('newLabelDescField'))
        .setMultiline(true))
      .addWidget(levelInput);

    var footer = UITheme.fixedFooter(
      CardService.newTextButton()
        .setText(t('btnCreateLabel'))
        .setOnClickAction(CardService.newAction().setFunctionName('onCreateCustomLabelAction'))
    );

    return CardService.newCardBuilder()
      .setHeader(UITheme.header(t('addLabelTitle'), t('appName')))
      .addSection(section)
      .setFixedFooter(footer)
      .build();
  }

  function buildInitPlanCard(lang, modeOverride, namingStyleOverride, fromOnboarding) {
    var t = function (k, v) { return I18n.t(k, lang, v); };
    var cfg = ConfigManager.getConfig();
    var mode = modeOverride || cfg.labelMode || 'hybrid';
    var style = namingStyleOverride || cfg.labelNamingStyle || (lang === 'en' ? 'en' : 'zh');
    var plan = LabelManager.buildInitializationPlan(mode, style, lang);

    var modeInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('labelModeTitle'))
      .setFieldName('labelMode')
      .addItem(t('modeHybrid'), 'hybrid', mode === 'hybrid')
      .addItem(t('modeExisting'), 'existing', mode === 'existing')
      .addItem(t('modeDefault'), 'default', mode === 'default')
      .setOnChangeAction(CardService.newAction()
        .setFunctionName('onRefreshInitPlanAction')
        .setParameters({ fromOnboarding: fromOnboarding ? 'true' : 'false' }));

    var styleInput = CardService.newSelectionInput()
      .setType(CardService.SelectionInputType.DROPDOWN)
      .setTitle(t('namingStyleTitle'))
      .setFieldName('labelNamingStyle')
      .addItem(t('namingZh'), 'zh', style === 'zh')
      .addItem(t('namingEn'), 'en', style === 'en')
      .addItem(t('namingBilingual'), 'bilingual', style === 'bilingual')
      .setOnChangeAction(CardService.newAction()
        .setFunctionName('onRefreshInitPlanAction')
        .setParameters({ fromOnboarding: fromOnboarding ? 'true' : 'false' }));

    var builder = CardService.newCardBuilder()
      .setHeader(UITheme.header(
        fromOnboarding ? t('onboardTitle') : t('labelsTitle'),
        fromOnboarding ? t('onboardStep2Title') : t('btnInitLabels')
      ));

    if (fromOnboarding) {
      builder.addSection(CardService.newCardSection()
        .addWidget(UITheme.buildStepIndicator(2, lang)));
    }

    builder.addSection(CardService.newCardSection()
      .setHeader(fromOnboarding ? t('onboardStep2Title') : t('btnInitLabels'))
      .addWidget(modeInput)
      .addWidget(styleInput));

    if (plan.mappedExisting.length > 0) {
      var mappedSection = CardService.newCardSection()
        .setHeader(t('planMappedHeader') + ' (' + plan.mappedExisting.length + ')');
      for (var m = 0; m < plan.mappedExisting.length; m++) {
        var mp = plan.mappedExisting[m];
        mappedSection.addWidget(CardService.newDecoratedText()
          .setStartIcon(UITheme.icon(CardService.Icon.BOOKMARK))
          .setTopLabel(mp.name + ' → ' + mp.defaultName)
          .setText(UITheme.esc(mp.description))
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
        createChecks.addItem(cr.name + ' — ' + cr.description.slice(0, 38), cr.key, true);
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
      .setOnClickAction(CardService.newAction()
        .setFunctionName('onConfirmInitPlanAction')
        .setParameters({
          mode: mode,
          namingStyle: style,
          fromOnboarding: fromOnboarding ? 'true' : 'false'
        }));

    var secondaryBtn = fromOnboarding
      ? CardService.newTextButton()
          .setText(t('btnBack'))
          .setOnClickAction(CardService.newAction().setFunctionName('onOpenOnboardingStep1'))
      : null;

    return builder.setFixedFooter(UITheme.fixedFooter(primaryBtn, secondaryBtn)).build();
  }

  return {
    buildLabelsCard: buildLabelsCard,
    buildLabelDetailCard: buildLabelDetailCard,
    buildAddLabelCard: buildAddLabelCard,
    buildInitPlanCard: buildInitPlanCard
  };
})();
