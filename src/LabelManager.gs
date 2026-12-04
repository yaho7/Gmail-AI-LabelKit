/**
 * AI LabelKit - LabelManager.gs
 * Manages Gmail user labels (including nested labels), 10 default semantic labels,
 * 3 classification modes (existing / default / hybrid), Gmail Label ID mapping
 * (rename-resilient), and label classification (system vs internal vs status vs content).
 */

var LabelManager = (function () {
  var SYSTEM_LABEL_IDS = {
    INBOX: true,
    SENT: true,
    DRAFT: true,
    TRASH: true,
    SPAM: true,
    UNREAD: true,
    STARRED: true,
    IMPORTANT: true,
    CHAT: true,
    CATEGORY_PERSONAL: true,
    CATEGORY_SOCIAL: true,
    CATEGORY_PROMOTIONS: true,
    CATEGORY_UPDATES: true,
    CATEGORY_FORUMS: true
  };

  // Official Google Gmail API label color presets (strictly from Gmail's allowed hex palette)
  var GMAIL_COLOR_PRESETS = [
    { id: 'none', nameZh: '默认（无颜色）', nameEn: 'Default (No Color)', backgroundColor: '', textColor: '' },
    { id: 'green', nameZh: '祖母绿（财务）', nameEn: 'Green', backgroundColor: '#16a766', textColor: '#ffffff' },
    { id: 'blue', nameZh: '亮蓝（订单）', nameEn: 'Blue', backgroundColor: '#4a86e8', textColor: '#ffffff' },
    { id: 'red', nameZh: '警示红（安全）', nameEn: 'Red', backgroundColor: '#fb4c2f', textColor: '#ffffff' },
    { id: 'purple', nameZh: '优雅紫（日程）', nameEn: 'Purple', backgroundColor: '#a479e2', textColor: '#ffffff' },
    { id: 'orange', nameZh: '暖橙（社交）', nameEn: 'Orange', backgroundColor: '#ffad47', textColor: '#000000' },
    { id: 'teal', nameZh: '青蓝（协作）', nameEn: 'Teal', backgroundColor: '#2da2bb', textColor: '#ffffff' },
    { id: 'pink', nameZh: '柔粉（个人）', nameEn: 'Pink', backgroundColor: '#f691b3', textColor: '#000000' },
    { id: 'soft_blue', nameZh: '浅灰蓝（动态）', nameEn: 'Soft Blue', backgroundColor: '#c9daf8', textColor: '#0d3472' },
    { id: 'yellow', nameZh: '明黄（论坛）', nameEn: 'Yellow', backgroundColor: '#fad165', textColor: '#000000' },
    { id: 'gray', nameZh: '浅灰（推广）', nameEn: 'Light Gray', backgroundColor: '#e7e7e7', textColor: '#464646' }
  ];

  function getColorPresetById(id) {
    for (var i = 0; i < GMAIL_COLOR_PRESETS.length; i++) {
      if (GMAIL_COLOR_PRESETS[i].id === id) return GMAIL_COLOR_PRESETS[i];
    }
    return null;
  }

  function findColorPresetIdByHex(bgHex) {
    if (!bgHex) return 'none';
    var lower = String(bgHex).toLowerCase();
    for (var i = 0; i < GMAIL_COLOR_PRESETS.length; i++) {
      if (GMAIL_COLOR_PRESETS[i].backgroundColor === lower) {
        return GMAIL_COLOR_PRESETS[i].id;
      }
    }
    return 'keep';
  }

  function getAssignableColorPresets() {
    var out = [];
    for (var i = 0; i < GMAIL_COLOR_PRESETS.length; i++) {
      if (GMAIL_COLOR_PRESETS[i].backgroundColor && GMAIL_COLOR_PRESETS[i].textColor) {
        out.push(GMAIL_COLOR_PRESETS[i]);
      }
    }
    return out;
  }

  /**
   * Resolves a default official Gmail color preset for any label:
   * - Built-in semantic categories always get their curated semantic color.
   * - Custom labels automatically receive a balanced, least-used official Gmail color.
   */
  function pickDefaultColorPreset(labelObj, existingLabels) {
    var def = (labelObj && labelObj.key ? getTaxonomyByKey(labelObj.key) : null) ||
      (labelObj && labelObj.name ? matchDefaultTaxonomyByName(labelObj.name) : null);
    if (def && def.defaultColorId) {
      var curated = getColorPresetById(def.defaultColorId);
      if (curated && curated.backgroundColor) return curated;
    }

    var palette = getAssignableColorPresets();
    if (palette.length === 0) return null;

    var usage = {};
    var list = Array.isArray(existingLabels) ? existingLabels : [];
    for (var i = 0; i < list.length; i++) {
      var bg = list[i] && list[i].colorBg ? String(list[i].colorBg).toLowerCase() : '';
      if (bg) usage[bg] = (usage[bg] || 0) + 1;
    }

    var minCount = Infinity;
    for (var j = 0; j < palette.length; j++) {
      var cnt = usage[palette[j].backgroundColor.toLowerCase()] || 0;
      if (cnt < minCount) minCount = cnt;
    }

    var candidates = [];
    for (var k = 0; k < palette.length; k++) {
      if ((usage[palette[k].backgroundColor.toLowerCase()] || 0) === minCount) {
        candidates.push(palette[k]);
      }
    }

    var nameStr = String((labelObj && labelObj.name) || '');
    var hash = 0;
    for (var h = 0; h < nameStr.length; h++) {
      hash = ((hash << 5) - hash) + nameStr.charCodeAt(h);
      hash |= 0;
    }
    var idx = Math.abs(hash) % candidates.length;
    return candidates[idx] || palette[0];
  }

  /**
   * Ensures a Gmail label has a color assigned:
   * - If Gmail already has a color on this label, preserves it untouched.
   * - If Gmail has NO color yet, applies fallbackPreset so every active label has a color by default.
   */
  function ensureLabelHasColor(gmailLabelId, fallbackPreset) {
    if (!gmailLabelId) return { colorBg: '', colorText: '', applied: false };
    try {
      var full = GmailService.getLabel(gmailLabelId);
      if (full && full.color && full.color.backgroundColor) {
        return {
          colorBg: String(full.color.backgroundColor),
          colorText: full.color.textColor ? String(full.color.textColor) : '',
          applied: false
        };
      }
    } catch (e) {
      // Fall through to attempt default color assignment
    }

    if (fallbackPreset && fallbackPreset.backgroundColor && fallbackPreset.textColor) {
      try {
        GmailService.updateLabelColor(gmailLabelId, {
          backgroundColor: fallbackPreset.backgroundColor,
          textColor: fallbackPreset.textColor
        });
        return {
          colorBg: fallbackPreset.backgroundColor,
          colorText: fallbackPreset.textColor,
          applied: true
        };
      } catch (patchErr) {
        // Non-fatal
      }
    }
    return { colorBg: '', colorText: '', applied: false };
  }

  // Curated icon presets for both custom and default labels in Gmail (works natively in Gmail sidebar & chips)
  var LABEL_ICON_PRESETS = [
    { id: 'none', icon: '', nameZh: '无图标（纯文字）', nameEn: 'No Icon (Plain Text)' },
    { id: 'bookmark', icon: '🔖', nameZh: '🔖 默认标签', nameEn: '🔖 Bookmark' },
    { id: 'work', icon: '💼', nameZh: '💼 工作事务', nameEn: '💼 Work' },
    { id: 'project', icon: '🚀', nameZh: '🚀 项目推进', nameEn: '🚀 Project' },
    { id: 'star', icon: '⭐', nameZh: '⭐ 重要关注', nameEn: '⭐ Important' },
    { id: 'study', icon: '📚', nameZh: '📚 学习资料', nameEn: '📚 Study' },
    { id: 'home', icon: '🏠', nameZh: '🏠 居家生活', nameEn: '🏠 Home' },
    { id: 'travel', icon: '✈️', nameZh: '✈️ 差旅出行', nameEn: '✈️ Travel' },
    { id: 'idea', icon: '💡', nameZh: '💡 灵感收藏', nameEn: '💡 Ideas' },
    { id: 'misc', icon: '🧩', nameZh: '🧩 其他分类', nameEn: '🧩 Other' },
    { id: 'finance', icon: '💳', nameZh: '💳 财务', nameEn: '💳 Finance' },
    { id: 'security', icon: '🛡️', nameZh: '🛡️ 安全', nameEn: '🛡️ Security' },
    { id: 'orders', icon: '📦', nameZh: '📦 订单', nameEn: '📦 Orders' },
    { id: 'schedule', icon: '📅', nameZh: '📅 日程', nameEn: '📅 Schedule' },
    { id: 'documents', icon: '📄', nameZh: '📄 协作', nameEn: '📄 Work' },
    { id: 'personal', icon: '💬', nameZh: '💬 个人', nameEn: '💬 Personal' },
    { id: 'notifications', icon: '🔔', nameZh: '🔔 动态', nameEn: '🔔 Updates' },
    { id: 'promotions', icon: '🏷️', nameZh: '🏷️ 推广', nameEn: '🏷️ Promotions' },
    { id: 'social', icon: '👥', nameZh: '👥 社交', nameEn: '👥 Social' },
    { id: 'forums', icon: '🗨️', nameZh: '🗨️ 论坛', nameEn: '🗨️ Forums' }
  ];

  function getIconPresetById(id) {
    for (var i = 0; i < LABEL_ICON_PRESETS.length; i++) {
      if (LABEL_ICON_PRESETS[i].id === id) return LABEL_ICON_PRESETS[i];
    }
    return null;
  }

  function findIconPresetIdByChar(iconChar) {
    if (!iconChar) return 'none';
    var trimmed = String(iconChar).trim();
    for (var i = 0; i < LABEL_ICON_PRESETS.length; i++) {
      if (LABEL_ICON_PRESETS[i].icon && LABEL_ICON_PRESETS[i].icon === trimmed) {
        return LABEL_ICON_PRESETS[i].id;
      }
    }
    return 'keep';
  }

  /**
   * Splits a Gmail label name (including nested labels like "客户/💼 报价单") into
   * its leaf icon prefix (if any) and clean base name without the leaf icon.
   */
  function extractLabelIconAndBaseName(rawName) {
    var clean = String(rawName || '').trim();
    if (!clean) return { icon: '', baseName: '' };
    var parts = clean.split('/');
    var leaf = parts[parts.length - 1].trim();
    var m = leaf.match(/^([^\u4e00-\u9fa5a-z0-9\s]+)\s+(.+)$/i);
    if (m && m[1] && m[2]) {
      parts[parts.length - 1] = m[2].trim();
      return {
        icon: m[1].trim(),
        baseName: parts.join('/')
      };
    }
    return { icon: '', baseName: clean };
  }

  /**
   * Prepends an icon to a label name (or the leaf segment of a nested label like "Work/Billing"),
   * unless the leaf already starts with an emoji/symbol.
   */
  function applyIconToLabelName(rawName, iconChar) {
    var clean = String(rawName || '').trim();
    if (!clean || !iconChar) return clean;
    var parts = clean.split('/');
    var leaf = parts[parts.length - 1].trim();
    if (!leaf) return clean;
    // Skip if leaf already starts with a non-alphanumeric/non-CJK symbol or emoji
    if (/^[^\u4e00-\u9fa5a-z0-9]/i.test(leaf)) {
      return clean;
    }
    parts[parts.length - 1] = iconChar + ' ' + leaf;
    return parts.join('/');
  }

  // 6 Primary core labels + 4 Gmail native-tab aligned labels (1-to-1 with Promotions/Updates/Social/Forums)
  var DEFAULT_SEMANTIC_TAXONOMY = [
    {
      key: 'finance',
      icon: '💳',
      nameZh: '财务',
      nameEn: 'Finance',
      legacyNamesZh: ['财务账单'],
      descriptionZh: '需重点关注或处理的财务往来：待支付/逾期催缴、税务、报销审批、工资转账及大额/异常交易',
      descriptionEn: 'Important or actionable financial mail: payment due, overdue notices, tax, reimbursements, payroll & unusual charges',
      aliases: ['财务', '财务账单', '账单', '发票', '报销', '银行', '付款', 'finance', 'billing', 'invoice', 'invoices', 'receipts', 'payment', 'payments', 'bank'],
      defaultColorId: 'green',
      protectedCategory: false
    },
    {
      key: 'security',
      icon: '🛡️',
      nameZh: '安全',
      nameEn: 'Security',
      legacyNamesZh: ['账号安全'],
      descriptionZh: '验证码、身份验证、异常登录、密码重置与安全告警',
      descriptionEn: 'Verification codes, identity checks, unusual logins, password resets, security alerts',
      aliases: ['安全', '账号安全', '验证码', '登录', 'security', 'auth', 'alerts', 'account'],
      defaultColorId: 'red',
      protectedCategory: true
    },
    {
      key: 'orders',
      icon: '📦',
      nameZh: '订单',
      nameEn: 'Orders',
      legacyNamesZh: ['订单物流'],
      descriptionZh: '商品购买、订单确认、发货、快递物流及售后退换货',
      descriptionEn: 'Purchases, order confirmations, shipping, delivery tracking, returns & exchanges',
      aliases: ['订单', '订单物流', '物流', '快递', '购物', '配送', '退换货', 'orders', 'order', 'shipping', 'delivery', 'shopping', 'packages'],
      defaultColorId: 'blue',
      protectedCategory: false
    },
    {
      key: 'schedule',
      icon: '📅',
      nameZh: '日程',
      nameEn: 'Schedule',
      legacyNamesZh: ['日程预约'],
      descriptionZh: '会议邀请、预约、机票酒店行程及活动安排',
      descriptionEn: 'Meetings, appointments, events, travel bookings, and itineraries',
      aliases: ['日程', '日程预约', '会议', '预约', '行程', '旅行', '机票', '酒店', 'schedule', 'calendar', 'meetings', 'travel', 'trips', 'events'],
      defaultColorId: 'purple',
      protectedCategory: false
    },
    {
      key: 'documents',
      icon: '📄',
      nameZh: '协作',
      nameEn: 'Work',
      legacyNamesZh: ['文件协作', '工作协作', '服务支持'],
      legacyNamesEn: ['Documents', 'Support'],
      descriptionZh: '工作沟通、文档共享、审批合同、工单及客户服务支持',
      descriptionEn: 'Work docs, shared files, approvals, contracts, support tickets & project collaboration',
      aliases: ['协作', '工作协作', '文件协作', '服务支持', '文件', '文档', '审批', '合同', '客服', '工单', '售后', 'work', 'documents', 'docs', 'files', 'collaboration', 'drive', 'support', 'tickets', 'helpdesk'],
      defaultColorId: 'teal',
      protectedCategory: false
    },
    {
      key: 'personal',
      icon: '💬',
      nameZh: '个人',
      nameEn: 'Personal',
      legacyNamesZh: ['个人通信'],
      descriptionZh: '具有实际交流性质的真实人际往来与一对一直接通信',
      descriptionEn: 'Genuine person-to-person human correspondence and direct conversations',
      aliases: ['个人', '个人通信', '私信', '朋友', '家人', 'personal', 'people', 'family', 'friends'],
      defaultColorId: 'pink',
      protectedCategory: false
    },
    {
      key: 'notifications',
      icon: '🔔',
      nameZh: '动态',
      nameEn: 'Updates',
      legacyNamesZh: ['系统通知', '系统动态'],
      legacyNamesEn: ['Notifications'],
      descriptionZh: '无需立即回复或紧急处理的自动化通知与状态动态：银行/信用卡电子月结单、常规消费/扣款回执、电子发票、服务状态更新与常规系统提醒（对应 Gmail 动态）',
      descriptionEn: 'Automated non-urgent updates & confirmations: bank/credit-card monthly statements, routine payment receipts, e-invoices, status updates & system notices (Gmail Updates)',
      aliases: ['动态', '系统动态', '系统通知', '通知', '提醒', '月结单', '对账单', '回执', 'updates', 'notifications', 'notification', 'statements', 'receipts', 'system'],
      defaultColorId: 'soft_blue',
      defaultGmailCategory: 'CATEGORY_UPDATES',
      protectedCategory: false
    },
    {
      key: 'promotions',
      icon: '🏷️',
      nameZh: '推广',
      nameEn: 'Promotions',
      legacyNamesZh: ['营销推广'],
      descriptionZh: '商业广告、促销折扣、优惠券及品牌营销邮件（对应 Gmail 推广）',
      descriptionEn: 'Commercial ads, coupons, discounts, sales, and marketing emails (Gmail Promotions)',
      aliases: ['推广', '营销推广', '营销', '促销', '广告', '优惠', 'promotions', 'promo', 'deals', 'marketing', 'offers'],
      defaultColorId: 'gray',
      defaultGmailCategory: 'CATEGORY_PROMOTIONS',
      protectedCategory: false
    },
    {
      key: 'social',
      icon: '👥',
      nameZh: '社交',
      nameEn: 'Social',
      legacyNamesZh: ['社交互动'],
      descriptionZh: '社交平台点赞、评论、@提及、关注及好友社区动态（对应 Gmail 社交）',
      descriptionEn: 'Social network likes, comments, mentions, followers, and community activity (Gmail Social)',
      aliases: ['社交', '社交互动', '互动', '评论', '点赞', '关注', '好友', 'social', 'mentions', 'followers', 'linkedin', 'twitter', 'youtube'],
      defaultColorId: 'orange',
      defaultGmailCategory: 'CATEGORY_SOCIAL',
      protectedCategory: false
    },
    {
      key: 'forums',
      icon: '🗨️',
      nameZh: '论坛',
      nameEn: 'Forums',
      legacyNamesZh: ['论坛订阅', '订阅资讯'],
      legacyNamesEn: ['Newsletters'],
      descriptionZh: '社区论坛、邮件列表、开源讨论及定期资讯/周刊订阅（对应 Gmail 论坛）',
      descriptionEn: 'Online forums, mailing lists, open-source groups, and periodic newsletters/digests (Gmail Forums)',
      aliases: ['论坛', '论坛订阅', '订阅资讯', '社区', '讨论', '邮件列表', '订阅', '资讯', '周刊', '简报', 'forums', 'forum', 'groups', 'mailing list', 'newsletters', 'newsletter', 'digest'],
      defaultColorId: 'yellow',
      defaultGmailCategory: 'CATEGORY_FORUMS',
      protectedCategory: false
    }
  ];

  function formatDefaultLabelName(def, namingStyle, language, includeIcon) {
    var style = namingStyle || (language === 'en' ? 'en' : 'zh');
    var base = def.nameZh;
    if (style === 'en') base = def.nameEn;
    else if (style === 'bilingual') base = def.nameZh + ' / ' + def.nameEn;
    var withIcon = includeIcon !== false;
    return (withIcon && def.icon) ? (def.icon + ' ' + base) : base;
  }

  function getPlainBuiltInNames(def) {
    var names = [def.nameZh, def.nameEn, def.nameZh + ' / ' + def.nameEn];
    var legacyZh = Array.isArray(def.legacyNamesZh) ? def.legacyNamesZh : [];
    var legacyEn = Array.isArray(def.legacyNamesEn) ? def.legacyNamesEn : [];
    for (var i = 0; i < legacyZh.length; i++) {
      names.push(legacyZh[i]);
      names.push(legacyZh[i] + ' / ' + def.nameEn);
    }
    for (var j = 0; j < legacyEn.length; j++) {
      names.push(legacyEn[j]);
      names.push(def.nameZh + ' / ' + legacyEn[j]);
    }
    return names;
  }

  function getAllBuiltInNames(def) {
    var plain = getPlainBuiltInNames(def);
    var icons = def.icon ? [def.icon] : [];
    if (def.key === 'forums') icons.push('📰');
    if (def.key === 'documents') icons.push('🎧');
    var out = plain.slice();
    for (var k = 0; k < icons.length; k++) {
      for (var i = 0; i < plain.length; i++) {
        out.push(icons[k] + ' ' + plain[i]);
      }
    }
    return out;
  }

  /**
   * If a default label still uses one of the plain built-in names without an icon
   * (e.g. "财务" or legacy "财务账单" or "Finance"), upgrades it in Gmail to include its category icon.
   * Never touches user-customized names or labels that already have an emoji/icon.
   */
  function maybeUpgradePlainDefaultLabelIcon(gmailLabelId, currentName, def) {
    if (!gmailLabelId || !currentName || !def || !def.icon) return currentName;
    var plain = getPlainBuiltInNames(def);
    if (plain.indexOf(currentName) === -1) return currentName;
    var isCurrentEn = currentName === def.nameEn || (Array.isArray(def.legacyNamesEn) && def.legacyNamesEn.indexOf(currentName) !== -1);
    var isBilingual = currentName.indexOf(' / ') !== -1;
    var canonicalBase = isBilingual ? (def.nameZh + ' / ' + def.nameEn) : (isCurrentEn ? def.nameEn : def.nameZh);
    var target = def.icon + ' ' + canonicalBase;
    try {
      var patched = GmailService.updateLabelName(gmailLabelId, target);
      return (patched && patched.name) || target;
    } catch (e) {
      return currentName;
    }
  }

  function getLocalizedDescription(def, language) {
    return language === 'en' ? def.descriptionEn : def.descriptionZh;
  }

  function isSystemLabelId(labelId, gmailLabelObj) {
    if (!labelId) return true;
    if (SYSTEM_LABEL_IDS[labelId]) return true;
    if (gmailLabelObj && gmailLabelObj.type === 'system') return true;
    if (/^CATEGORY_/i.test(labelId)) return true;
    return false;
  }

  function isInternalPluginLabelName(labelName, config) {
    var name = String(labelName || '').trim().toLowerCase();
    if (!name) return false;
    var skipName = String((config && config.skipLabelName) || 'AI/Skip').toLowerCase();
    var reviewName = String((config && config.needsReviewLabelName) || 'AI/NeedsReview').toLowerCase();
    return name === skipName || name === reviewName || name === 'ai' || name === 'ai/processed';
  }

  /**
   * Builds an indexed lookup context of all live Gmail labels.
   */
  function buildLabelContext(config, liveLabelsOverride) {
    var rawLabels = liveLabelsOverride || GmailService.listLabels();
    var byId = {};
    var byNameLower = {};
    var userContentLabels = [];
    var skipLabelId = '';
    var needsReviewLabelId = '';
    var skipNameLower = String((config && config.skipLabelName) || 'AI/Skip').toLowerCase();
    var reviewNameLower = String((config && config.needsReviewLabelName) || 'AI/NeedsReview').toLowerCase();
    var statusSet = {};
    var statusIds = (config && Array.isArray(config.statusLabelIds)) ? config.statusLabelIds : [];
    for (var s = 0; s < statusIds.length; s++) {
      statusSet[statusIds[s]] = true;
    }

    for (var i = 0; i < rawLabels.length; i++) {
      var lbl = rawLabels[i];
      if (!lbl || !lbl.id) continue;
      byId[lbl.id] = lbl;
      var lowerName = String(lbl.name || '').trim().toLowerCase();
      if (lowerName) byNameLower[lowerName] = lbl;

      if (lowerName === skipNameLower) skipLabelId = lbl.id;
      if (lowerName === reviewNameLower) needsReviewLabelId = lbl.id;

      if (!isSystemLabelId(lbl.id, lbl) && !isInternalPluginLabelName(lbl.name, config)) {
        if (!statusSet[lbl.id]) {
          userContentLabels.push(lbl);
        }
      }
    }

    return {
      all: rawLabels,
      byId: byId,
      byNameLower: byNameLower,
      userContentLabels: userContentLabels,
      skipLabelId: skipLabelId,
      needsReviewLabelId: needsReviewLabelId,
      statusSet: statusSet
    };
  }

  /**
   * Extracts only user content classification label IDs from a message's labelIds.
   * Explicitly excludes Gmail system labels (INBOX, UNREAD, IMPORTANT, CATEGORY_*, etc.),
   * plugin internal labels (AI/Skip, AI/NeedsReview), and user-marked status labels.
   */
  function getUserContentLabelIds(messageLabelIds, labelContext, config) {
    if (!Array.isArray(messageLabelIds)) return [];
    var out = [];
    for (var i = 0; i < messageLabelIds.length; i++) {
      var id = messageLabelIds[i];
      var lbl = labelContext.byId[id];
      if (isSystemLabelId(id, lbl)) continue;
      if (id === labelContext.skipLabelId || id === labelContext.needsReviewLabelId) continue;
      if (lbl && isInternalPluginLabelName(lbl.name, config)) continue;
      if (labelContext.statusSet && labelContext.statusSet[id]) continue;
      out.push(id);
    }
    return out;
  }

  function ensureInternalLabel(labelName, colorObj) {
    var live = GmailService.listLabels();
    var targetLower = String(labelName || '').trim().toLowerCase();
    for (var i = 0; i < live.length; i++) {
      if (String(live[i].name || '').trim().toLowerCase() === targetLower) {
        return live[i];
      }
    }
    return GmailService.createLabel(labelName, colorObj);
  }

  /**
   * Finds the best matching existing Gmail user label for a default taxonomy item.
   * Supports nested labels by checking both the full name and the leaf segment.
   */
  function findBestMatchingExistingLabel(def, userLabels, usedIds) {
    var aliases = def.aliases.concat([def.nameZh.toLowerCase(), def.nameEn.toLowerCase(), (def.nameZh + ' / ' + def.nameEn).toLowerCase()]);

    // Pass 1: exact match on full name or leaf segment
    for (var i = 0; i < userLabels.length; i++) {
      var lbl = userLabels[i];
      if (usedIds[lbl.id]) continue;
      var fullLower = String(lbl.name || '').trim().toLowerCase();
      var segments = fullLower.split('/');
      var leaf = segments[segments.length - 1].trim();
      for (var a = 0; a < aliases.length; a++) {
        if (fullLower === aliases[a] || leaf === aliases[a]) {
          return lbl;
        }
      }
    }

    // Pass 2: substring match on leaf segment
    for (var j = 0; j < userLabels.length; j++) {
      var lbl2 = userLabels[j];
      if (usedIds[lbl2.id]) continue;
      var leaf2 = String(lbl2.name || '').trim().toLowerCase().split('/').pop().trim();
      for (var b = 0; b < aliases.length; b++) {
        if (aliases[b].length >= 2 && (leaf2.indexOf(aliases[b]) !== -1 || aliases[b].indexOf(leaf2) !== -1)) {
          return lbl2;
        }
      }
    }

    return null;
  }

  /**
   * Builds a user-confirmable label initialization plan for the chosen mode:
   * - existing: only existing Gmail user labels (no new labels created)
   * - default: all 10 universal default labels (reusing exact matches if already present)
   * - hybrid (default): maps similar existing labels to defaults + recommends missing defaults
   */
  function buildInitializationPlan(mode, namingStyle, languageOverride, includeIconsOverride) {
    var cfg = ConfigManager.getConfig();
    var lang = languageOverride || cfg.language || 'zh-CN';
    var targetMode = ConfigManager.ALLOWED_MODES.indexOf(mode) !== -1 ? mode : cfg.labelMode;
    var defaultStyleForLang = lang === 'en' ? 'en' : 'zh';
    var style = ConfigManager.ALLOWED_NAMING_STYLES.indexOf(namingStyle) !== -1
      ? namingStyle
      : (cfg.labelNamingStyle || defaultStyleForLang);
    var includeIcons = includeIconsOverride !== undefined ? Boolean(includeIconsOverride) : (cfg.labelIconsEnabled !== false);
    var ctx = buildLabelContext(cfg);
    var userLabels = ctx.userContentLabels;

    var mappedExisting = [];
    var suggestedCreate = [];
    var extraExisting = [];
    var usedIds = {};

    if (targetMode === 'existing') {
      for (var i = 0; i < userLabels.length; i++) {
        extraExisting.push({
          key: 'user_' + userLabels[i].id,
          gmailLabelId: userLabels[i].id,
          name: userLabels[i].name,
          description: userLabels[i].name,
          enabled: true,
          automationLevel: 'label_only',
          action: 'use_existing'
        });
      }
      return {
        mode: targetMode,
        namingStyle: style,
        language: lang,
        includeIcons: includeIcons,
        mappedExisting: mappedExisting,
        suggestedCreate: suggestedCreate,
        extraExisting: extraExisting
      };
    }

    for (var d = 0; d < DEFAULT_SEMANTIC_TAXONOMY.length; d++) {
      var def = DEFAULT_SEMANTIC_TAXONOMY[d];
      var desiredName = formatDefaultLabelName(def, style, lang, includeIcons);
      var localizedDesc = getLocalizedDescription(def, lang);

      var matched = null;
      if (targetMode === 'hybrid') {
        matched = findBestMatchingExistingLabel(def, userLabels, usedIds);
      } else {
        var exact = ctx.byNameLower[desiredName.toLowerCase()] ||
          ctx.byNameLower[(def.icon ? (def.icon + ' ' + def.nameZh) : def.nameZh).toLowerCase()] ||
          ctx.byNameLower[(def.icon ? (def.icon + ' ' + def.nameEn) : def.nameEn).toLowerCase()] ||
          ctx.byNameLower[def.nameZh.toLowerCase()] ||
          ctx.byNameLower[def.nameEn.toLowerCase()];
        if (exact && !usedIds[exact.id]) {
          matched = exact;
        }
      }

      if (matched) {
        usedIds[matched.id] = true;
        mappedExisting.push({
          key: def.key,
          gmailLabelId: matched.id,
          name: matched.name,
          defaultName: desiredName,
          nameZh: def.nameZh,
          nameEn: def.nameEn,
          description: localizedDesc,
          enabled: true,
          automationLevel: 'label_only',
          gmailCategory: def.defaultGmailCategory || '',
          isDefault: true,
          protectedCategory: def.protectedCategory,
          action: 'map_existing'
        });
      } else {
        suggestedCreate.push({
          key: def.key,
          gmailLabelId: '',
          name: desiredName,
          nameZh: def.nameZh,
          nameEn: def.nameEn,
          description: localizedDesc,
          enabled: true,
          automationLevel: 'label_only',
          gmailCategory: def.defaultGmailCategory || '',
          isDefault: true,
          protectedCategory: def.protectedCategory,
          action: 'create_default'
        });
      }
    }

    if (targetMode === 'hybrid') {
      for (var u = 0; u < userLabels.length; u++) {
        if (!usedIds[userLabels[u].id]) {
          extraExisting.push({
            key: 'user_' + userLabels[u].id,
            gmailLabelId: userLabels[u].id,
            name: userLabels[u].name,
            description: userLabels[u].name,
            enabled: false,
            automationLevel: 'label_only',
            isDefault: false,
            protectedCategory: false,
            action: 'keep_existing_optional'
          });
        }
      }
    }

    return {
      mode: targetMode,
      namingStyle: style,
      language: lang,
      includeIcons: includeIcons,
      mappedExisting: mappedExisting,
      suggestedCreate: suggestedCreate,
      extraExisting: extraExisting
    };
  }

  /**
   * Applies a user-confirmed initialization plan:
   * - Creates ONLY the confirmed missing default labels (never silently creates unconfirmed labels)
   * - Ensures AI/Skip exists
   * - Saves label mappings keyed by immutable Gmail Label ID
   */
  function applyInitializationPlan(plan, confirmedCreateKeys, confirmedExtraIds) {
    var cfg = ConfigManager.getConfig();
    var createSet = {};
    if (Array.isArray(confirmedCreateKeys)) {
      for (var i = 0; i < confirmedCreateKeys.length; i++) {
        createSet[confirmedCreateKeys[i]] = true;
      }
    } else if (confirmedCreateKeys === 'ALL') {
      for (var a = 0; a < plan.suggestedCreate.length; a++) {
        createSet[plan.suggestedCreate[a].key] = true;
      }
    }

    var extraEnableSet = {};
    if (Array.isArray(confirmedExtraIds)) {
      for (var e = 0; e < confirmedExtraIds.length; e++) {
        extraEnableSet[confirmedExtraIds[e]] = true;
      }
    }

    var finalLabels = [];
    var createdCount = 0;

    var includeIcons = plan.includeIcons !== undefined ? Boolean(plan.includeIcons) : (cfg.labelIconsEnabled !== false);

    // 1. Existing mapped defaults (preserve custom names, add icon to plain built-in names when enabled, and ensure color)
    for (var m = 0; m < plan.mappedExisting.length; m++) {
      var mp = plan.mappedExisting[m];
      var mpDef = getTaxonomyByKey(mp.key);
      var upgradedName = (includeIcons && mpDef)
        ? maybeUpgradePlainDefaultLabelIcon(mp.gmailLabelId, mp.name, mpDef)
        : mp.name;
      var mpPreset = pickDefaultColorPreset(mp, finalLabels);
      var mpColor = ensureLabelHasColor(mp.gmailLabelId, mpPreset);
      finalLabels.push(Object.assign({}, mp, {
        name: upgradedName,
        colorBg: mpColor.colorBg,
        colorText: mpColor.colorText,
        colorExplicitNone: false
      }));
    }

    // 2. Confirmed new default labels (created with curated Gmail official label colors!)
    for (var c = 0; c < plan.suggestedCreate.length; c++) {
      var item = plan.suggestedCreate[c];
      if (!createSet[item.key]) continue;
      var defItem = getTaxonomyByKey(item.key);
      var colorPreset = defItem ? getColorPresetById(defItem.defaultColorId) : pickDefaultColorPreset(item, finalLabels);
      var created = ensureInternalLabel(item.name, colorPreset);
      createdCount++;
      var finalBg = (created.color && created.color.backgroundColor) ? String(created.color.backgroundColor) : '';
      var finalText = (created.color && created.color.textColor) ? String(created.color.textColor) : '';
      if (!finalBg) {
        var ensuredColor = ensureLabelHasColor(created.id, colorPreset);
        finalBg = ensuredColor.colorBg || (colorPreset ? colorPreset.backgroundColor : '');
        finalText = ensuredColor.colorText || (colorPreset ? colorPreset.textColor : '');
      }
      finalLabels.push({
        key: item.key,
        gmailLabelId: created.id,
        name: created.name,
        nameZh: item.nameZh,
        nameEn: item.nameEn,
        description: item.description,
        enabled: true,
        automationLevel: 'label_only',
        gmailCategory: item.gmailCategory || (defItem && defItem.defaultGmailCategory) || '',
        isDefault: true,
        protectedCategory: item.protectedCategory,
        colorBg: finalBg,
        colorText: finalText,
        colorExplicitNone: false
      });
    }

    // 3. Remaining existing user labels (assign balanced default colors to enabled uncolored labels)
    for (var x = 0; x < plan.extraExisting.length; x++) {
      var ex = plan.extraExisting[x];
      var shouldEnable = plan.mode === 'existing' ? true : Boolean(extraEnableSet[ex.gmailLabelId]);
      var exColor = shouldEnable
        ? ensureLabelHasColor(ex.gmailLabelId, pickDefaultColorPreset(ex, finalLabels))
        : ensureLabelHasColor(ex.gmailLabelId, null);
      finalLabels.push(Object.assign({}, ex, {
        enabled: shouldEnable,
        colorBg: exColor.colorBg,
        colorText: exColor.colorText,
        colorExplicitNone: false
      }));
    }

    // Ensure AI/Skip exclusion label exists (with subtle official gray color by default)
    ensureInternalLabel(cfg.skipLabelName || 'AI/Skip', getColorPresetById('gray'));

    var savedCfg = ConfigManager.saveConfig({
      labelMode: plan.mode,
      labelNamingStyle: plan.namingStyle,
      labelIconsEnabled: includeIcons,
      labels: finalLabels
    });

    return {
      labels: savedCfg.labels,
      createdCount: createdCount,
      mappedCount: plan.mappedExisting.length,
      totalCount: savedCfg.labels.length
    };
  }

  /**
   * Matches a label name (including optional emoji prefix or nested leaf) back to a built-in default taxonomy item.
   */
  function matchDefaultTaxonomyByName(labelName) {
    var raw = String(labelName || '').trim().toLowerCase();
    if (!raw) return null;
    var leaf = raw.split('/').pop().trim();
    // Strip leading symbols/emoji/spaces (e.g. "💰 财务账单" -> "财务账单")
    var cleanedLeaf = leaf.replace(/^[^\u4e00-\u9fa5a-z0-9]+/i, '').trim();
    for (var i = 0; i < DEFAULT_SEMANTIC_TAXONOMY.length; i++) {
      var def = DEFAULT_SEMANTIC_TAXONOMY[i];
      var candidates = [
        def.nameZh.toLowerCase(),
        def.nameEn.toLowerCase(),
        (def.nameZh + ' / ' + def.nameEn).toLowerCase()
      ];
      if (candidates.indexOf(leaf) !== -1 || candidates.indexOf(cleanedLeaf) !== -1) {
        return def;
      }
    }
    return null;
  }

  /**
   * Synchronizes configured labels against live Gmail labels strictly by gmailLabelId.
   * - Calls GmailService.getLabel(id) to fetch real Gmail label colors (since users.labels.list omits color!).
   * - Renaming a label in Gmail automatically updates its display name while preserving its ID & rules.
   * - Recognizes built-in default category keys for previously added labels so icons & default color presets work.
   * - Discovers newly created user labels in Gmail (added as disabled until user enables).
   * - Safely disables labels that were deleted from Gmail.
   */
  function syncLabelsWithGmail(options) {
    var opts = options || {};
    var readOnly = Boolean(opts.readOnly);
    var started = Date.now();
    var cfg = ConfigManager.getConfig();
    var ctx = buildLabelContext(cfg);
    var configured = cfg.labels || [];
    var configuredById = {};
    var updated = [];
    var renamedCount = 0;
    var colorSyncedCount = 0;
    var missingCount = 0;
    var addedCount = 0;
    var syncErrors = 0;

    for (var i = 0; i < configured.length; i++) {
      var entry = Object.assign({}, configured[i]);
      configuredById[entry.gmailLabelId] = true;
      var live = ctx.byId[entry.gmailLabelId];
      if (live) {
        if (entry.name !== live.name) {
          entry.name = live.name;
          renamedCount++;
        }

        // Backfill default taxonomy key for labels created before v0.2.0 or via manual mode
        if (!entry.isDefault || !getTaxonomyByKey(entry.key)) {
          var matchedDef = matchDefaultTaxonomyByName(live.name);
          if (matchedDef) {
            entry.key = matchedDef.key;
            entry.isDefault = true;
            entry.nameZh = matchedDef.nameZh;
            entry.nameEn = matchedDef.nameEn;
            entry.protectedCategory = matchedDef.protectedCategory;
          }
        }

        // Upgrade plain-text built-in default label names when labelIconsEnabled is ON (skipped in readOnly sync)
        var syncDef = entry.isDefault ? getTaxonomyByKey(entry.key) : null;
        if (!readOnly && syncDef && cfg.labelIconsEnabled !== false) {
          var withIconName = maybeUpgradePlainDefaultLabelIcon(entry.gmailLabelId, entry.name, syncDef);
          if (withIconName !== entry.name) {
            entry.name = withIconName;
            renamedCount++;
          }
        }

        // users.labels.list does NOT include color; fetch via labels.get within safe interactive time budget (12s)
        if ((Date.now() - started) < 12000) {
          try {
            var fullLbl = GmailService.getLabel(entry.gmailLabelId);
            var nextBg = (fullLbl && fullLbl.color && fullLbl.color.backgroundColor) ? String(fullLbl.color.backgroundColor) : '';
            var nextText = (fullLbl && fullLbl.color && fullLbl.color.textColor) ? String(fullLbl.color.textColor) : '';
            // Auto-assign a default Gmail color to uncolored active/default labels (skipped in readOnly sync or when colorExplicitNone)
            if (!readOnly && !nextBg && !entry.colorExplicitNone && (entry.enabled || entry.isDefault)) {
              var autoPreset = pickDefaultColorPreset(entry, updated);
              if (autoPreset && autoPreset.backgroundColor && autoPreset.textColor) {
                GmailService.updateLabelColor(entry.gmailLabelId, {
                  backgroundColor: autoPreset.backgroundColor,
                  textColor: autoPreset.textColor
                });
                nextBg = autoPreset.backgroundColor;
                nextText = autoPreset.textColor;
              }
            }
            if (entry.colorBg !== nextBg || entry.colorText !== nextText) {
              entry.colorBg = nextBg;
              entry.colorText = nextText;
              colorSyncedCount++;
            }
          } catch (getErr) {
            syncErrors++;
          }
        }
        updated.push(entry);
      } else {
        entry.enabled = false;
        missingCount++;
        updated.push(entry);
      }
    }

    // Add newly created Gmail user content labels (disabled by default until user opts in)
    for (var j = 0; j < ctx.userContentLabels.length; j++) {
      var u = ctx.userContentLabels[j];
      if (!configuredById[u.id]) {
        var newBg = '';
        var newText = '';
        if ((Date.now() - started) < 12000) {
          try {
            var fullNew = GmailService.getLabel(u.id);
            if (fullNew && fullNew.color && fullNew.color.backgroundColor) {
              newBg = String(fullNew.color.backgroundColor);
              newText = fullNew.color.textColor ? String(fullNew.color.textColor) : '';
            }
          } catch (e2) {
            // Ignore
          }
        }
        var defMatch = matchDefaultTaxonomyByName(u.name);
        updated.push({
          key: defMatch ? defMatch.key : ('user_' + u.id),
          gmailLabelId: u.id,
          name: u.name,
          nameZh: defMatch ? defMatch.nameZh : u.name,
          nameEn: defMatch ? defMatch.nameEn : u.name,
          description: defMatch ? getLocalizedDescription(defMatch, cfg.language) : u.name,
          enabled: false,
          automationLevel: 'label_only',
          isDefault: Boolean(defMatch),
          protectedCategory: defMatch ? defMatch.protectedCategory : false,
          colorBg: newBg,
          colorText: newText
        });
        addedCount++;
      }
    }

    var saved = ConfigManager.saveConfig({ labels: updated });
    return {
      labels: saved.labels,
      renamedCount: renamedCount,
      colorSyncedCount: colorSyncedCount,
      missingCount: missingCount,
      addedCount: addedCount
    };
  }

  function updateLabelSetting(gmailLabelId, updates) {
    var cfg = ConfigManager.getConfig();
    var labels = (cfg.labels || []).slice();
    var found = false;
    for (var i = 0; i < labels.length; i++) {
      if (labels[i].gmailLabelId === gmailLabelId) {
        labels[i] = Object.assign({}, labels[i], updates);
        found = true;
        break;
      }
    }
    if (!found) {
      throw new Error('Label ID not found: ' + gmailLabelId);
    }
    return ConfigManager.saveConfig({ labels: labels });
  }

  function addCustomLabel(name, description, automationLevel, colorPresetId, gmailCategory) {
    var cleanName = String(name || '').trim();
    if (!cleanName) {
      throw new Error('标签名称不能为空 / Label name is required.');
    }
    var cfg = ConfigManager.getConfig();
    var labels = (cfg.labels || []).slice();
    var normalizedCat = (gmailCategory && ConfigManager.ALLOWED_GMAIL_CATEGORIES.indexOf(String(gmailCategory)) !== -1)
      ? String(gmailCategory)
      : '';
    var explicitNone = colorPresetId === 'none';
    var preset = explicitNone
      ? null
      : ((colorPresetId && getColorPresetById(colorPresetId)) || pickDefaultColorPreset({ name: cleanName }, labels));
    var created = ensureInternalLabel(cleanName, preset);
    var resolvedBg = (created.color && created.color.backgroundColor) ? String(created.color.backgroundColor) : '';
    var resolvedText = (created.color && created.color.textColor) ? String(created.color.textColor) : '';
    if (!explicitNone && preset && preset.backgroundColor) {
      if (colorPresetId && colorPresetId !== 'keep') {
        try {
          GmailService.updateLabelColor(created.id, {
            backgroundColor: preset.backgroundColor,
            textColor: preset.textColor
          });
          resolvedBg = preset.backgroundColor;
          resolvedText = preset.textColor;
        } catch (eColor) {
          // Keep existing color
        }
      } else if (!resolvedBg) {
        var ensured = ensureLabelHasColor(created.id, preset);
        resolvedBg = ensured.colorBg || preset.backgroundColor;
        resolvedText = ensured.colorText || preset.textColor;
      }
    }

    var exists = false;
    for (var i = 0; i < labels.length; i++) {
      if (labels[i].gmailLabelId === created.id) {
        labels[i].description = String(description || cleanName).trim();
        labels[i].enabled = true;
        labels[i].automationLevel = automationLevel || 'label_only';
        labels[i].gmailCategory = normalizedCat;
        labels[i].colorBg = explicitNone ? '' : (resolvedBg || labels[i].colorBg || '');
        labels[i].colorText = explicitNone ? '' : (resolvedText || labels[i].colorText || '');
        labels[i].colorExplicitNone = explicitNone;
        exists = true;
        break;
      }
    }
    if (!exists) {
      labels.push({
        key: 'user_' + created.id,
        gmailLabelId: created.id,
        name: created.name,
        nameZh: created.name,
        nameEn: created.name,
        description: String(description || cleanName).trim(),
        enabled: true,
        automationLevel: automationLevel || 'label_only',
        gmailCategory: normalizedCat,
        isDefault: false,
        protectedCategory: false,
        colorBg: explicitNone ? '' : resolvedBg,
        colorText: explicitNone ? '' : resolvedText,
        colorExplicitNone: explicitNone
      });
    }
    return ConfigManager.saveConfig({ labels: labels });
  }

  /**
   * Updates an existing Gmail label's name and/or icon prefix (works for both custom & default labels).
   * Respects nested labels (e.g. "客户/报价单" + "💼" -> "客户/💼 报价单").
   */
  function renameLabelWithIcon(gmailLabelId, newBaseName, iconPresetId) {
    if (!gmailLabelId) return { renamed: false, name: '' };
    var cfg = ConfigManager.getConfig();
    var target = null;
    for (var i = 0; i < (cfg.labels || []).length; i++) {
      if (cfg.labels[i].gmailLabelId === gmailLabelId) {
        target = cfg.labels[i];
        break;
      }
    }
    if (!target) {
      throw new Error('Label ID not found: ' + gmailLabelId);
    }

    var currentParts = extractLabelIconAndBaseName(target.name);
    var typedRaw = (newBaseName !== undefined && newBaseName !== null) ? String(newBaseName).trim() : '';
    var inputParts = typedRaw ? extractLabelIconAndBaseName(typedRaw) : currentParts;
    var cleanBase = inputParts.baseName || currentParts.baseName;
    if (!cleanBase) {
      throw new Error('标签名称不能为空 / Label name is required.');
    }

    var finalName = cleanBase;
    if (iconPresetId === 'none') {
      finalName = cleanBase;
    } else if (!iconPresetId || iconPresetId === 'keep') {
      var keptIcon = inputParts.icon || currentParts.icon;
      finalName = keptIcon ? applyIconToLabelName(cleanBase, keptIcon) : cleanBase;
    } else {
      var preset = getIconPresetById(iconPresetId);
      if (preset && preset.icon) {
        finalName = applyIconToLabelName(cleanBase, preset.icon);
      } else {
        finalName = cleanBase;
      }
    }

    if (finalName === target.name) {
      return { renamed: false, name: target.name };
    }

    var patched = GmailService.updateLabelName(gmailLabelId, finalName);
    var confirmedName = (patched && patched.name) ? String(patched.name) : finalName;
    updateLabelSetting(gmailLabelId, { name: confirmedName });
    return { renamed: true, name: confirmedName };
  }

  function applyColorPresetToLabel(gmailLabelId, colorPresetId) {
    if (!gmailLabelId || colorPresetId === 'keep') return null;
    var preset = getColorPresetById(colorPresetId);
    if (!preset) return null;
    var colorObj = preset.backgroundColor ? { backgroundColor: preset.backgroundColor, textColor: preset.textColor } : null;
    var patched = GmailService.updateLabelColor(gmailLabelId, colorObj);
    updateLabelSetting(gmailLabelId, {
      colorBg: colorObj ? colorObj.backgroundColor : '',
      colorText: colorObj ? colorObj.textColor : '',
      colorExplicitNone: colorPresetId === 'none'
    });
    return patched;
  }

  /**
   * One-click helper to apply curated Gmail official colors to all built-in default labels
   * AND assign balanced official colors to any enabled custom labels that currently have no color.
   */
  function applyRecommendedColorsToDefaults() {
    var cfg = ConfigManager.getConfig();
    var labels = (cfg.labels || []).slice();
    var updatedCount = 0;
    var failedCount = 0;
    for (var i = 0; i < labels.length; i++) {
      var lbl = labels[i];
      if (!lbl.gmailLabelId) continue;
      var def = getTaxonomyByKey(lbl.key) || matchDefaultTaxonomyByName(lbl.name);
      var preset = null;
      if (def && def.defaultColorId) {
        preset = getColorPresetById(def.defaultColorId);
      } else if (lbl.enabled && !lbl.colorBg) {
        preset = pickDefaultColorPreset(lbl, labels);
      }
      if (!preset || !preset.backgroundColor) continue;
      try {
        GmailService.updateLabelColor(lbl.gmailLabelId, {
          backgroundColor: preset.backgroundColor,
          textColor: preset.textColor
        });
        if (def) {
          lbl.key = def.key;
          lbl.isDefault = true;
          if (cfg.labelIconsEnabled !== false) {
            var upgraded = maybeUpgradePlainDefaultLabelIcon(lbl.gmailLabelId, lbl.name, def);
            if (upgraded !== lbl.name) {
              lbl.name = upgraded;
            }
          }
        }
        lbl.colorBg = preset.backgroundColor;
        lbl.colorText = preset.textColor;
        lbl.colorExplicitNone = false;
        updatedCount++;
      } catch (e) {
        failedCount++;
        AppLogger.warn('apply_label_color_failed', {
          outcome: 'color_update_error',
          error: String(e && e.message ? e.message : e)
        });
      }
    }
    ConfigManager.saveConfig({ labels: labels });
    return { updatedCount: updatedCount, failedCount: failedCount };
  }

  function getEnabledLabels(config, labelContext) {
    var cfg = config || ConfigManager.getConfig();
    var labels = cfg.labels || [];
    var out = [];
    for (var i = 0; i < labels.length; i++) {
      var l = labels[i];
      if (!l.enabled || !l.gmailLabelId) continue;
      if (labelContext && !labelContext.byId[l.gmailLabelId]) continue;
      // Always reflect live Gmail name if label was renamed
      var liveName = (labelContext && labelContext.byId[l.gmailLabelId])
        ? labelContext.byId[l.gmailLabelId].name
        : l.name;
      out.push(Object.assign({}, l, { name: liveName }));
    }
    return out;
  }

  function getTaxonomyByKey(key) {
    for (var i = 0; i < DEFAULT_SEMANTIC_TAXONOMY.length; i++) {
      if (DEFAULT_SEMANTIC_TAXONOMY[i].key === key) return DEFAULT_SEMANTIC_TAXONOMY[i];
    }
    return null;
  }

  /**
   * Updates default labels' semantic descriptions to match the newly selected language
   * (only updates labels still using a built-in default description so user customizations are preserved).
   */
  function localizeDefaultLabelDescriptions(language) {
    var cfg = ConfigManager.getConfig();
    var labels = (cfg.labels || []).slice();
    var changed = false;
    for (var i = 0; i < labels.length; i++) {
      var lbl = labels[i];
      if (!lbl.isDefault) continue;
      var def = getTaxonomyByKey(lbl.key);
      if (!def) continue;
      if (lbl.description === def.descriptionZh || lbl.description === def.descriptionEn || !lbl.description) {
        lbl.description = getLocalizedDescription(def, language);
        changed = true;
      }
    }
    if (changed) {
      ConfigManager.saveConfig({ labels: labels });
    }
    return changed;
  }

  /**
   * Renames built-in default Gmail labels (that still carry one of the built-in zh/en/bilingual names)
   * to match the user's selected language / namingStyle. Never renames user's custom labels.
   */
  function localizeDefaultGmailLabelNames(language, namingStyle, includeIconsOverride) {
    var cfg = ConfigManager.getConfig();
    var lang = language || cfg.language || 'zh-CN';
    var style = namingStyle || (lang === 'en' ? 'en' : 'zh');
    var includeIcons = includeIconsOverride !== undefined ? Boolean(includeIconsOverride) : (cfg.labelIconsEnabled !== false);
    var labels = (cfg.labels || []).slice();
    var renamed = 0;

    for (var i = 0; i < labels.length; i++) {
      var lbl = labels[i];
      if (!lbl.isDefault || !lbl.gmailLabelId) continue;
      var def = getTaxonomyByKey(lbl.key);
      if (!def) continue;

      var builtInNames = getAllBuiltInNames(def);
      var targetName = formatDefaultLabelName(def, style, lang, includeIcons);
      if (builtInNames.indexOf(lbl.name) !== -1 && lbl.name !== targetName) {
        try {
          var patched = GmailService.updateLabelName(lbl.gmailLabelId, targetName);
          lbl.name = (patched && patched.name) || targetName;
          renamed++;
        } catch (e) {
          // Ignore conflict if target label name already exists in Gmail
        }
      }
      if (lbl.description === def.descriptionZh || lbl.description === def.descriptionEn || !lbl.description) {
        lbl.description = getLocalizedDescription(def, lang);
      }
    }

    ConfigManager.saveConfig({
      language: lang,
      labelNamingStyle: style,
      labelIconsEnabled: includeIcons,
      labels: labels
    });
    return { renamedCount: renamed };
  }

  function addSkipLabelToMessage(messageId) {
    var cfg = ConfigManager.getConfig();
    var skipLabel = ensureInternalLabel(cfg.skipLabelName || 'AI/Skip', getColorPresetById('gray'));
    GmailService.modifyMessage(messageId, [skipLabel.id], []);
    return skipLabel;
  }

  return {
    SYSTEM_LABEL_IDS: SYSTEM_LABEL_IDS,
    GMAIL_COLOR_PRESETS: GMAIL_COLOR_PRESETS,
    LABEL_ICON_PRESETS: LABEL_ICON_PRESETS,
    getIconPresetById: getIconPresetById,
    findIconPresetIdByChar: findIconPresetIdByChar,
    extractLabelIconAndBaseName: extractLabelIconAndBaseName,
    applyIconToLabelName: applyIconToLabelName,
    renameLabelWithIcon: renameLabelWithIcon,
    getColorPresetById: getColorPresetById,
    findColorPresetIdByHex: findColorPresetIdByHex,
    pickDefaultColorPreset: pickDefaultColorPreset,
    ensureLabelHasColor: ensureLabelHasColor,
    DEFAULT_SEMANTIC_TAXONOMY: DEFAULT_SEMANTIC_TAXONOMY,
    formatDefaultLabelName: formatDefaultLabelName,
    getLocalizedDescription: getLocalizedDescription,
    localizeDefaultLabelDescriptions: localizeDefaultLabelDescriptions,
    localizeDefaultGmailLabelNames: localizeDefaultGmailLabelNames,
    addSkipLabelToMessage: addSkipLabelToMessage,
    applyColorPresetToLabel: applyColorPresetToLabel,
    applyRecommendedColorsToDefaults: applyRecommendedColorsToDefaults,
    isSystemLabelId: isSystemLabelId,
    isInternalPluginLabelName: isInternalPluginLabelName,
    buildLabelContext: buildLabelContext,
    getUserContentLabelIds: getUserContentLabelIds,
    ensureInternalLabel: ensureInternalLabel,
    buildInitializationPlan: buildInitializationPlan,
    applyInitializationPlan: applyInitializationPlan,
    syncLabelsWithGmail: syncLabelsWithGmail,
    updateLabelSetting: updateLabelSetting,
    addCustomLabel: addCustomLabel,
    getEnabledLabels: getEnabledLabels
  };
})();
