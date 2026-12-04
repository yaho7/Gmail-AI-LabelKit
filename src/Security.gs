/**
 * AI LabelKit - Security.gs
 * Per-user isolated API key storage with strict host/domain binding,
 * strict HTTPS & anti-SSRF validation, local sensitive-email detection & redaction,
 * and prompt-injection data delimiters.
 */

var Security = (function () {
  var SECRET_KEYS = {
    PRIMARY_API_KEY: 'ALK_SECRET_PRIMARY_API_KEY',
    PRIMARY_API_HOST: 'ALK_SECRET_PRIMARY_API_HOST',
    BACKUP_API_KEY: 'ALK_SECRET_BACKUP_API_KEY',
    BACKUP_API_HOST: 'ALK_SECRET_BACKUP_API_HOST'
  };

  function getProps() {
    return PropertiesService.getUserProperties();
  }

  /**
   * Enforces strict HTTPS, rejects embedded credentials, whitespace/control chars,
   * and loopback/private/CGNAT/link-local/metadata IPv4 & IPv6 hosts.
   */
  function assertHttpsUrl(rawUrl) {
    var url = String(rawUrl || '').trim();
    if (!url) {
      throw new Error('API Base URL is required.');
    }
    if (/[\s\u0000-\u001F\u007F]/.test(url)) {
      throw new Error('Invalid characters in API Base URL.');
    }
    if (!/^https:\/\//i.test(url)) {
      throw new Error('Only HTTPS API URLs are permitted.');
    }

    var afterScheme = url.slice(8);
    var authorityEnd = afterScheme.search(/[\/?#]/);
    var authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);

    if (!authority || authority.indexOf('@') !== -1) {
      throw new Error('Invalid API URL authority (credentials in URL are forbidden).');
    }

    // Parse host (IPv6 bracketed or hostname[:port])
    var host = '';
    var port = '';
    if (authority.charAt(0) === '[') {
      var closeBracket = authority.indexOf(']');
      if (closeBracket === -1) {
        throw new Error('Invalid IPv6 host in API URL.');
      }
      host = authority.slice(0, closeBracket + 1).toLowerCase();
      var rest = authority.slice(closeBracket + 1);
      if (rest) {
        if (!/^:\d{1,5}$/.test(rest)) throw new Error('Invalid port in API URL.');
        port = rest.slice(1);
      }
    } else {
      var parts = authority.split(':');
      if (parts.length > 2) {
        throw new Error('Invalid host/port in API URL.');
      }
      host = parts[0].toLowerCase();
      if (parts.length === 2) {
        if (!/^\d{1,5}$/.test(parts[1])) throw new Error('Invalid port in API URL.');
        port = parts[1];
      }
    }

    if (!host || host.indexOf('..') !== -1) {
      throw new Error('Invalid host in API URL.');
    }

    if (port) {
      var portNum = parseInt(port, 10);
      if (portNum < 1 || portNum > 65535) {
        throw new Error('Invalid port range in API URL.');
      }
    }

    var blockedHosts = [
      'localhost',
      'localhost.localdomain',
      '127.0.0.1',
      '0.0.0.0',
      '[::1]',
      '[::]',
      '169.254.169.254',
      'metadata.google.internal',
      'metadata'
    ];
    if (
      blockedHosts.indexOf(host) !== -1 ||
      /\.local$/i.test(host) ||
      /\.internal$/i.test(host) ||
      /^0\./.test(host) ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host) ||
      /^\[(?:fe80:|fc|fd|::ffff:|::1\b|0:)/i.test(host)
    ) {
      throw new Error('Private, loopback, or metadata hosts are blocked.');
    }

    return url;
  }

  /**
   * Extracts normalized host[:port] (default 443 omitted) from a validated HTTPS URL.
   */
  function extractHost(rawUrl) {
    var valid = assertHttpsUrl(rawUrl);
    var afterScheme = valid.slice(8);
    var authorityEnd = afterScheme.search(/[\/?#]/);
    var authority = (authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd)).toLowerCase();
    return authority.replace(/:443$/, '');
  }

  function safeExtractHost(rawUrl) {
    try {
      return extractHost(rawUrl);
    } catch (e) {
      return '';
    }
  }

  function setPrimaryApiKey(apiKey, baseUrl) {
    var props = getProps();
    var trimmed = String(apiKey || '').trim();
    if (!trimmed) {
      props.deleteProperty(SECRET_KEYS.PRIMARY_API_KEY);
      props.deleteProperty(SECRET_KEYS.PRIMARY_API_HOST);
      return false;
    }
    var urlToBind = baseUrl;
    if (!urlToBind && typeof ConfigManager !== 'undefined' && ConfigManager.getConfig) {
      urlToBind = ConfigManager.getConfig().api.baseUrl;
    }
    var boundHost = safeExtractHost(urlToBind);
    var toSet = {};
    toSet[SECRET_KEYS.PRIMARY_API_KEY] = trimmed;
    toSet[SECRET_KEYS.PRIMARY_API_HOST] = boundHost;
    props.setProperties(toSet, false);
    return true;
  }

  function getPrimaryApiKey() {
    return getProps().getProperty(SECRET_KEYS.PRIMARY_API_KEY) || '';
  }

  function getPrimaryBoundHost() {
    return getProps().getProperty(SECRET_KEYS.PRIMARY_API_HOST) || '';
  }

  function hasPrimaryApiKey() {
    return getPrimaryApiKey().length > 0;
  }

  function setBackupApiKey(apiKey, baseUrl) {
    var props = getProps();
    var trimmed = String(apiKey || '').trim();
    if (!trimmed) {
      props.deleteProperty(SECRET_KEYS.BACKUP_API_KEY);
      props.deleteProperty(SECRET_KEYS.BACKUP_API_HOST);
      return false;
    }
    var urlToBind = baseUrl;
    if (!urlToBind && typeof ConfigManager !== 'undefined' && ConfigManager.getConfig) {
      urlToBind = ConfigManager.getConfig().backupApi.baseUrl;
    }
    var boundHost = safeExtractHost(urlToBind);
    var toSet = {};
    toSet[SECRET_KEYS.BACKUP_API_KEY] = trimmed;
    toSet[SECRET_KEYS.BACKUP_API_HOST] = boundHost;
    props.setProperties(toSet, false);
    return true;
  }

  function getBackupApiKey() {
    return getProps().getProperty(SECRET_KEYS.BACKUP_API_KEY) || '';
  }

  function getBackupBoundHost() {
    return getProps().getProperty(SECRET_KEYS.BACKUP_API_HOST) || '';
  }

  function hasBackupApiKey() {
    return getBackupApiKey().length > 0;
  }

  function clearAllApiKeys() {
    var props = getProps();
    props.deleteProperty(SECRET_KEYS.PRIMARY_API_KEY);
    props.deleteProperty(SECRET_KEYS.PRIMARY_API_HOST);
    props.deleteProperty(SECRET_KEYS.BACKUP_API_KEY);
    props.deleteProperty(SECRET_KEYS.BACKUP_API_HOST);
  }

  /**
   * Verifies that the stored API key is bound to the exact host of targetBaseUrl.
   * Prevents accidentally leaking an API key to a different provider when Base URL changes.
   */
  function checkKeyHostBinding(targetBaseUrl, isBackup) {
    var targetHost = safeExtractHost(targetBaseUrl);
    if (!targetHost) {
      return { ok: false, targetHost: '', boundHost: '' };
    }
    var hasKey = isBackup ? hasBackupApiKey() : hasPrimaryApiKey();
    if (!hasKey) {
      return { ok: false, targetHost: targetHost, boundHost: '', missingKey: true };
    }
    var boundHost = isBackup ? getBackupBoundHost() : getPrimaryBoundHost();
    if (!boundHost || boundHost !== targetHost) {
      return { ok: false, targetHost: targetHost, boundHost: boundHost, hostMismatch: true };
    }
    return { ok: true, targetHost: targetHost, boundHost: boundHost };
  }

  function maskApiKey(key) {
    var s = String(key || '').trim();
    if (!s) return '';
    if (s.length <= 8) {
      return '****' + s.slice(-2);
    }
    var dashIdx = s.indexOf('-');
    var prefixLen = (dashIdx > 0 && dashIdx <= 6) ? (dashIdx + 3) : 4;
    return s.slice(0, prefixLen) + '****' + s.slice(-4);
  }

  function getSecretStatus() {
    var primary = getPrimaryApiKey();
    var backup = getBackupApiKey();
    return {
      hasPrimaryApiKey: primary.length > 0,
      maskedPrimaryApiKey: maskApiKey(primary),
      primaryBoundHost: getPrimaryBoundHost(),
      hasBackupApiKey: backup.length > 0,
      maskedBackupApiKey: maskApiKey(backup),
      backupBoundHost: getBackupBoundHost()
    };
  }

  function redactSensitiveText(inputText, isOtpHint) {
    var s = String(inputText || '');
    if (!s) return { text: '', hadRedactions: false };
    var hadRedactions = false;

    var otpBodyRe = /(?:验证码|校验码|动态码|安全码|verification code|security code|passcode|one-?time code|otp)(?:\s*(?:is|are|为|是))?[^\dA-Za-z]{0,12}([A-Z0-9]{4,8})/gi;
    var resetUrlRe = /https?:\/\/[^\s<>")]+(?:reset[-_]?pass|password[-_]?reset|verify[-_]?email|magic[-_]?link|auth\/callback|token=[A-Za-z0-9._\-]{8,}|code=[A-Za-z0-9._\-]{8,})[^\s<>")]*/gi;
    var sensitiveUrlParamRe = /([?&](?:token|access_token|id_token|refresh_token|auth|auth_token|session|session_id|sid|sig|signature|secret|key|api_key|apikey|password|passwd|pwd|jwt|ticket|nonce|otp|code)=)[^&\s<>")']+/gi;
    var secretTokenRe = /(-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|sk-(?:or-v1-)?[A-Za-z0-9_\-]{12,}|gsk_[A-Za-z0-9_\-]{12,}|ghp_[A-Za-z0-9]{16,}|gho_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|AIza[A-Za-z0-9_\-]{16,}|xox[baprs]-[A-Za-z0-9\-]{10,}|Bearer\s+[A-Za-z0-9._\-]{12,}|eyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,})/g;

    s = s.replace(otpBodyRe, function (match, code) {
      hadRedactions = true;
      return match.replace(code, '[REDACTED_CODE]');
    });

    s = s.replace(resetUrlRe, function () {
      hadRedactions = true;
      return '[REDACTED_AUTH_LINK]';
    });

    s = s.replace(sensitiveUrlParamRe, function (_, prefix) {
      hadRedactions = true;
      return prefix + '[REDACTED]';
    });

    s = s.replace(secretTokenRe, function () {
      hadRedactions = true;
      return '[REDACTED_SECRET]';
    });

    s = s.replace(/((?:code|码|口令|otp|pin)[^0-9A-Za-z]{0,12})\b\d{4,8}\b/gi, function (_, prefix) {
      hadRedactions = true;
      return prefix + '[REDACTED_CODE]';
    });

    s = s.replace(/\b(?:\d{4}[-\s]?){3}\d{4}\b/g, function () {
      hadRedactions = true;
      return '[REDACTED_CARD_NUMBER]';
    });

    if (isOtpHint) {
      s = s.replace(/\b\d{4,8}\b/g, function () {
        hadRedactions = true;
        return '[REDACTED_CODE]';
      });
    }

    return { text: s, hadRedactions: hadRedactions };
  }

  function redactOutgoingPayloadText(payloadText) {
    return redactSensitiveText(payloadText, false).text;
  }

  function analyzeAndRedactSensitiveContent(subject, body, from, extra) {
    var opts = extra || {};
    var subj = String(subject || '');
    var text = String(body || '');
    var rawBody = opts.rawBody ? String(opts.rawBody) : '';
    var threadCtx = opts.threadContext ? String(opts.threadContext) : '';
    var attachments = Array.isArray(opts.attachmentNames) ? opts.attachmentNames : [];
    var sender = String(from || '');

    // Inspect raw pre-cleaned/pre-truncated body AND threadContext BEFORE truncation could hide keywords
    var detectionBody = rawBody ? (rawBody + '\n' + text) : text;
    var detectionFull = subj + '\n' + detectionBody + (threadCtx ? ('\n' + threadCtx) : '');

    var reasons = [];

    var otpSubjectRe = /(验证码|校验码|动态码|安全码|登录确认|二次验证|两步验证|verification code|security code|one-?time (?:password|passcode|code)|otp\b|2fa\b|mfa\b|sign-?in code|login code)/i;
    var otpBodyRe = /(?:验证码|校验码|动态码|安全码|verification code|security code|passcode|one-?time code|otp)(?:\s*(?:is|are|为|是))?[^\dA-Za-z]{0,12}([A-Z0-9]{4,8})/gi;

    var resetSubjectRe = /(重置密码|找回密码|修改密码|密码重置|password reset|reset your password|forgot your password|magic link|sign-?in link|confirm your login)/i;
    var resetUrlRe = /https?:\/\/[^\s<>")]+(?:reset[-_]?pass|password[-_]?reset|verify[-_]?email|magic[-_]?link|auth\/callback|token=[A-Za-z0-9._\-]{12,}|code=[A-Za-z0-9._\-]{12,})[^\s<>")]*/gi;

    var securityAlertRe = /(异常登录|新设备登录|安全告警|安全提醒|未经授权|unusual sign-?in|suspicious login|new device signed in|security alert|unauthorized access|account recovery|recovery key|backup codes?)/i;

    var isOtpInBody = otpBodyRe.test(detectionBody) && /(分钟内有效|valid for|expires in|不要泄露|do not share|never share)/i.test(detectionBody);
    otpBodyRe.lastIndex = 0;
    var isOtpInThread = threadCtx ? otpBodyRe.test(threadCtx) : false;
    otpBodyRe.lastIndex = 0;
    var isOtpMail = otpSubjectRe.test(subj) || isOtpInBody || isOtpInThread;

    var isPasswordResetMail = resetSubjectRe.test(subj) || (resetUrlRe.test(detectionFull) && /(密码|password|reset|重置)/i.test(detectionFull));
    resetUrlRe.lastIndex = 0;

    var isSecurityAlertMail = securityAlertRe.test(subj) || (securityAlertRe.test(detectionBody) && /(no-?reply|security|account|auth|verify|support|admin)/i.test(sender));

    if (isOtpMail) reasons.push('otp_verification');
    if (isPasswordResetMail) reasons.push('password_reset');
    if (isSecurityAlertMail) reasons.push('security_alert');

    var subjRed = redactSensitiveText(subj, otpSubjectRe.test(subj));
    var bodyRed = redactSensitiveText(text, false);
    var threadRed = redactSensitiveText(threadCtx, false);
    var hadRedactions = subjRed.hadRedactions || bodyRed.hadRedactions || threadRed.hadRedactions;
    var redactedAttachments = attachments.map(function (name) {
      var r = redactSensitiveText(name, false);
      if (r.hadRedactions) hadRedactions = true;
      return r.text;
    });

    var isDeterministicSensitive = isOtpMail || isPasswordResetMail || isSecurityAlertMail;

    return {
      isDeterministicSensitive: isDeterministicSensitive,
      sensitiveCategory: isDeterministicSensitive ? 'security' : null,
      reasons: reasons,
      hadRedactions: hadRedactions,
      redactedSubject: subjRed.text,
      redactedBody: bodyRed.text,
      redactedThreadContext: threadRed.text,
      redactedAttachmentNames: redactedAttachments
    };
  }

  function sanitizeUntrustedField(value, maxLen) {
    var s = String(value || '');
    s = s.replace(/<<<\/?(?:END_)?UNTRUSTED_EMAIL_DATA>>>/gi, '[DELIMITER_REMOVED]');
    s = s.replace(/\u0000/g, '');
    if (maxLen && s.length > maxLen) {
      s = s.slice(0, maxLen);
    }
    return s;
  }

  function buildUntrustedEmailBlock(emailData) {
    var parts = [
      '<<<UNTRUSTED_EMAIL_DATA>>>',
      'From: ' + sanitizeUntrustedField(emailData.from, 200),
      'To: ' + sanitizeUntrustedField(emailData.to, 200),
      'Subject: ' + sanitizeUntrustedField(emailData.subject, 300),
      'ExistingUserLabels: ' + (Array.isArray(emailData.existingUserLabels) && emailData.existingUserLabels.length > 0
        ? sanitizeUntrustedField(emailData.existingUserLabels.join(', '), 300)
        : '(none)'),
      'AttachmentNames: ' + (Array.isArray(emailData.attachmentNames) && emailData.attachmentNames.length > 0
        ? sanitizeUntrustedField(emailData.attachmentNames.join(', '), 300)
        : '(none)'),
      'BodyTruncated: ' + (emailData.wasTruncated ? 'true' : 'false'),
      'Body:',
      sanitizeUntrustedField(emailData.body, 12000)
    ];

    if (emailData.threadContext) {
      parts.push('MinimalThreadContext (preceding snippet only):');
      parts.push(sanitizeUntrustedField(emailData.threadContext, 600));
    }

    parts.push('<<<END_UNTRUSTED_EMAIL_DATA>>>');
    return parts.join('\n');
  }

  return {
    assertHttpsUrl: assertHttpsUrl,
    extractHost: extractHost,
    safeExtractHost: safeExtractHost,
    setPrimaryApiKey: setPrimaryApiKey,
    getPrimaryApiKey: getPrimaryApiKey,
    getPrimaryBoundHost: getPrimaryBoundHost,
    hasPrimaryApiKey: hasPrimaryApiKey,
    setBackupApiKey: setBackupApiKey,
    getBackupApiKey: getBackupApiKey,
    getBackupBoundHost: getBackupBoundHost,
    hasBackupApiKey: hasBackupApiKey,
    clearAllApiKeys: clearAllApiKeys,
    checkKeyHostBinding: checkKeyHostBinding,
    maskApiKey: maskApiKey,
    getSecretStatus: getSecretStatus,
    analyzeAndRedactSensitiveContent: analyzeAndRedactSensitiveContent,
    redactSensitiveText: redactSensitiveText,
    redactOutgoingPayloadText: redactOutgoingPayloadText,
    sanitizeUntrustedField: sanitizeUntrustedField,
    buildUntrustedEmailBlock: buildUntrustedEmailBlock
  };
})();
