/**
 * AI LabelKit - GmailService.gs
 * Safe wrapper around Google Apps Script Advanced Gmail Service (Gmail API v1).
 * Operates strictly on individual Gmail Message IDs and Gmail Label IDs.
 * Enforces structural safety invariants:
 * - Never deletes/trashes messages
 * - Never sends or forwards emails
 * - Never adds INBOX back (cannot un-archive)
 * - Never removes user labels (removeLabelIds restricted strictly to UNREAD / INBOX)
 */

var GmailService = (function () {
  var GMAIL_CATEGORY_LABEL_IDS = [
    'CATEGORY_PERSONAL',
    'CATEGORY_SOCIAL',
    'CATEGORY_PROMOTIONS',
    'CATEGORY_UPDATES',
    'CATEGORY_FORUMS'
  ];
  var ALLOWED_REMOVE_LABEL_IDS = ['UNREAD', 'INBOX'].concat(GMAIL_CATEGORY_LABEL_IDS);
  var FORBIDDEN_ADD_LABEL_IDS = ['INBOX', 'TRASH', 'SPAM', 'SENT', 'DRAFT'];

  function getProfile() {
    return Gmail.Users.getProfile('me');
  }

  function listLabels() {
    var resp = Gmail.Users.Labels.list('me');
    return (resp && Array.isArray(resp.labels)) ? resp.labels : [];
  }

  function getLabel(labelId) {
    return Gmail.Users.Labels.get('me', String(labelId));
  }

  function createLabel(name, colorObj) {
    var cleanName = String(name || '').trim();
    if (!cleanName) {
      throw new Error('Label name cannot be empty.');
    }
    var resource = {
      name: cleanName,
      labelListVisibility: 'labelShow',
      messageListVisibility: 'show'
    };
    if (colorObj && colorObj.backgroundColor && colorObj.textColor) {
      resource.color = {
        backgroundColor: String(colorObj.backgroundColor),
        textColor: String(colorObj.textColor)
      };
    }
    return Gmail.Users.Labels.create(resource, 'me');
  }

  function updateLabelName(labelId, newName) {
    var cleanName = String(newName || '').trim();
    if (!labelId || !cleanName) {
      throw new Error('Label ID and new name are required.');
    }
    return Gmail.Users.Labels.patch({ name: cleanName }, 'me', String(labelId));
  }

  function updateLabelColor(labelId, colorObj) {
    if (!labelId) {
      throw new Error('Label ID is required.');
    }
    var patchBody = (colorObj && colorObj.backgroundColor && colorObj.textColor)
      ? {
        color: {
          backgroundColor: String(colorObj.backgroundColor),
          textColor: String(colorObj.textColor)
        }
      }
      : { color: null };
    return Gmail.Users.Labels.patch(patchBody, 'me', String(labelId));
  }

  /**
   * Lists incremental mailbox history (messageAdded events) since startHistoryId.
   * Supports resumable pagination via options.startPageToken & options.maxPages.
   * Returns { expired, complete, historyId, nextPageToken, messageIds }.
   * Callers MUST NOT commit historyId while complete === false!
   */
  function listHistory(startHistoryId, options) {
    var optsIn = options || {};
    var maxPages = Math.max(1, parseInt(optsIn.maxPages, 10) || 5);
    var pageToken = optsIn.startPageToken || null;
    var addedMessageIds = [];
    var seen = {};
    var latestHistoryId = String(optsIn.pendingCommitHistoryId || startHistoryId || '');
    var pages = 0;

    try {
      do {
        var reqOpts = {
          startHistoryId: String(startHistoryId),
          historyTypes: ['messageAdded'],
          maxResults: 100
        };
        if (pageToken) {
          reqOpts.pageToken = pageToken;
        }
        var resp = Gmail.Users.History.list('me', reqOpts);
        if (resp && resp.historyId) {
          latestHistoryId = String(resp.historyId);
        }
        if (resp && Array.isArray(resp.history)) {
          for (var i = 0; i < resp.history.length; i++) {
            var h = resp.history[i];
            if (h && Array.isArray(h.messagesAdded)) {
              for (var j = 0; j < h.messagesAdded.length; j++) {
                var item = h.messagesAdded[j];
                var msg = item && item.message;
                if (msg && msg.id && !seen[msg.id]) {
                  seen[msg.id] = true;
                  addedMessageIds.push(msg.id);
                }
              }
            }
          }
        }
        pageToken = (resp && resp.nextPageToken) ? String(resp.nextPageToken) : null;
        pages++;
      } while (pageToken && pages < maxPages);

      return {
        expired: false,
        complete: !pageToken,
        historyId: latestHistoryId,
        nextPageToken: pageToken || '',
        messageIds: addedMessageIds
      };
    } catch (e) {
      var msgText = String(e && e.message ? e.message : e);
      if (msgText.indexOf('404') !== -1 || /notFound|historyId/i.test(msgText)) {
        return {
          expired: true,
          complete: true,
          historyId: '',
          nextPageToken: '',
          messageIds: []
        };
      }
      throw e;
    }
  }

  function listMessages(query, maxResults, pageToken, labelIds) {
    var opts = {
      maxResults: Math.min(Math.max(parseInt(maxResults, 10) || 20, 1), 100)
    };
    var cleanQuery = String(query || '').trim();
    if (cleanQuery) {
      opts.q = cleanQuery;
    }
    if (pageToken) {
      opts.pageToken = pageToken;
    }
    if (Array.isArray(labelIds) && labelIds.length > 0) {
      opts.labelIds = labelIds;
    }
    var resp = Gmail.Users.Messages.list('me', opts);
    return {
      messages: (resp && Array.isArray(resp.messages)) ? resp.messages : [],
      nextPageToken: (resp && resp.nextPageToken) ? resp.nextPageToken : '',
      resultSizeEstimate: (resp && typeof resp.resultSizeEstimate === 'number') ? resp.resultSizeEstimate : 0
    };
  }

  function getMessage(messageId, format) {
    return Gmail.Users.Messages.get('me', String(messageId), { format: format || 'full' });
  }

  function getThreadMinimalContext(threadId, currentMessageId) {
    if (!threadId) return '';
    try {
      var thread = Gmail.Users.Threads.get('me', String(threadId), { format: 'metadata', metadataHeaders: ['From', 'Subject'] });
      if (!thread || !Array.isArray(thread.messages) || thread.messages.length < 2) {
        return '';
      }
      var idx = -1;
      for (var i = 0; i < thread.messages.length; i++) {
        if (thread.messages[i].id === currentMessageId) {
          idx = i;
          break;
        }
      }
      var prev = idx > 0 ? thread.messages[idx - 1] : thread.messages[thread.messages.length - 2];
      if (!prev || prev.id === currentMessageId) return '';
      var headers = (prev.payload && prev.payload.headers) || [];
      var prevFrom = MailPreprocessor.getHeader(headers, 'From');
      var prevSubj = MailPreprocessor.getHeader(headers, 'Subject');
      var snippet = String(prev.snippet || '').slice(0, 300);
      return ('PrevFrom: ' + prevFrom + ' | PrevSubject: ' + prevSubj + ' | Snippet: ' + snippet).slice(0, 450);
    } catch (e) {
      return '';
    }
  }

  function modifyMessage(messageId, addLabelIds, removeLabelIds) {
    var safeAdd = [];
    var safeRemove = [];

    if (Array.isArray(addLabelIds)) {
      for (var i = 0; i < addLabelIds.length; i++) {
        var id = String(addLabelIds[i] || '').trim();
        if (id && FORBIDDEN_ADD_LABEL_IDS.indexOf(id) === -1 && safeAdd.indexOf(id) === -1) {
          safeAdd.push(id);
        }
      }
    }

    if (Array.isArray(removeLabelIds)) {
      for (var j = 0; j < removeLabelIds.length; j++) {
        var rid = String(removeLabelIds[j] || '').trim();
        if (rid && ALLOWED_REMOVE_LABEL_IDS.indexOf(rid) !== -1 && safeRemove.indexOf(rid) === -1) {
          safeRemove.push(rid);
        }
      }
    }

    if (safeAdd.length === 0 && safeRemove.length === 0) {
      return { modified: false, addLabelIds: [], removeLabelIds: [] };
    }

    var body = {};
    if (safeAdd.length > 0) body.addLabelIds = safeAdd;
    if (safeRemove.length > 0) body.removeLabelIds = safeRemove;

    var updated = Gmail.Users.Messages.modify(body, 'me', String(messageId));
    return {
      modified: true,
      addLabelIds: safeAdd,
      removeLabelIds: safeRemove,
      resultingLabelIds: (updated && Array.isArray(updated.labelIds)) ? updated.labelIds : null,
      message: updated
    };
  }

  /**
   * Moves an entire Gmail thread between native category tabs (strictly restricted to CATEGORY_* labels).
   * Always removes ALL other CATEGORY_* labels atomically so every message in the thread moves cleanly.
   */
  function modifyThreadCategory(threadId, addCategoryId, removeCategoryIds) {
    if (!threadId) return { modified: false };
    var addId = String(addCategoryId || '').trim();
    var safeAdd = (addId && GMAIL_CATEGORY_LABEL_IDS.indexOf(addId) !== -1 && addId !== 'CATEGORY_PERSONAL')
      ? [addId]
      : [];
    if (safeAdd.length === 0) return { modified: false };

    // Remove every OTHER CATEGORY_* label across the whole thread so no stale message keeps the thread in Primary
    var safeRemove = [];
    for (var i = 0; i < GMAIL_CATEGORY_LABEL_IDS.length; i++) {
      var cid = GMAIL_CATEGORY_LABEL_IDS[i];
      if (cid !== addId) safeRemove.push(cid);
    }

    var body = { addLabelIds: safeAdd, removeLabelIds: safeRemove };
    var updated = Gmail.Users.Threads.modify(body, 'me', String(threadId));
    return {
      modified: true,
      addLabelIds: safeAdd,
      removeLabelIds: safeRemove,
      thread: updated
    };
  }

  /**
   * Two-step category reassignment (Nuke & Pave) used ONLY as an explicit repair mechanism
   * when an email already carries a CATEGORY_* label yet remains visually stuck in Primary.
   * Captures previous categories and attempts best-effort rollback if Step 2 fails.
   */
  function reassignCategoryTwoStep(messageId, threadId, targetCategoryId, previousCategories) {
    var targetId = String(targetCategoryId || '').trim();
    if (!targetId || GMAIL_CATEGORY_LABEL_IDS.indexOf(targetId) === -1 || targetId === 'CATEGORY_PERSONAL') {
      return { modified: false, resultingLabelIds: null };
    }
    var prevCats = Array.isArray(previousCategories)
      ? previousCategories.filter(function (c) { return GMAIL_CATEGORY_LABEL_IDS.indexOf(c) !== -1; })
      : [];
    var removeAllBody = { removeLabelIds: GMAIL_CATEGORY_LABEL_IDS.slice() };
    var otherCats = GMAIL_CATEGORY_LABEL_IDS.filter(function (c) { return c !== targetId; });
    var addTargetBody = { addLabelIds: [targetId], removeLabelIds: otherCats };

    if (threadId) {
      // Snapshot each message's exact original CATEGORY_* labels BEFORE Step 1 so rollback restores per-message state accurately
      var perMsgSnapshot = [];
      try {
        var snapThread = Gmail.Users.Threads.get('me', String(threadId), { format: 'minimal' });
        if (snapThread && Array.isArray(snapThread.messages)) {
          for (var s = 0; s < snapThread.messages.length; s++) {
            var sm = snapThread.messages[s];
            if (!sm || !sm.id) continue;
            var smIds = Array.isArray(sm.labelIds) ? sm.labelIds : [];
            var smCats = smIds.filter(function (c) { return GMAIL_CATEGORY_LABEL_IDS.indexOf(c) !== -1; });
            perMsgSnapshot.push({ id: String(sm.id), categories: smCats });
          }
        }
      } catch (snapErr) {
        // Fallback to caller-supplied previousCategories if snapshot read fails
      }

      Gmail.Users.Threads.modify(removeAllBody, 'me', String(threadId));
      try {
        Gmail.Users.Threads.modify(addTargetBody, 'me', String(threadId));
      } catch (step2Err) {
        var rolledBack = false;
        if (perMsgSnapshot.length > 0) {
          var allRestored = true;
          for (var r = 0; r < perMsgSnapshot.length; r++) {
            var entry = perMsgSnapshot[r];
            if (entry.categories.length === 0) continue;
            try {
              Gmail.Users.Messages.modify({ addLabelIds: entry.categories }, 'me', entry.id);
            } catch (rbPerMsgErr) {
              allRestored = false;
            }
          }
          rolledBack = allRestored;
        } else {
          var restoreIds = prevCats.length > 0 ? prevCats : [targetId];
          try {
            Gmail.Users.Threads.modify({ addLabelIds: restoreIds }, 'me', String(threadId));
            rolledBack = true;
          } catch (rbErr) {
            // ignore secondary rollback failure
          }
        }
        var wrappedErr = new Error('Two-step category add failed (rolledBack=' + rolledBack + '): ' + (step2Err && step2Err.message ? step2Err.message : step2Err));
        wrappedErr.step2Failed = true;
        wrappedErr.rolledBack = rolledBack;
        throw wrappedErr;
      }
    } else if (messageId) {
      Gmail.Users.Messages.modify(removeAllBody, 'me', String(messageId));
      try {
        Gmail.Users.Messages.modify(addTargetBody, 'me', String(messageId));
      } catch (step2MsgErr) {
        var msgRolledBack = false;
        var msgRestoreIds = prevCats.length > 0 ? prevCats : [targetId];
        try {
          Gmail.Users.Messages.modify({ addLabelIds: msgRestoreIds }, 'me', String(messageId));
          msgRolledBack = true;
        } catch (rbMsgErr) {
          // ignore secondary rollback failure
        }
        var wrappedMsgErr = new Error('Two-step category add failed (rolledBack=' + msgRolledBack + '): ' + (step2MsgErr && step2MsgErr.message ? step2MsgErr.message : step2MsgErr));
        wrappedMsgErr.step2Failed = true;
        wrappedMsgErr.rolledBack = msgRolledBack;
        throw wrappedMsgErr;
      }
    } else {
      return { modified: false, resultingLabelIds: null };
    }

    var resultingLabelIds = null;
    if (messageId) {
      try {
        var checkMsg = Gmail.Users.Messages.get('me', String(messageId), { format: 'minimal' });
        if (checkMsg && Array.isArray(checkMsg.labelIds)) {
          resultingLabelIds = checkMsg.labelIds;
        }
      } catch (e) {
        // ignore verification read failure
      }
    }
    return {
      modified: true,
      addLabelIds: [targetId],
      removeLabelIds: GMAIL_CATEGORY_LABEL_IDS.slice(),
      resultingLabelIds: resultingLabelIds
    };
  }

  /**
   * Fetches lightweight metadata (labelIds + From header) for all messages in a thread,
   * used to enforce thread-level sibling safety guards before modifying thread categories.
   */
  function getThreadMessagesMetadata(threadId) {
    if (!threadId) return { ok: true, messages: [] };
    try {
      var thread = Gmail.Users.Threads.get('me', String(threadId), {
        format: 'metadata',
        metadataHeaders: ['From']
      });
      var msgs = (thread && Array.isArray(thread.messages)) ? thread.messages : [];
      return { ok: true, messages: msgs };
    } catch (e) {
      return {
        ok: false,
        messages: [],
        error: String(e && e.message ? e.message : e)
      };
    }
  }

  /**
   * Re-reads the FINAL post-mutation state of the entire Gmail thread (falling back to single message)
   * and verifies that at least one INBOX message exists and EVERY INBOX message carries targetCategoryId
   * without CATEGORY_PERSONAL. Cleanly distinguishes verification mismatch from API read failure.
   */
  function verifyThreadCategory(threadId, messageId, targetCategoryId) {
    var targetId = String(targetCategoryId || '').trim();
    if (!targetId) {
      return { verified: false, status: 'invalid_target', actualCategories: [], inboxCount: 0, error: '' };
    }
    var messages = [];
    try {
      if (threadId) {
        var thread = Gmail.Users.Threads.get('me', String(threadId), { format: 'minimal' });
        if (thread && Array.isArray(thread.messages) && thread.messages.length > 0) {
          messages = thread.messages;
        }
      }
      if (messages.length === 0 && messageId) {
        var single = Gmail.Users.Messages.get('me', String(messageId), { format: 'minimal' });
        if (single) messages = [single];
      }
    } catch (readErr) {
      return {
        verified: false,
        status: 'read_error',
        actualCategories: [],
        inboxCount: 0,
        error: String(readErr && readErr.message ? readErr.message : readErr)
      };
    }

    var inboxMessages = messages.filter(function (m) {
      var ids = (m && Array.isArray(m.labelIds)) ? m.labelIds : [];
      return ids.indexOf('INBOX') !== -1;
    });

    if (inboxMessages.length === 0) {
      return { verified: false, status: 'no_inbox_messages', actualCategories: [], inboxCount: 0, error: '' };
    }

    var actualCatSet = {};
    var allVerified = true;
    for (var i = 0; i < inboxMessages.length; i++) {
      var ids = inboxMessages[i].labelIds || [];
      var msgCats = [];
      for (var j = 0; j < ids.length; j++) {
        if (GMAIL_CATEGORY_LABEL_IDS.indexOf(ids[j]) !== -1) {
          actualCatSet[ids[j]] = true;
          msgCats.push(ids[j]);
        }
      }
      // Strict exclusivity: EVERY INBOX message in the thread must carry ONLY targetId (no CATEGORY_PERSONAL, no dual categories!)
      if (msgCats.length !== 1 || msgCats[0] !== targetId) {
        allVerified = false;
      }
    }

    return {
      verified: allVerified,
      status: allVerified ? 'verified' : 'mismatch',
      actualCategories: Object.keys(actualCatSet),
      inboxCount: inboxMessages.length,
      threadMessageCount: messages.length,
      error: ''
    };
  }

  return {
    getProfile: getProfile,
    listLabels: listLabels,
    getLabel: getLabel,
    createLabel: createLabel,
    updateLabelName: updateLabelName,
    updateLabelColor: updateLabelColor,
    listHistory: listHistory,
    listMessages: listMessages,
    getMessage: getMessage,
    getThreadMinimalContext: getThreadMinimalContext,
    getThreadMessagesMetadata: getThreadMessagesMetadata,
    modifyMessage: modifyMessage,
    modifyThreadCategory: modifyThreadCategory,
    reassignCategoryTwoStep: reassignCategoryTwoStep,
    verifyThreadCategory: verifyThreadCategory
  };
})();
