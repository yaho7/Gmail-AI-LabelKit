/**
 * Lightweight, faithful Google Apps Script V8 runtime sandbox for Node.js tests.
 * Loads actual src/*.gs files into an isolated vm context with mockable Gmail,
 * PropertiesService, LockService, ScriptApp, UrlFetchApp, CardService, Utilities, Session.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC_DIR = path.resolve(__dirname, '../../src');

const LOAD_ORDER = [
  'StateManager.gs',
  'ConfigManager.gs',
  'UsageManager.gs',
  'Logger.gs',
  'Security.gs',
  'MailPreprocessor.gs',
  'AIService.gs',
  'Classifier.gs',
  'GmailService.gs',
  'LabelManager.gs',
  'RuleEngine.gs',
  'Scheduler.gs',
  'I18n.gs',
  'UITheme.gs',
  'HomeUI.gs',
  'LabelsUI.gs',
  'SettingsUI.gs',
  'Code.gs'
];

function createCardServiceMock() {
  function makeBuilder(type, init = {}) {
    const state = { _type: type, ...init };
    const proxy = new Proxy(state, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === 'build') {
          return () => JSON.parse(JSON.stringify(target));
        }
        return (...args) => {
          if (prop.startsWith('add')) {
            const key = prop.slice(3).toLowerCase() + 's';
            if (!Array.isArray(target[key])) target[key] = [];
            target[key].push(args.length === 1 ? args[0] : args);
          } else if (prop.startsWith('set')) {
            const key = prop.slice(3, 4).toLowerCase() + prop.slice(4);
            target[key] = args.length === 1 ? args[0] : args;
          } else {
            target[prop] = args.length === 1 ? args[0] : args;
          }
          return proxy;
        };
      }
    });
    return proxy;
  }

  return {
    SelectionInputType: {
      CHECK_BOX: 'CHECK_BOX',
      RADIO_BUTTON: 'RADIO_BUTTON',
      DROPDOWN: 'DROPDOWN'
    },
    TextButtonStyle: {
      TEXT: 'TEXT',
      FILLED: 'FILLED'
    },
    ImageStyle: {
      SQUARE: 'SQUARE',
      CIRCLE: 'CIRCLE'
    },
    LoadIndicator: {
      SPINNER: 'SPINNER',
      NONE: 'NONE'
    },
    Icon: {
      CLOCK: 'CLOCK',
      EMAIL: 'EMAIL',
      BOOKMARK: 'BOOKMARK',
      DESCRIPTION: 'DESCRIPTION',
      DOLLAR: 'DOLLAR',
      STAR: 'STAR',
      MEMBERSHIP: 'MEMBERSHIP',
      STORE: 'STORE',
      INVITE: 'INVITE',
      TICKET: 'TICKET',
      PERSON: 'PERSON',
      OFFER: 'OFFER'
    },
    newCardBuilder: () => makeBuilder('Card'),
    newCardHeader: () => makeBuilder('CardHeader'),
    newCardSection: () => makeBuilder('CardSection'),
    newDecoratedText: () => makeBuilder('DecoratedText'),
    newTextParagraph: () => makeBuilder('TextParagraph'),
    newTextInput: () => makeBuilder('TextInput'),
    newSelectionInput: () => makeBuilder('SelectionInput'),
    newSwitch: () => makeBuilder('Switch'),
    newButtonSet: () => makeBuilder('ButtonSet'),
    newTextButton: () => makeBuilder('TextButton'),
    newAction: () => makeBuilder('Action'),
    newActionResponseBuilder: () => makeBuilder('ActionResponse'),
    newUniversalActionResponseBuilder: () => makeBuilder('UniversalActionResponse'),
    newNotification: () => makeBuilder('Notification'),
    newNavigation: () => makeBuilder('Navigation'),
    newIconImage: () => makeBuilder('IconImage'),
    newDivider: () => makeBuilder('Divider'),
    newFixedFooter: () => makeBuilder('FixedFooter')
  };
}

function encodeBase64Url(str) {
  return Buffer.from(String(str || ''), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function createGasEnv(options = {}) {
  const userPropsStore = Object.assign({}, options.initialUserProps || {});
  const triggers = [];
  let triggerCounter = 1;
  let labelCounter = 100;
  let locked = false;

  const state = {
    profileHistoryId: options.profileHistoryId || '1000',
    historyRecords: options.historyRecords || [],
    historyListHandler: options.historyListHandler || null,
    historyExpired: Boolean(options.historyExpired),
    labels: options.labels ? JSON.parse(JSON.stringify(options.labels)) : [
      { id: 'INBOX', name: 'INBOX', type: 'system' },
      { id: 'UNREAD', name: 'UNREAD', type: 'system' },
      { id: 'IMPORTANT', name: 'IMPORTANT', type: 'system' },
      { id: 'CATEGORY_PERSONAL', name: 'CATEGORY_PERSONAL', type: 'system' },
      { id: 'TRASH', name: 'TRASH', type: 'system' },
      { id: 'SPAM', name: 'SPAM', type: 'system' }
    ],
    messages: options.messages ? JSON.parse(JSON.stringify(options.messages)) : {},
    threads: options.threads ? JSON.parse(JSON.stringify(options.threads)) : {},
    modifyCalls: [],
    labelCreateCalls: [],
    urlFetchCalls: [],
    urlFetchHandler: options.urlFetchHandler || null,
    userLocale: options.userLocale || 'zh-CN'
  };

  const PropertiesService = {
    getUserProperties: () => ({
      getProperty: (k) => (Object.prototype.hasOwnProperty.call(userPropsStore, k) ? userPropsStore[k] : null),
      setProperty: (k, v) => {
        const s = String(v);
        if (Buffer.byteLength(s, 'utf8') > 9000) {
          throw new Error('Property value exceeds 9KB limit: ' + k);
        }
        userPropsStore[k] = s;
        if (state.maxTotalStorageBytes) {
          let total = 0;
          for (const [pk, pv] of Object.entries(userPropsStore)) {
            total += Buffer.byteLength(pk, 'utf8') + Buffer.byteLength(String(pv), 'utf8');
          }
          if (total > state.maxTotalStorageBytes) {
            throw new Error('Total UserProperties storage exceeds limit: ' + total);
          }
        }
      },
      setProperties: (map, deleteAllOthers) => {
        if (deleteAllOthers) {
          for (const k of Object.keys(userPropsStore)) delete userPropsStore[k];
        }
        for (const [k, v] of Object.entries(map)) {
          if (state.propertyWriteErrorHandler) {
            state.propertyWriteErrorHandler(k, v);
          }
          const s = String(v);
          if (Buffer.byteLength(s, 'utf8') > 9000) {
            throw new Error('Property value exceeds 9KB limit: ' + k);
          }
          userPropsStore[k] = s;
        }
        if (state.maxTotalStorageBytes) {
          let total = 0;
          for (const [pk, pv] of Object.entries(userPropsStore)) {
            total += Buffer.byteLength(pk, 'utf8') + Buffer.byteLength(String(pv), 'utf8');
          }
          if (total > state.maxTotalStorageBytes) {
            throw new Error('Total UserProperties storage exceeds limit: ' + total);
          }
        }
      },
      deleteProperty: (k) => { delete userPropsStore[k]; },
      getProperties: () => Object.assign({}, userPropsStore)
    })
  };

  const LockService = {
    getUserLock: () => ({
      tryLock: () => {
        if (locked) return false;
        locked = true;
        return true;
      },
      releaseLock: () => { locked = false; }
    })
  };

  const ScriptApp = {
    getProjectTriggers: () => triggers.slice(),
    deleteTrigger: (trig) => {
      const idx = triggers.findIndex((t) => t.id === trig.id);
      if (idx !== -1) triggers.splice(idx, 1);
    },
    newTrigger: (fnName) => {
      const rec = {
        id: 'trig_' + (triggerCounter++),
        handler: fnName,
        intervalHours: null,
        intervalMinutes: null,
        getHandlerFunction: () => fnName
      };
      return {
        timeBased: () => ({
          everyHours: (n) => {
            if (![1, 2, 4, 6, 8, 12, 24].includes(n)) {
              throw new Error('Invalid everyHours interval: ' + n);
            }
            rec.intervalHours = n;
            return {
              create: () => {
                if (state.triggerCreateError) {
                  throw new Error(state.triggerCreateError);
                }
                triggers.push(rec);
                return rec;
              }
            };
          },
          everyMinutes: (n) => {
            throw new Error('Google Workspace Add-ons do not support everyMinutes(' + n + '); use everyHours().');
          }
        })
      };
    }
  };

  const Gmail = {
    Users: {
      getProfile: () => ({
        emailAddress: 'user@example.com',
        historyId: String(state.profileHistoryId)
      }),
      Labels: {
        // Faithful to real Gmail API v1: users.labels.list omits the `color` object!
        list: () => ({
          labels: state.labels.map((l) => ({ id: l.id, name: l.name, type: l.type }))
        }),
        get: (_userId, id) => {
          const found = state.labels.find((l) => l.id === id);
          if (!found) throw new Error('Label not found: ' + id);
          return JSON.parse(JSON.stringify(found));
        },
        create: (body) => {
          const lbl = { id: 'Label_' + (labelCounter++), name: body.name, type: 'user' };
          if (body.color) lbl.color = Object.assign({}, body.color);
          state.labelCreateCalls.push(body.name);
          state.labels.push(lbl);
          return Object.assign({}, lbl);
        },
        patch: (body, _userId, id) => {
          const found = state.labels.find((l) => l.id === id);
          if (!found) throw new Error('Label not found: ' + id);
          if (body.name) found.name = body.name;
          if ('color' in body) {
            if (body.color === null) delete found.color;
            else found.color = Object.assign({}, body.color);
          }
          return Object.assign({}, found);
        }
      },
      History: {
        list: (_userId, opts) => {
          if (state.historyListHandler) {
            return state.historyListHandler(opts);
          }
          if (state.historyExpired) {
            throw new Error('GoogleJsonResponseException: API call to gmail.users.history.list failed with error 404: notFound');
          }
          return {
            historyId: String(state.profileHistoryId),
            history: state.historyRecords.slice()
          };
        }
      },
      Messages: {
        list: (_userId, opts) => {
          let ids = Object.keys(state.messages);
          if (opts && Array.isArray(opts.labelIds) && opts.labelIds.length > 0) {
            ids = ids.filter((id) => {
              const lbls = (state.messages[id] && state.messages[id].labelIds) || [];
              return opts.labelIds.every((req) => lbls.includes(req));
            });
          }
          const max = (opts && opts.maxResults) || 20;
          const start = (opts && opts.pageToken) ? parseInt(opts.pageToken, 10) : 0;
          const slice = ids.slice(start, start + max);
          const next = (start + max) < ids.length ? String(start + max) : undefined;
          return {
            messages: slice.map((id) => ({ id, threadId: state.messages[id].threadId || 't_' + id })),
            nextPageToken: next,
            resultSizeEstimate: ids.length
          };
        },
        get: (_userId, id, params) => {
          if (state.messagesGetHandler) {
            return state.messagesGetHandler(id, params);
          }
          const msg = state.messages[id];
          if (!msg) throw new Error('Message not found: ' + id);
          return JSON.parse(JSON.stringify(msg));
        },
        modify: (body, _userId, id) => {
          if (state.messagesModifyHandler) {
            return state.messagesModifyHandler(body, id);
          }
          const msg = state.messages[id];
          if (!msg) throw new Error('Message not found: ' + id);
          state.modifyCalls.push({ messageId: id, addLabelIds: body.addLabelIds || [], removeLabelIds: body.removeLabelIds || [] });
          const set = new Set(msg.labelIds || []);
          for (const a of (body.addLabelIds || [])) set.add(a);
          for (const r of (body.removeLabelIds || [])) set.delete(r);
          msg.labelIds = Array.from(set);
          return JSON.parse(JSON.stringify(msg));
        }
      },
      Threads: {
        get: (_userId, threadId) => {
          if (state.threadsGetHandler) {
            return state.threadsGetHandler(threadId);
          }
          if (state.threads[threadId]) {
            return JSON.parse(JSON.stringify(state.threads[threadId]));
          }
          const threadMsgs = Object.values(state.messages)
            .filter((m) => m && m.threadId === threadId)
            .map((m) => JSON.parse(JSON.stringify(m)));
          return { id: threadId, messages: threadMsgs };
        },
        modify: (body, _userId, threadId) => {
          state.threadModifyCalls = state.threadModifyCalls || [];
          state.threadModifyCalls.push({ threadId, addLabelIds: body.addLabelIds || [], removeLabelIds: body.removeLabelIds || [] });
          if (state.threadModifyHandler) {
            return state.threadModifyHandler(body, threadId);
          }
          for (const msg of Object.values(state.messages)) {
            if (msg.threadId === threadId) {
              const set = new Set(msg.labelIds || []);
              for (const a of (body.addLabelIds || [])) set.add(a);
              for (const r of (body.removeLabelIds || [])) set.delete(r);
              msg.labelIds = Array.from(set);
            }
          }
          return { id: threadId };
        }
      }
    }
  };

  const UrlFetchApp = {
    fetch: (url, opts) => {
      state.urlFetchCalls.push({ url, opts });
      if (state.urlFetchHandler) {
        const res = state.urlFetchHandler(url, opts, state.urlFetchCalls.length);
        if (res instanceof Error) throw res;
        return {
          getResponseCode: () => res.statusCode || 200,
          getContentText: () => (typeof res.body === 'string' ? res.body : JSON.stringify(res.body))
        };
      }
      return {
        getResponseCode: () => 200,
        getContentText: () => JSON.stringify({
          choices: [{ message: { content: '{"label_ids":[],"priority":"normal","requires_action":false,"requires_reply":false,"requires_attention":false,"uncertain":true,"reason":"default mock"}' } }],
          usage: { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 }
        })
      };
    }
  };

  const Utilities = {
    base64DecodeWebSafe: (data) => {
      const norm = String(data).replace(/-/g, '+').replace(/_/g, '/');
      return Buffer.from(norm, 'base64');
    },
    newBlob: (bytes) => ({
      getDataAsString: () => Buffer.from(bytes).toString('utf8')
    }),
    formatDate: (date) => new Date(date).toISOString().slice(0, 10)
  };

  const Session = {
    getScriptTimeZone: () => 'UTC',
    getActiveUserLocale: () => state.userLocale
  };

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    Buffer,
    PropertiesService,
    LockService,
    ScriptApp,
    Gmail,
    UrlFetchApp,
    Utilities,
    Session,
    CardService: createCardServiceMock()
  };

  vm.createContext(sandbox);
  for (const filename of LOAD_ORDER) {
    const filePath = path.join(SRC_DIR, filename);
    const code = fs.readFileSync(filePath, 'utf8');
    vm.runInContext(code, sandbox, { filename });
  }

  return {
    ctx: sandbox,
    state,
    triggers,
    userPropsStore,
    setLocked: (v) => { locked = Boolean(v); },
    makeMessage: ({ id, threadId, from, to, subject, bodyText, bodyHtml, labelIds, internalDateMs, attachments }) => {
      const parts = [];
      if (bodyText !== undefined) {
        parts.push({ mimeType: 'text/plain', body: { data: encodeBase64Url(bodyText) } });
      }
      if (bodyHtml !== undefined) {
        parts.push({ mimeType: 'text/html', body: { data: encodeBase64Url(bodyHtml) } });
      }
      for (const att of (attachments || [])) {
        parts.push({ filename: att, mimeType: 'application/pdf', body: { attachmentId: 'att_1' } });
      }
      const msg = {
        id,
        threadId: threadId || 'thread_' + id,
        internalDate: String(internalDateMs || (Date.now() - 120 * 1000)),
        labelIds: labelIds || ['INBOX', 'UNREAD'],
        snippet: (bodyText || '').slice(0, 80),
        payload: {
          headers: [
            { name: 'From', value: from || 'sender@example.com' },
            { name: 'To', value: to || 'user@example.com' },
            { name: 'Subject', value: subject || 'Test Subject' }
          ],
          mimeType: 'multipart/mixed',
          parts
        }
      };
      state.messages[id] = msg;
      return msg;
    }
  };
}

module.exports = { createGasEnv, encodeBase64Url };
