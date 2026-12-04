/**
 * AI LabelKit - MailPreprocessor.gs
 * Token-efficient email preprocessing:
 * - Decodes Gmail API MIME payload (text/plain preferred, HTML fallback)
 * - Strips quoted reply chains, boilerplate signatures, marketing footers, tracking URL params
 * - Preserves dates, amounts, deadlines, order/invoice numbers
 * - Never reads or uploads attachment contents (filenames only)
 * - Detects short low-context replies and enforces body length cap
 */

var MailPreprocessor = (function () {
  var TRACKING_PARAMS = [
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
    'fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid', 'mkt_tok',
    'spm', 'ref', 'ref_', 'igshid', 'si', 's', 't', 'trk', 'trkEmail',
    'lipi', 'midToken', 'midSig', 'eid', 'otpToken'
  ];

  function decodeBase64Url(data) {
    if (!data) return '';
    if (typeof Utilities !== 'undefined' && Utilities.base64DecodeWebSafe && Utilities.newBlob) {
      try {
        var bytes = Utilities.base64DecodeWebSafe(data);
        return Utilities.newBlob(bytes).getDataAsString('UTF-8');
      } catch (e) {
        return '';
      }
    }
    if (typeof Buffer !== 'undefined') {
      var normalized = String(data).replace(/-/g, '+').replace(/_/g, '/');
      return Buffer.from(normalized, 'base64').toString('utf8');
    }
    return '';
  }

  function getHeader(headers, name) {
    if (!Array.isArray(headers)) return '';
    var target = String(name || '').toLowerCase();
    for (var i = 0; i < headers.length; i++) {
      if (headers[i] && String(headers[i].name || '').toLowerCase() === target) {
        return String(headers[i].value || '');
      }
    }
    return '';
  }

  function extractMimeContent(payload) {
    var plainParts = [];
    var htmlParts = [];
    var attachmentNames = [];

    function walk(part) {
      if (!part) return;
      if (part.filename && String(part.filename).trim()) {
        attachmentNames.push(String(part.filename).trim());
        return; // Never read attachment content
      }
      var mime = String(part.mimeType || '').toLowerCase();
      if (mime === 'text/plain' && part.body && part.body.data) {
        plainParts.push(decodeBase64Url(part.body.data));
      } else if (mime === 'text/html' && part.body && part.body.data) {
        htmlParts.push(decodeBase64Url(part.body.data));
      }
      if (Array.isArray(part.parts)) {
        for (var i = 0; i < part.parts.length; i++) {
          walk(part.parts[i]);
        }
      }
    }

    walk(payload);

    var rawBody = '';
    if (plainParts.length > 0) {
      rawBody = plainParts.join('\n').trim();
    }
    if (!rawBody && htmlParts.length > 0) {
      rawBody = htmlToPlainText(htmlParts.join('\n'));
    }

    return {
      rawBody: rawBody,
      attachmentNames: attachmentNames.slice(0, 10)
    };
  }

  function htmlToPlainText(html) {
    if (!html) return '';
    var s = String(html);
    s = s.replace(/<!--[\s\S]*?-->/g, ' ');
    s = s.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, ' ');
    s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');
    s = s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ');
    s = s.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<\/(p|div|tr|li|h[1-6]|blockquote|section|article)>/gi, '\n');
    s = s.replace(/<(td|th)\b[^>]*>/gi, ' ');
    s = s.replace(/<[^>]+>/g, '');
    return decodeHtmlEntities(s);
  }

  function decodeHtmlEntities(str) {
    if (!str) return '';
    return str
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&#(\d+);/g, function (_, dec) {
        var code = parseInt(dec, 10);
        return (code >= 32 && code <= 126) || code > 160 ? String.fromCharCode(code) : ' ';
      })
      .replace(/&#x([0-9a-f]+);/gi, function (_, hex) {
        var code = parseInt(hex, 16);
        return (code >= 32 && code <= 126) || code > 160 ? String.fromCharCode(code) : ' ';
      });
  }

  function stripTrackingUrls(text) {
    if (!text) return '';
    // Collapse verbose Markdown links "[Visible Text](https://...)" -> "Visible Text" to cut SaaS/promo link noise
    var collapsed = String(text).replace(/\[([^\[\]]{2,80})\]\((https?:\/\/[^)\s]+)\)/gi, function (_m, label) {
      var cleanLabel = String(label || '').trim();
      return /^https?:\/\//i.test(cleanLabel) ? '' : cleanLabel;
    });
    return collapsed.replace(/https?:\/\/[^\s<>")\]]+/gi, function (url) {
      var qIdx = url.indexOf('?');
      if (qIdx === -1) {
        return url.length > 100 ? url.slice(0, 80) + '...[trimmed]' : url;
      }
      var base = url.slice(0, qIdx);
      var query = url.slice(qIdx + 1);
      if (query.length > 60) {
        return base + '?[params_trimmed]';
      }
      var kept = [];
      var pairs = query.split('&');
      for (var i = 0; i < pairs.length; i++) {
        var eq = pairs[i].indexOf('=');
        var key = (eq >= 0 ? pairs[i].slice(0, eq) : pairs[i]).toLowerCase();
        if (TRACKING_PARAMS.indexOf(key) === -1 && pairs[i].length <= 40) {
          kept.push(pairs[i]);
        }
      }
      return kept.length > 0 ? base + '?' + kept.join('&') : base;
    });
  }

  function stripQuotedReplies(text) {
    if (!text) return '';
    var lines = text.split(/\r?\n/);
    var result = [];

    var quoteBoundaryPatterns = [
      /^On\s.+wrote:\s*$/i,
      /^在\s*.+写道[：:]\s*$/,
      /^-{2,}\s*Original Message\s*-{2,}$/i,
      /^-{2,}\s*原始邮件\s*-{2,}$/,
      /^-{2,}\s*Forwarded message\s*-{2,}$/i,
      /^From:\s.+$/i,
      /^发件人[：:]\s.+$/
    ];

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var trimmed = line.trim();

      if (result.length > 0) {
        var hitBoundary = false;
        for (var p = 0; p < quoteBoundaryPatterns.length; p++) {
          if (quoteBoundaryPatterns[p].test(trimmed)) {
            if (p >= 5) {
              var lookAhead = (lines[i + 1] || '') + '\n' + (lines[i + 2] || '');
              if (/(Sent:|Date:|Subject:|发送时间|主题|收件人)/i.test(lookAhead)) {
                hitBoundary = true;
              }
            } else {
              hitBoundary = true;
            }
            break;
          }
        }
        if (hitBoundary) break;
      }

      if (/^>+/.test(trimmed)) continue;
      result.push(line);
    }

    return result.join('\n');
  }

  function stripSignaturesAndFooters(text) {
    if (!text) return '';
    var lines = text.split(/\r?\n/);
    var out = [];
    var collectedChars = 0;

    var signatureStartPatterns = [
      /^--\s*$/,
      /^_{5,}$/,
      /^Sent from my (iPhone|iPad|Android|Galaxy|Pixel|Mobile)/i,
      /^Get Outlook for (iOS|Android)/i,
      /^发自我的\s*(iPhone|iPad|Android|手机|网易邮箱|QQ邮箱)/i
    ];

    // Trailing promotional / cross-sell / app-download / social sections appended after main body
    var trailingPromoCutoffPatterns = [
      /^(?:猜你喜欢|为您推荐|为你推荐|精选推荐|热门推荐|更多推荐|更多精彩|更多优惠|发现更多|探索更多|推荐阅读|相关推荐|热门活动|限时福利|专属优惠|会员专享)[：:!\s]*$/,
      /^(?:下载\s*(?:官方)?\s*(?:App|客户端)|扫码下载|关注我们|扫码关注|官方公众号|联系我们|关于我们|邀请好友(?:赢|得|享)?)[：:!\s]*$/i,
      /^(?:recommended for you|you (?:may|might) also like|customers also (?:bought|viewed)|more from\b.{0,30}|explore more|discover more|featured (?:deals|offers|products)|special offers?(?: for you)?|top picks(?: for you)?|shop (?:more|now)|download (?:the|our) app|get the app|follow us|connect with us|stay connected|refer a friend|invite friends|share and earn)[：:!\s]*$/i
    ];

    // Hard boilerplate footer block start (everything following is legal/copyright/unsubscribe noise)
    var footerBlockCutoffPatterns = [
      /^(?:you are receiving this email because|this email was sent to|this is an automated (?:message|email)|please do not reply to this email)/i,
      /^(?:本邮件由系统自动发送|此邮件为系统自动发送|请勿直接回复此邮件|您收到此邮件是因为|如您不想再收到)/,
      /^(?:©|copyright\s*(?:©|\(c\))?)\s*\d{4}/i
    ];

    var footerPatterns = [
      /(unsubscribe|opt[- ]out|manage (?:your )?(?:email )?preferences|update subscription preferences)/i,
      /(退订|取消订阅|不想再收到此类邮件|点击此处退订)/,
      /(you are receiving this email because|this email was sent to|all rights reserved|privacy policy\s*\|\s*terms)/i,
      /(confidentiality notice|this message and any attachments are confidential|本邮件及其附件包含保密信息)/i
    ];

    // High-signal obligation/deadline keywords that must NEVER be accidentally cut off
    var criticalActionRe = /(截止日期|截止时间|请于.{1,15}前|待支付|请支付|应付金额|账单到期|逾期|deadline|due\s+date|payment\s+due|amount\s+due|past\s+due)/i;

    for (var i = 0; i < lines.length; i++) {
      var trimmed = lines[i].trim();

      if (out.length >= 2) {
        var isSig = false;
        for (var s = 0; s < signatureStartPatterns.length; s++) {
          if (signatureStartPatterns[s].test(trimmed)) {
            isSig = true;
            break;
          }
        }
        if (isSig) break;
      }

      // Cut off trailing promotional/cross-sell or legal footer blocks once main body has meaningful content
      if (collectedChars >= 80 && out.length >= 2 && trimmed.length > 0) {
        var hitTrailingCutoff = false;
        if (trimmed.length <= 64) {
          for (var pc = 0; pc < trailingPromoCutoffPatterns.length; pc++) {
            if (trailingPromoCutoffPatterns[pc].test(trimmed)) {
              hitTrailingCutoff = true;
              break;
            }
          }
        }
        if (!hitTrailingCutoff) {
          for (var fc = 0; fc < footerBlockCutoffPatterns.length; fc++) {
            if (footerBlockCutoffPatterns[fc].test(trimmed)) {
              hitTrailingCutoff = true;
              break;
            }
          }
        }
        if (hitTrailingCutoff) {
          // Safety check: if remaining lines still hold a genuine payment due/deadline notice, preserve only those critical lines
          var remainingLines = lines.slice(i + 1);
          for (var r = 0; r < remainingLines.length; r++) {
            var rt = remainingLines[r].trim();
            if (rt && rt.length <= 200 && criticalActionRe.test(rt)) {
              out.push(remainingLines[r]);
            }
          }
          break;
        }
      }

      var hasImportantInfo = /(\$|¥|€|£|USD|CNY|RMB|元|截止|deadline|due\s+date|invoice|账单|付款|退款|订单|order\s*#?)/i.test(trimmed);
      if (!hasImportantInfo) {
        var isFooter = false;
        for (var f = 0; f < footerPatterns.length; f++) {
          if (footerPatterns[f].test(trimmed)) {
            isFooter = true;
            break;
          }
        }
        if (isFooter) continue;
      }

      out.push(lines[i]);
      if (trimmed) collectedChars += trimmed.length;
    }

    return out.join('\n');
  }

  function normalizeWhitespace(text) {
    if (!text) return '';
    return text
      .replace(/\r\n/g, '\n')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function isShortLowContextReply(text) {
    var clean = String(text || '').replace(/[\s,.!?;:，。！？；：~～]+/g, '').trim();
    if (clean.length === 0) return true;
    if (clean.length > 35) return false;
    var shortReplyRe = /^(ok|okay|gotit|thanks|thankyou|thx|done|noted|agreed|approved|yes|no|sure|soundsgood|willdo|好的|好滴|收到|谢谢|感谢|已完成|完成|没问题|同意|已处理|已确认|明白了|知道了|了解|可以|行)$/i;
    return shortReplyRe.test(clean) || clean.length <= 12;
  }

  function cleanEmailBody(rawText, maxChars) {
    var limit = maxChars || 3000;
    var s = String(rawText || '');
    s = stripQuotedReplies(s);
    s = stripSignaturesAndFooters(s);
    s = stripTrackingUrls(s);
    s = normalizeWhitespace(s);

    var originalLength = s.length;
    var wasTruncated = false;
    if (s.length > limit) {
      // Head-biased truncation: main email intent is almost always at the top, while the very end is often promo/footer fluff.
      // Extract any critical deadline/payment lines from the dropped tail before discarding promotional noise.
      var headLen = Math.floor(limit * 0.9);
      var head = s.slice(0, headLen).trim();
      var droppedTail = s.slice(headLen);
      var criticalTailLines = [];
      var tailLines = droppedTail.split('\n');
      var criticalRe = /(截止日期|截止时间|待支付|请支付|应付金额|账单到期|逾期|deadline|due\s+date|payment\s+due|amount\s+due|past\s+due)/i;
      for (var t = 0; t < tailLines.length && criticalTailLines.length < 2; t++) {
        var tl = tailLines[t].trim();
        if (tl && tl.length <= 160 && criticalRe.test(tl)) {
          criticalTailLines.push(tl);
        }
      }
      if (criticalTailLines.length > 0) {
        s = head + '\n[...尾部冗余已精简...]\n' + criticalTailLines.join('\n');
      } else {
        s = head + '\n[...尾部冗余已精简...]';
      }
      wasTruncated = true;
    }

    return {
      cleanedBody: s,
      originalLength: originalLength,
      wasTruncated: wasTruncated,
      isShortReply: isShortLowContextReply(s)
    };
  }

  function preprocessGmailMessage(gmailMessage, existingUserLabelNames, config, optionalThreadContext) {
    var payload = gmailMessage.payload || {};
    var headers = payload.headers || [];
    var subject = getHeader(headers, 'Subject') || '(No Subject)';
    var from = getHeader(headers, 'From') || '';
    var to = getHeader(headers, 'To') || '';
    var date = getHeader(headers, 'Date') || '';

    var mime = extractMimeContent(payload);
    var rawBody = mime.rawBody || gmailMessage.snippet || '';
    var maxChars = (config && config.maxBodyChars) || 3000;
    var cleaned = cleanEmailBody(rawBody, maxChars);

    return {
      messageId: gmailMessage.id,
      threadId: gmailMessage.threadId || '',
      internalDateMs: parseInt(gmailMessage.internalDate || '0', 10) || 0,
      labelIds: Array.isArray(gmailMessage.labelIds) ? gmailMessage.labelIds.slice() : [],
      from: from,
      to: to,
      subject: subject,
      date: date,
      body: cleaned.cleanedBody,
      rawBodyForSensitiveCheck: String(rawBody || '').slice(0, 40000),
      originalLength: cleaned.originalLength,
      wasTruncated: cleaned.wasTruncated,
      isShortReply: cleaned.isShortReply,
      attachmentNames: mime.attachmentNames,
      existingUserLabels: Array.isArray(existingUserLabelNames) ? existingUserLabelNames : [],
      threadContext: optionalThreadContext || ''
    };
  }

  return {
    decodeBase64Url: decodeBase64Url,
    getHeader: getHeader,
    extractMimeContent: extractMimeContent,
    htmlToPlainText: htmlToPlainText,
    stripTrackingUrls: stripTrackingUrls,
    stripQuotedReplies: stripQuotedReplies,
    stripSignaturesAndFooters: stripSignaturesAndFooters,
    cleanEmailBody: cleanEmailBody,
    isShortLowContextReply: isShortLowContextReply,
    preprocessGmailMessage: preprocessGmailMessage
  };
})();
