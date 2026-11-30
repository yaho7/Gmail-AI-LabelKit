/**
 * AI LabelKit - UITheme.gs
 * UI/UX 2.0 Global Design System for Google Workspace Add-on (Gmail).
 * - Brand: AI LabelKit | Smart Labels. Clean Inbox.
 * - Primary: #2563EB, Success: #16A34A, Warning: #D97706, Danger: #DC2626
 * - Accessible text-plus-color status indicators (never color-only)
 * - Compatible with Gmail Light & Dark themes (no heavy fixed backgrounds)
 * - Strictly uses officially supported CardService components
 */

var UITheme = (function () {
  var COLORS = {
    PRIMARY: '#2563EB',
    PRIMARY_DARK: '#1D4ED8',
    SUCCESS: '#16A34A',
    WARNING: '#D97706',
    DANGER: '#DC2626',
    MUTED: '#64748B'
  };

  var LOGO_URL = 'https://raw.githubusercontent.com/yaho7/Gmail-AI-LabelKit/main/assets/logo.png';

  function esc(str) {
    return String(str === null || str === undefined ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function colorText(text, hexColor, boldFlag) {
    var safe = esc(text);
    var inner = boldFlag ? '<b>' + safe + '</b>' : safe;
    return '<font color="' + hexColor + '">' + inner + '</font>';
  }

  function bold(text) {
    return '<b>' + esc(text) + '</b>';
  }

  function muted(text) {
    return colorText(text, COLORS.MUTED, false);
  }

  /**
   * Accessible status pill combining explicit symbol + label + semantic color.
   */
  function statusBadge(level, label) {
    if (level === 'success') return colorText('✓ ' + label, COLORS.SUCCESS, true);
    if (level === 'warning') return colorText('! ' + label, COLORS.WARNING, true);
    if (level === 'danger') return colorText('✕ ' + label, COLORS.DANGER, true);
    if (level === 'primary') return colorText('● ' + label, COLORS.PRIMARY, true);
    return colorText('○ ' + label, COLORS.MUTED, true);
  }

  function levelTag(automationLevel, lang) {
    var text = I18n.formatLevelShort(automationLevel, lang);
    if (automationLevel === 'auto_archive') return colorText(text, COLORS.SUCCESS, false);
    if (automationLevel === 'silent_read') return colorText(text, COLORS.WARNING, false);
    return colorText(text, COLORS.PRIMARY, false);
  }

  function gmailColorDot(hexColor) {
    if (!hexColor || !/^#[0-9a-fA-F]{6}$/.test(hexColor)) return '';
    return '<font color="' + hexColor + '">●</font> ';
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

  function emptyState(text) {
    return CardService.newTextParagraph().setText(muted(text));
  }

  function noticeBanner(kind, text) {
    var col = kind === 'error' ? COLORS.DANGER : (kind === 'success' ? COLORS.SUCCESS : COLORS.WARNING);
    var prefix = kind === 'error' ? '✕ ' : (kind === 'success' ? '✓ ' : '! ');
    return CardService.newTextParagraph().setText(colorText(prefix + text, col, true));
  }

  /**
   * Clean 3-tab root navigation bar (Home | Labels | Settings).
   * Always replaces the root card to prevent duplicate card stacks.
   */
  function buildNavSection(activeTab, lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };

    function tabBtn(tabId, text, fnName) {
      var btn = CardService.newTextButton()
        .setText(text)
        .setOnClickAction(CardService.newAction().setFunctionName(fnName));
      if (activeTab === tabId) {
        btn.setTextButtonStyle(CardService.TextButtonStyle.FILLED)
          .setBackgroundColor(COLORS.PRIMARY);
      }
      return btn;
    }

    return CardService.newCardSection()
      .addWidget(CardService.newButtonSet()
        .addButton(tabBtn('home', t('navHome'), 'onOpenHomeAction'))
        .addButton(tabBtn('labels', t('navLabels'), 'onOpenLabelsAction'))
        .addButton(tabBtn('settings', t('navSettings'), 'onOpenSettingsAction')));
  }

  function buildStepIndicator(currentStep, lang) {
    var steps = lang === 'en'
      ? ['1. API', '2. Labels', '3. Enable']
      : ['1. 连接 AI', '2. 确认标签', '3. 启用'];
    var parts = [];
    for (var i = 0; i < steps.length; i++) {
      var num = i + 1;
      if (num < currentStep) parts.push(colorText('✓ ' + steps[i], COLORS.SUCCESS, true));
      else if (num === currentStep) parts.push(colorText('● ' + steps[i], COLORS.PRIMARY, true));
      else parts.push(muted(steps[i]));
    }
    return CardService.newTextParagraph().setText(parts.join('  ›  '));
  }

  function toggleRow(label, fieldName, selected, bottomHint) {
    var w = CardService.newDecoratedText()
      .setText(esc(label))
      .setWrapText(true)
      .setSwitchControl(CardService.newSwitch()
        .setFieldName(fieldName)
        .setValue('true')
        .setSelected(Boolean(selected)));
    if (bottomHint) {
      w.setBottomLabel(bottomHint);
    }
    return w;
  }

  function navListItem(title, subtitle, iconEnum, fnName, params) {
    var action = CardService.newAction().setFunctionName(fnName);
    if (params) action.setParameters(params);
    var w = CardService.newDecoratedText()
      .setText(bold(title))
      .setWrapText(true)
      .setOnClickAction(action);
    if (iconEnum) w.setStartIcon(icon(iconEnum));
    if (subtitle) w.setBottomLabel(subtitle);
    return w;
  }

  function fixedFooter(primaryBtn, secondaryBtn, dangerPrimary) {
    var footer = CardService.newFixedFooter();
    if (primaryBtn) {
      primaryBtn.setTextButtonStyle(CardService.TextButtonStyle.FILLED)
        .setBackgroundColor(dangerPrimary ? COLORS.DANGER : COLORS.PRIMARY);
      footer.setPrimaryButton(primaryBtn);
    }
    if (secondaryBtn) {
      footer.setSecondaryButton(secondaryBtn);
    }
    return footer;
  }

  return {
    COLORS: COLORS,
    LOGO_URL: LOGO_URL,
    esc: esc,
    colorText: colorText,
    bold: bold,
    muted: muted,
    statusBadge: statusBadge,
    levelTag: levelTag,
    gmailColorDot: gmailColorDot,
    icon: icon,
    header: header,
    emptyState: emptyState,
    noticeBanner: noticeBanner,
    buildNavSection: buildNavSection,
    buildStepIndicator: buildStepIndicator,
    toggleRow: toggleRow,
    navListItem: navListItem,
    fixedFooter: fixedFooter
  };
})();
