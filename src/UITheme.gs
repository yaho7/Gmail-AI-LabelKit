/**
 * AI LabelKit - UITheme.gs
 * UI/UX 2.1 Global Design System for Google Workspace Add-on (Gmail).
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

  var LOGO_URL = 'https://raw.githubusercontent.com/yaho7/Gmail-AI-LabelKit/main/assets/logo.png?v=2';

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

  function formatNumber(n) {
    var num = Number(n) || 0;
    return String(Math.round(num)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /**
   * Compact Unicode progress bar for CardService sidebar (e.g. ▓▓▓░░░░░░░ 30%).
   */
  function progressBar(ratio, width) {
    var len = width || 10;
    var r = Math.max(0, Math.min(1, Number(ratio) || 0));
    var filled = Math.round(r * len);
    var bar = '';
    for (var i = 0; i < len; i++) {
      bar += i < filled ? '▓' : '░';
    }
    var pct = Math.round(r * 100);
    var col = r >= 0.9 ? COLORS.DANGER : (r >= 0.7 ? COLORS.WARNING : COLORS.PRIMARY);
    return colorText(bar, col, false) + ' ' + bold(pct + '%');
  }

  /**
   * Human-friendly relative time (e.g. "5 分钟前" / "5m ago") for past timestamps.
   */
  function formatRelativePast(isoStr, lang) {
    if (!isoStr) return '';
    var ms = Date.parse(isoStr);
    if (isNaN(ms)) return String(isoStr).replace('T', ' ').slice(5, 16);
    var diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (diffSec < 60) return lang === 'en' ? 'Just now' : '刚刚';
    var diffMin = Math.round(diffSec / 60);
    if (diffMin < 60) return lang === 'en' ? diffMin + 'm ago' : diffMin + ' 分钟前';
    var diffHr = Math.round(diffMin / 60);
    if (diffHr < 24) return lang === 'en' ? diffHr + 'h ago' : diffHr + ' 小时前';
    var diffDays = Math.round(diffHr / 24);
    if (diffDays <= 7) return lang === 'en' ? diffDays + 'd ago' : diffDays + ' 天前';
    return String(isoStr).replace('T', ' ').slice(5, 16);
  }

  /**
   * Human-friendly relative countdown for future timestamps (e.g. "约 42 分钟后" / "in ~42m").
   */
  function formatRelativeFuture(targetMs, lang) {
    var diffMin = Math.max(1, Math.round((targetMs - Date.now()) / 60000));
    if (diffMin < 60) {
      return lang === 'en' ? 'in ~' + diffMin + 'm' : '约 ' + diffMin + ' 分钟后';
    }
    var hrs = Math.floor(diffMin / 60);
    var remMin = diffMin % 60;
    if (remMin < 5) {
      return lang === 'en' ? 'in ~' + hrs + 'h' : '约 ' + hrs + ' 小时后';
    }
    return lang === 'en'
      ? 'in ~' + hrs + 'h ' + remMin + 'm'
      : '约 ' + hrs + ' 小时 ' + remMin + ' 分钟后';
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
    if (automationLevel === 'auto_archive') return colorText(text, COLORS.SUCCESS, true);
    if (automationLevel === 'silent_read') return colorText(text, COLORS.WARNING, true);
    return colorText(text, COLORS.PRIMARY, false);
  }

  function gmailColorDot(hexColor) {
    if (!hexColor || !/^#[0-9a-fA-F]{6}$/.test(hexColor)) return '';
    return '<font color="' + hexColor + '">●</font> ';
  }

  function icon(iconEnum) {
    return CardService.newIconImage().setIcon(iconEnum);
  }

  /**
   * Returns a distinct official CardService.Icon per semantic category so labels
   * are immediately recognizable inside the Add-on sidebar.
   */
  function labelIcon(labelObj) {
    var key = (labelObj && labelObj.key) ? String(labelObj.key).toLowerCase() : '';
    var map = {
      finance: CardService.Icon.DOLLAR,
      orders: CardService.Icon.STORE,
      security: CardService.Icon.MEMBERSHIP,
      schedule: CardService.Icon.INVITE,
      support: CardService.Icon.TICKET,
      documents: CardService.Icon.DESCRIPTION,
      personal: CardService.Icon.PERSON,
      notifications: CardService.Icon.EMAIL,
      newsletters: CardService.Icon.BOOKMARK,
      forums: CardService.Icon.BOOKMARK,
      social: CardService.Icon.TICKET,
      promotions: CardService.Icon.OFFER
    };
    return icon(map[key] || CardService.Icon.STAR);
  }

  /**
   * Formats an internal outcome slug (e.g. "dry_run:label_only") into user-facing text.
   */
  function formatOutcomeLabel(outcome, lang) {
    if (!outcome) return '';
    var raw = String(outcome);
    var isDry = raw.indexOf('dry_run:') === 0;
    var clean = raw.replace(/^dry_run:/, '');
    var label;
    if (clean === 'label_only' || clean === 'silent_read' || clean === 'auto_archive') {
      label = I18n.formatLevelShort(clean, lang);
    } else if (clean === 'no_match') {
      label = lang === 'en' ? 'No match' : '未匹配';
    } else if (clean === 'skipped') {
      label = lang === 'en' ? 'Skipped' : '已跳过';
    } else if (clean === 'stopped') {
      label = lang === 'en' ? 'Automation stopped' : '已停止自动分类';
    } else if (clean === 'reset_to_defaults') {
      label = lang === 'en' ? 'Config reset' : '配置已重置';
    } else if (clean === 'baseline_recorded') {
      label = lang === 'en' ? 'Baseline recorded' : '已记录增量起点';
    } else {
      label = clean;
    }
    return isDry ? '[' + I18n.t('statusDryRunTag', lang) + '] ' + label : label;
  }

  /**
   * Formats a batch job status into localized display text + semantic badge level.
   */
  function formatBatchStatus(status, lang) {
    var s = String(status || 'idle').toLowerCase();
    if (s === 'running') return { level: 'primary', label: I18n.t('batchStatusRunning', lang) };
    if (s === 'paused') return { level: 'warning', label: I18n.t('batchStatusPaused', lang) };
    if (s === 'completed') return { level: 'success', label: I18n.t('batchStatusCompleted', lang) };
    if (s === 'error') return { level: 'danger', label: I18n.t('batchStatusError', lang) };
    return { level: 'muted', label: I18n.t('batchStatusIdle', lang) };
  }

  /**
   * Minimal text-only header for pushed secondary cards (no duplicate app logo/brand/slogan).
   * Root cards omit CardHeader altogether since Gmail already displays the add-on bar.
   */
  function subHeader(title, subtitle) {
    var h = CardService.newCardHeader().setTitle(title);
    if (subtitle) h.setSubtitle(subtitle);
    return h;
  }

  function emptyState(text) {
    return CardService.newTextParagraph().setText(muted(text));
  }

  function noticeBanner(kind, text) {
    var col = kind === 'error'
      ? COLORS.DANGER
      : (kind === 'success' ? COLORS.SUCCESS : (kind === 'info' ? COLORS.PRIMARY : COLORS.WARNING));
    var prefix = kind === 'error'
      ? '✕ '
      : (kind === 'success' ? '✓ ' : (kind === 'info' ? '● ' : '! '));
    return CardService.newTextParagraph().setText(colorText(prefix + text, col, true));
  }

  /**
   * Clean 3-tab root navigation bar (Home | Labels | Settings).
   * Always replaces the root card to prevent duplicate card stacks.
   * Passing activeTab = 'context' leaves all 3 tabs available for one-click navigation.
   */
  function buildNavSection(activeTab, lang) {
    var t = function (k, v) { return I18n.t(k, lang, v); };

    function tabBtn(tabId, text, fnName) {
      var btn = CardService.newTextButton()
        .setText(text)
        .setOnClickAction(CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName(fnName));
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
    var action = CardService.newAction().setLoadIndicator(CardService.LoadIndicator.SPINNER).setFunctionName(fnName);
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
    formatNumber: formatNumber,
    progressBar: progressBar,
    formatRelativePast: formatRelativePast,
    formatRelativeFuture: formatRelativeFuture,
    statusBadge: statusBadge,
    levelTag: levelTag,
    gmailColorDot: gmailColorDot,
    icon: icon,
    labelIcon: labelIcon,
    formatOutcomeLabel: formatOutcomeLabel,
    formatBatchStatus: formatBatchStatus,
    subHeader: subHeader,
    emptyState: emptyState,
    noticeBanner: noticeBanner,
    buildNavSection: buildNavSection,
    buildStepIndicator: buildStepIndicator,
    toggleRow: toggleRow,
    navListItem: navListItem,
    fixedFooter: fixedFooter
  };
})();
