/**
 * AI LabelKit - UITheme.gs
 * Shared visual theme, safe HTML formatting, Material icons, navigation bar,
 * and step progress helpers for Gmail native CardService UI.
 */

var UITheme = (function () {
  var COLORS = {
    PRIMARY: '#1A73E8',
    SUCCESS: '#137333',
    WARNING: '#B06000',
    DANGER: '#C5221F',
    MUTED: '#5F6368',
    INK: '#202124'
  };

  var LOGO_URL = 'https://www.gstatic.com/images/icons/material/system/1x/label_black_48dp.png';

  function esc(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function colorText(text, hexColor, bold) {
    var safe = esc(text);
    var inner = bold ? '<b>' + safe + '</b>' : safe;
    return '<font color="' + hexColor + '">' + inner + '</font>';
  }

  function bold(text) {
    return '<b>' + esc(text) + '</b>';
  }

  function muted(text) {
    return colorText(text, COLORS.MUTED, false);
  }

  function badge(text, hexColor) {
    return colorText('● ' + text, hexColor, true);
  }

  function levelBadge(level, lang) {
    var label = I18n.formatLevelName(level, lang);
    if (level === 'auto_archive') return colorText(label, COLORS.SUCCESS, true);
    if (level === 'silent_read') return colorText(label, COLORS.WARNING, true);
    return colorText(label, COLORS.PRIMARY, false);
  }

  function icon(iconEnum) {
    return CardService.newIconImage().setIcon(iconEnum);
  }

  function header(title, subtitle) {
    var h = CardService.newCardHeader()
      .setTitle(title)
      .setImageUrl(LOGO_URL)
      .setImageStyle(CardService.ImageStyle.CIRCLE);
    if (subtitle) {
      h.setSubtitle(subtitle);
    }
    return h;
  }

  /**
   * Compact 3-tab navigation bar (Home | Labels | Settings).
   */
  function buildNavSection(activeTab, lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };

    function makeTabBtn(tabId, label, fnName) {
      var btn = CardService.newTextButton()
        .setText(label)
        .setOnClickAction(CardService.newAction().setFunctionName(fnName));
      if (activeTab === tabId) {
        btn.setTextButtonStyle(CardService.TextButtonStyle.FILLED)
          .setBackgroundColor(COLORS.PRIMARY);
      }
      return btn;
    }

    return CardService.newCardSection()
      .addWidget(CardService.newButtonSet()
        .addButton(makeTabBtn('home', t('navHome'), 'onOpenHomeAction'))
        .addButton(makeTabBtn('labels', t('navLabels'), 'onOpenLabelsAction'))
        .addButton(makeTabBtn('settings', t('navSettings'), 'onOpenSettingsAction')));
  }

  /**
   * 3-step visual progress bar for first-time onboarding.
   */
  function buildStepIndicator(currentStep, lang) {
    var steps = lang === 'en'
      ? ['1. Connect AI', '2. Labels', '3. Start']
      : ['1. 连接 AI', '2. 标签方案', '3. 启动'];

    var rendered = [];
    for (var i = 0; i < steps.length; i++) {
      var num = i + 1;
      if (num < currentStep) {
        rendered.push(colorText('✓ ' + steps[i], COLORS.SUCCESS, true));
      } else if (num === currentStep) {
        rendered.push(colorText('● ' + steps[i], COLORS.PRIMARY, true));
      } else {
        rendered.push(colorText(steps[i], COLORS.MUTED, false));
      }
    }

    return CardService.newTextParagraph().setText(rendered.join('  ›  '));
  }

  function fixedFooter(primaryBtn, secondaryBtn) {
    var footer = CardService.newFixedFooter();
    if (primaryBtn) {
      primaryBtn.setTextButtonStyle(CardService.TextButtonStyle.FILLED)
        .setBackgroundColor(COLORS.PRIMARY);
      footer.setPrimaryButton(primaryBtn);
    }
    if (secondaryBtn) {
      footer.setSecondaryButton(secondaryBtn);
    }
    return footer;
  }

  return {
    COLORS: COLORS,
    esc: esc,
    colorText: colorText,
    bold: bold,
    muted: muted,
    badge: badge,
    levelBadge: levelBadge,
    icon: icon,
    header: header,
    buildNavSection: buildNavSection,
    buildStepIndicator: buildStepIndicator,
    fixedFooter: fixedFooter
  };
})();
