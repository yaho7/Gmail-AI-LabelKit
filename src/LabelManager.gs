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

  var DEFAULT_SEMANTIC_TAXONOMY = [
    {
      key: 'finance',
      nameZh: '财务账单',
      nameEn: 'Finance',
      descriptionZh: '付款、账单、发票、退款、银行交易、订阅续费',
      descriptionEn: 'Payments, bills, invoices, refunds, bank transactions, subscription renewals',
      aliases: ['账单', '财务', '发票', '报销', '银行', '付款', '订阅', 'finance', 'billing', 'invoice', 'invoices', 'receipts', 'payment', 'payments', 'bank'],
      protectedCategory: false
    },
    {
      key: 'orders',
      nameZh: '订单物流',
      nameEn: 'Orders',
      descriptionZh: '商品购买、订单确认、物流、配送、退换货',
      descriptionEn: 'Purchases, order confirmations, shipping, delivery tracking, returns & exchanges',
      aliases: ['订单', '物流', '快递', '购物', '配送', '退换货', 'orders', 'order', 'shipping', 'delivery', 'shopping', 'packages'],
      protectedCategory: false
    },
    {
      key: 'security',
      nameZh: '账号安全',
      nameEn: 'Security',
      descriptionZh: '身份验证、异常登录、密码重置、安全告警',
      descriptionEn: 'Identity verification, unusual logins, password resets, security alerts',
      aliases: ['安全', '账号安全', '验证码', '登录', 'security', 'auth', 'alerts', 'account'],
      protectedCategory: true
    },
    {
      key: 'schedule',
      nameZh: '日程预约',
      nameEn: 'Schedule',
      descriptionZh: '会议、预约、活动、旅行及行程安排',
      descriptionEn: 'Meetings, appointments, events, travel bookings, and itineraries',
      aliases: ['日程', '会议', '预约', '行程', '旅行', '机票', '酒店', 'schedule', 'calendar', 'meetings', 'travel', 'trips', 'events'],
      protectedCategory: false
    },
    {
      key: 'support',
      nameZh: '服务支持',
      nameEn: 'Support',
      descriptionZh: '客服、工单、售后、问题反馈及服务故障',
      descriptionEn: 'Customer service, support tickets, after-sales, feedback, and service incidents',
      aliases: ['客服', '工单', '售后', '支持', '服务支持', '故障', 'support', 'tickets', 'helpdesk', 'service'],
      protectedCategory: false
    },
    {
      key: 'documents',
      nameZh: '文件协作',
      nameEn: 'Documents',
      descriptionZh: '文件共享、资料、审批及协作邀请',
      descriptionEn: 'Shared files, documents, approvals, and collaboration invitations',
      aliases: ['文件', '文档', '协作', '资料', '审批', '合同', 'documents', 'docs', 'files', 'collaboration', 'drive'],
      protectedCategory: false
    },
    {
      key: 'personal',
      nameZh: '个人通信',
      nameEn: 'Personal',
      descriptionZh: '具有实际交流性质的人际往来邮件',
      descriptionEn: 'Genuine person-to-person human correspondence and conversations',
      aliases: ['个人', '私信', '朋友', '家人', '个人通信', 'personal', 'people', 'family', 'friends'],
      protectedCategory: false
    },
    {
      key: 'notifications',
      nameZh: '系统通知',
      nameEn: 'Notifications',
      descriptionZh: '常规状态更新及不属于其他专属分类的系统通知',
      descriptionEn: 'Routine status updates and automated notifications not covered by specific categories',
      aliases: ['通知', '系统通知', '提醒', '动态', 'notifications', 'notification', 'updates', 'system'],
      protectedCategory: false
    },
    {
      key: 'newsletters',
      nameZh: '订阅资讯',
      nameEn: 'Newsletters',
      descriptionZh: '新闻、文章、定期简报及内容订阅',
      descriptionEn: 'News, articles, periodic digests, and editorial subscriptions',
      aliases: ['订阅', '资讯', '周刊', '简报', '新闻', '文章', 'newsletters', 'newsletter', 'digest', 'reading', 'news'],
      protectedCategory: false
    },
    {
      key: 'promotions',
      nameZh: '营销推广',
      nameEn: 'Promotions',
      descriptionZh: '商业广告、优惠券、促销及营销邮件',
      descriptionEn: 'Commercial ads, coupons, discounts, sales, and marketing emails',
      aliases: ['营销', '促销', '广告', '优惠', '推广', 'promotions', 'promo', 'deals', 'marketing', 'offers'],
      protectedCategory: false
    }
  ];

  function formatDefaultLabelName(def, namingStyle, language) {
    var style = namingStyle || (language === 'en' ? 'en' : 'zh');
    if (style === 'en') return def.nameEn;
    if (style === 'bilingual') return def.nameZh + ' / ' + def.nameEn;
    return def.nameZh;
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

  function ensureInternalLabel(labelName) {
    var live = GmailService.listLabels();
    var targetLower = String(labelName || '').trim().toLowerCase();
    for (var i = 0; i < live.length; i++) {
      if (String(live[i].name || '').trim().toLowerCase() === targetLower) {
        return live[i];
      }
    }
    return GmailService.createLabel(labelName);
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
  function buildInitializationPlan(mode, namingStyle, languageOverride) {
    var cfg = ConfigManager.getConfig();
    var lang = languageOverride || cfg.language || 'zh-CN';
    var targetMode = ConfigManager.ALLOWED_MODES.indexOf(mode) !== -1 ? mode : cfg.labelMode;
    var defaultStyleForLang = lang === 'en' ? 'en' : 'zh';
    var style = ConfigManager.ALLOWED_NAMING_STYLES.indexOf(namingStyle) !== -1
      ? namingStyle
      : (cfg.labelNamingStyle || defaultStyleForLang);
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
        mappedExisting: mappedExisting,
        suggestedCreate: suggestedCreate,
        extraExisting: extraExisting
      };
    }

    for (var d = 0; d < DEFAULT_SEMANTIC_TAXONOMY.length; d++) {
      var def = DEFAULT_SEMANTIC_TAXONOMY[d];
      var desiredName = formatDefaultLabelName(def, style, lang);
      var localizedDesc = getLocalizedDescription(def, lang);

      var matched = null;
      if (targetMode === 'hybrid') {
        matched = findBestMatchingExistingLabel(def, userLabels, usedIds);
      } else {
        var exact = ctx.byNameLower[desiredName.toLowerCase()] ||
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

    // 1. Existing mapped defaults
    for (var m = 0; m < plan.mappedExisting.length; m++) {
      finalLabels.push(plan.mappedExisting[m]);
    }

    // 2. Confirmed new default labels
    for (var c = 0; c < plan.suggestedCreate.length; c++) {
      var item = plan.suggestedCreate[c];
      if (!createSet[item.key]) continue;
      var created = ensureInternalLabel(item.name);
      createdCount++;
      finalLabels.push({
        key: item.key,
        gmailLabelId: created.id,
        name: created.name,
        nameZh: item.nameZh,
        nameEn: item.nameEn,
        description: item.description,
        enabled: true,
        automationLevel: 'label_only',
        isDefault: true,
        protectedCategory: item.protectedCategory
      });
    }

    // 3. Remaining existing user labels
    for (var x = 0; x < plan.extraExisting.length; x++) {
      var ex = plan.extraExisting[x];
      var shouldEnable = plan.mode === 'existing' ? true : Boolean(extraEnableSet[ex.gmailLabelId]);
      finalLabels.push(Object.assign({}, ex, { enabled: shouldEnable }));
    }

    // Ensure AI/Skip exclusion label exists
    ensureInternalLabel(cfg.skipLabelName || 'AI/Skip');

    var savedCfg = ConfigManager.saveConfig({
      labelMode: plan.mode,
      labelNamingStyle: plan.namingStyle,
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
   * Synchronizes configured labels against live Gmail labels strictly by gmailLabelId.
   * - Renaming a label in Gmail automatically updates its display name while preserving its ID & rules!
   * - Discovers newly created user labels in Gmail (added as disabled until user enables).
   * - Safely disables labels that were deleted from Gmail.
   */
  function syncLabelsWithGmail() {
    var cfg = ConfigManager.getConfig();
    var ctx = buildLabelContext(cfg);
    var configured = cfg.labels || [];
    var configuredById = {};
    var updated = [];
    var renamedCount = 0;
    var missingCount = 0;
    var addedCount = 0;

    for (var i = 0; i < configured.length; i++) {
      var entry = Object.assign({}, configured[i]);
      configuredById[entry.gmailLabelId] = true;
      var live = ctx.byId[entry.gmailLabelId];
      if (live) {
        if (entry.name !== live.name) {
          entry.name = live.name;
          renamedCount++;
        }
        if (live.color && live.color.backgroundColor) {
          entry.colorBg = String(live.color.backgroundColor);
          entry.colorText = live.color.textColor ? String(live.color.textColor) : '';
        }
        updated.push(entry);
      } else {
        // Label was deleted in Gmail -> disable safely so AI never receives a dead ID
        entry.enabled = false;
        missingCount++;
        updated.push(entry);
      }
    }

    // Add newly created Gmail user content labels (disabled by default until user opts in)
    for (var j = 0; j < ctx.userContentLabels.length; j++) {
      var u = ctx.userContentLabels[j];
      if (!configuredById[u.id]) {
        updated.push({
          key: 'user_' + u.id,
          gmailLabelId: u.id,
          name: u.name,
          nameZh: u.name,
          nameEn: u.name,
          description: u.name,
          enabled: false,
          automationLevel: 'label_only',
          isDefault: false,
          protectedCategory: false,
          colorBg: (u.color && u.color.backgroundColor) ? String(u.color.backgroundColor) : '',
          colorText: (u.color && u.color.textColor) ? String(u.color.textColor) : ''
        });
        addedCount++;
      }
    }

    var saved = ConfigManager.saveConfig({ labels: updated });
    return {
      labels: saved.labels,
      renamedCount: renamedCount,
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

  function addCustomLabel(name, description, automationLevel) {
    var cleanName = String(name || '').trim();
    if (!cleanName) {
      throw new Error('标签名称不能为空 / Label name is required.');
    }
    var created = ensureInternalLabel(cleanName);
    var cfg = ConfigManager.getConfig();
    var labels = (cfg.labels || []).slice();
    var exists = false;
    for (var i = 0; i < labels.length; i++) {
      if (labels[i].gmailLabelId === created.id) {
        labels[i].description = String(description || cleanName).trim();
        labels[i].enabled = true;
        labels[i].automationLevel = automationLevel || 'label_only';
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
        isDefault: false,
        protectedCategory: false
      });
    }
    return ConfigManager.saveConfig({ labels: labels });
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
  function localizeDefaultGmailLabelNames(language, namingStyle) {
    var cfg = ConfigManager.getConfig();
    var lang = language || cfg.language || 'zh-CN';
    var style = namingStyle || (lang === 'en' ? 'en' : 'zh');
    var labels = (cfg.labels || []).slice();
    var renamed = 0;

    for (var i = 0; i < labels.length; i++) {
      var lbl = labels[i];
      if (!lbl.isDefault || !lbl.gmailLabelId) continue;
      var def = getTaxonomyByKey(lbl.key);
      if (!def) continue;

      var builtInNames = [def.nameZh, def.nameEn, def.nameZh + ' / ' + def.nameEn];
      var targetName = formatDefaultLabelName(def, style, lang);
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
      labels: labels
    });
    return { renamedCount: renamed };
  }

  function addSkipLabelToMessage(messageId) {
    var cfg = ConfigManager.getConfig();
    var skipLabel = ensureInternalLabel(cfg.skipLabelName || 'AI/Skip');
    GmailService.modifyMessage(messageId, [skipLabel.id], []);
    return skipLabel;
  }

  return {
    SYSTEM_LABEL_IDS: SYSTEM_LABEL_IDS,
    DEFAULT_SEMANTIC_TAXONOMY: DEFAULT_SEMANTIC_TAXONOMY,
    formatDefaultLabelName: formatDefaultLabelName,
    getLocalizedDescription: getLocalizedDescription,
    localizeDefaultLabelDescriptions: localizeDefaultLabelDescriptions,
    localizeDefaultGmailLabelNames: localizeDefaultGmailLabelNames,
    addSkipLabelToMessage: addSkipLabelToMessage,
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
