/**
 * AI LabelKit - Security.gs
 * Per-user isolated API key storage in UserProperties, key masking,
 * HTTPS enforcement, local sensitive-email detection & redaction,
 * and prompt-injection data delimiters.
 */

var Security = (function () {
  var SECRET_KEYS = {
    PRIMARY_API_KEY: 'ALK_SECRET_PRIMARY_API_KEY',
    BACKUP_API_KEY: 'ALK_SECRET_BACKUP_API_KEY'
  };

  function getProps() {
    return PropertiesService.getUserProperties();
  }

  function setPrimaryApiKey(apiKey) {
    var trimmed = String(apiKey || '').trim();
    if (!trimmed) {
      getProps().deleteProperty(SECRET_KEYS.PRIMARY_API_KEY);
      return false;
    }
    getProps().setProperty(SECRET_KEYS.PRIMARY_API_KEY, trimmed);
    return true;
  }

  function getPrimaryApiKey() {
    return getProps().getProperty(SECRET_KEYS.PRIMARY_API_KEY) || '';
  }

  function hasPrimaryApiKey() {
    return getPrimaryApiKey().length > 0;
  }

  function setBackupApiKey(apiKey) {
    var trimmed = String(apiKey || '').trim();
    if (!trimmed) {
      getProps().deleteProperty(SECRET_KEYS.BACKUP_API_KEY);
      return false;
    }
    getProps().setProperty(SECRET_KEYS.BACKUP_API_KEY, trimmed);
    return true;
  }

  function getBackupApiKey() {
    return getProps().getProperty(SECRET_KEYS.BACKUP_API_KEY) || '';
  }

  function hasBackupApiKey() {
    return getBackupApiKey().length > 0;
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
      hasBackupApiKey: backup.length > 0,
      maskedBackupApiKey: maskApiKey(backup)
    };
  }

  function assertHttpsUrl(rawUrl) {
    var url = String(rawUrl || '').trim();
    if (!url) {
      throw new Error('API Base URL 不能为空 / API Base URL is required.');
    }
    if (!/^https:\/\//i.test(url)) {
      throw new Error('仅允许使用 HTTPS 接口地址 / Only HTTPS URLs are permitted.');
    }
    var match = url.match(/^https:\/\/([^\/:?#]+)/i);
    if (!match || !match[1]) {
      throw new Error('无效的 API URL 格式 / Invalid API URL format.');
    }
    var host = match[1].toLowerCase();
    var blockedHosts = [
      'localhost',
      '127.0.0.1',
      '0.0.0.0',
      '::1',
      '[::1]',
      '169.254.169.254',
      'metadata.google.internal'
    ];
    if (
      blockedHosts.indexOf(host) !== -1 ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      throw new Error('禁止访问内网或本地元数据地址 / Private or loopback hosts are blocked.');
    }
    return url;
  }

  function analyzeAndRedactSensitiveContent(subject, body, from) {
    var subj = String(subject || '');
    var text = String(body || '');
    var sender = String(from || '');
    var combined = subj + '\n' + text;

    var reasons = [];

    var otpSubjectRe = /(验证码|校验码|动态码|安全码|登录确认|二次验证|两步验证|verification code|security code|one-?time (?:password|passcode|code)|otp\b|2fa\b|mfa\b|sign-?in code|login code)/i;
    var otpBodyRe = /(?:验证码|校验码|动态码|安全码|verification code|security code|passcode|one-?time code|otp)[^\dA-Za-z]{0,20}([A-Z0-9]{4,8})/gi;

    var resetSubjectRe = /(重置密码|找回密码|修改密码|密码重置|password reset|reset your password|forgot your password|magic link|sign-?in link|confirm your login)/i;
    var resetUrlRe = /https?:\/\/[^\s<>")]+(?:reset[-_]?pass|password[-_]?reset|verify[-_]?email|magic[-_]?link|auth\/callback|token=[A-Za-z0-9._\-]{12,}|code=[A-Za-z0-9._\-]{12,})[^\s<>")]*/gi;

    var securityAlertRe = /(异常登录|新设备登录|安全告警|安全提醒|未经授权|unusual sign-?in|suspicious login|new device signed in|security alert|unauthorized access|account recovery|recovery key|backup codes?)/i;

    var secretTokenRe = /(-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|sk-[A-Za-z0-9_\-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|AIza[A-Za-z0-9_\-]{20,})/g;

    var isOtpMail = otpSubjectRe.test(subj) || (otpBodyRe.test(text) && /(分钟内有效|valid for|expires in|不要泄露|do not share|never share)/i.test(text));
    otpBodyRe.lastIndex = 0;

    var isPasswordResetMail = resetSubjectRe.test(subj) || (resetUrlRe.test(text) && /(密码|password|reset|重置)/i.test(combined));
    resetUrlRe.lastIndex = 0;

    var isSecurityAlertMail = securityAlertRe.test(subj) || (securityAlertRe.test(text) && /(no-?reply|security|account|auth|verify|support|admin)/i.test(sender));

    if (isOtpMail) reasons.push('otp_verification');
    if (isPasswordResetMail) reasons.push('password_reset');
    if (isSecurityAlertMail) reasons.push('security_alert');

    var redactedBody = text;
    var hadRedactions = false;

    redactedBody = redactedBody.replace(otpBodyRe, function (match, code) {
      hadRedactions = true;
      return match.replace(code, '[REDACTED_CODE]');
    });

    redactedBody = redactedBody.replace(resetUrlRe, function () {
      hadRedactions = true;
      return '[REDACTED_AUTH_LINK]';
    });

    redactedBody = redactedBody.replace(secretTokenRe, function () {
      hadRedactions = true;
      return '[REDACTED_SECRET]';
    });

    redactedBody = redactedBody.replace(/((?:code|码|口令)[^0-9]{0,12})\b\d{4,8}\b/gi, function (_, prefix) {
      hadRedactions = true;
      return prefix + '[REDACTED_CODE]';
    });

    redactedBody = redactedBody.replace(/\b(?:\d{4}[-\s]?){3}\d{4}\b/g, function () {
      hadRedactions = true;
      return '[REDACTED_CARD_NUMBER]';
    });

    var redactedSubject = subj.replace(/\b\d{4,8}\b/g, function (digits) {
      if (otpSubjectRe.test(subj)) {
        hadRedactions = true;
        return '[REDACTED_CODE]';
      }
      return digits;
    });

    var isDeterministicSensitive = isOtpMail || isPasswordResetMail || isSecurityAlertMail;

    return {
      isDeterministicSensitive: isDeterministicSensitive,
      sensitiveCategory: isDeterministicSensitive ? 'security' : null,
      reasons: reasons,
      hadRedactions: hadRedactions,
      redactedSubject: redactedSubject,
      redactedBody: redactedBody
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
    setPrimaryApiKey: setPrimaryApiKey,
    getPrimaryApiKey: getPrimaryApiKey,
    hasPrimaryApiKey: hasPrimaryApiKey,
    setBackupApiKey: setBackupApiKey,
    getBackupApiKey: getBackupApiKey,
    hasBackupApiKey: hasBackupApiKey,
    maskApiKey: maskApiKey,
    getSecretStatus: getSecretStatus,
    assertHttpsUrl: assertHttpsUrl,
    analyzeAndRedactSensitiveContent: analyzeAndRedactSensitiveContent,
    sanitizeUntrustedField: sanitizeUntrustedField,
    buildUntrustedEmailBlock: buildUntrustedEmailBlock
  };
})();
