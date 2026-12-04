# Privacy Policy (Draft) / 隐私政策（草案）

> **Publisher Note / 发布者提示**：Before publishing to the Google Workspace Marketplace, replace bracketed placeholders (`[Developer / Organization Name]`, `[support@example.com]`, `[Effective Date]`) and host this policy at a public HTTPS URL.

---

## English Version

**Effective Date:** [Effective Date]  
**Application:** AI LabelKit – Smart Email Labeling ("AI LabelKit")  
**Developer:** [Developer / Organization Name]  
**Contact:** [support@example.com]

### 1. Overview
AI LabelKit is a native Google Workspace Add-on for Gmail that helps you semantically classify emails using your own Gmail labels and an AI API provider that **you** configure (Bring Your Own Key / BYOK). AI LabelKit runs entirely inside your Google Apps Script environment and **does not operate any developer-owned backend server or external database**.

### 2. Data We Access
When authorized by you, AI LabelKit accesses only the minimum Gmail data required to perform user-requested labeling:
- **Email metadata & preprocessed text**: Sender (`From`), Recipient (`To`), Subject, existing label IDs, attachment filenames (never attachment file contents), and cleaned plain-text body (truncated to your configured limit, default 3,000 characters).
- **Gmail labels**: Label IDs, names, and colors to map and apply labels accurately.
- **User preferences & credentials**: Your chosen settings, label descriptions, processing state, sanitized activity logs, and API keys are stored solely inside Google's per-user `PropertiesService.getUserProperties()` isolated to your Google account.

### 3. How Your Data Is Used & Third-Party AI Providers
- **Explicit Host-Bound Consent Required**: AI LabelKit does not send email content to any third-party AI API until you explicitly grant consent bound to your configured provider hostname (and separately for any optional backup provider). Changing to a new provider domain requires renewed consent.
- **User-Chosen AI Provider Only**: Preprocessed email text is transmitted directly over HTTPS (with unverified HTTP redirects disabled) from Google Apps Script to the OpenAI-compatible AI API endpoint you configure. Your API key is bound to your configured provider hostname so it is never accidentally sent to another domain.
- **Sensitive Authentication Email Protection (Best-Effort Local Rules)**: Before cleaning or truncation, local pattern-based rules inspect emails for common verification codes (OTP/2FA), password-reset links, and suspicious-login alerts to handle them locally without uploading to third-party AI providers; common sensitive codes, auth query parameters, tokens, and card numbers are redacted locally prior to transmission. Because detection relies on deterministic rules, users with highly sensitive workflows should also configure excluded senders/labels or the `AI/Skip` label.
- **No Training or Shared History**: Classification is stateless per email. AI LabelKit itself never uses your emails to train models, never builds a shared database, and never sells or shares your data with advertisers or data brokers. Please review the data handling policy of the AI API provider you choose to connect.

### 4. Scope vs. Application Behavior
- AI LabelKit requests Google's `gmail.modify` OAuth scope to read emails, manage labels, and apply user-configured read/archive/category actions. Although the `gmail.modify` OAuth scope technically permits additional Gmail operations, **AI LabelKit's code never calls email send, forward, permanent delete, or Gmail filter modification APIs**.
- Never uploads attachment file contents (only attachment filenames, redacted before sending).
- Never stores full email bodies, raw prompts, or plaintext API keys in activity logs or configuration exports (AI classification reason strings are additionally redacted and length-capped before logging).

### 5. Google API Services User Data Policy (Limited Use)
AI LabelKit's use and transfer of information received from Google APIs strictly adheres to the [Google API Services User Data Policy](https://developers.google.com/workspace/workspace-api-user-data-policy), including the **Limited Use requirements**. Data accessed from Gmail is used solely to provide user-facing email labeling features requested by you and is never transferred to third parties except to the user-configured AI API endpoint explicitly authorized by you to provide the classification feature.

### 6. Data Retention & Deletion
- Activity logs (metadata only, no email bodies) are automatically pruned by retention days (default 14 days) and entry cap (default 150 entries).
- Processed Message IDs used for deduplication expire automatically after 30 days.
- At any time, inside **Settings → Reset & Clear Plugin Data**, you can stop background automation, delete all triggers, clear all API keys, reset configuration, or **wipe all plugin user data** stored in your Google account. You may also revoke OAuth access at any time from your [Google Account Permissions](https://myaccount.google.com/permissions) page.

### 7. Contact
For privacy inquiries or support, contact `[support@example.com]`.

---

## 简体中文版

**生效日期：** [填写生效日期]  
**应用名称：** AI LabelKit（AI 邮件标签助手）  
**开发者：** [填写开发者或组织名称]  
**联系邮箱：** [support@example.com]

### 1. 概述
AI LabelKit 是一款运行于 Google Apps Script 云端的原生 Gmail 插件（Google Workspace Add-on），采用 BYOK（用户自带 API Key）模式帮助用户进行邮件语义分类。**本插件不运营任何开发者自建服务器或外部数据库**，开发者无法查看或收集您的邮件内容或 API Key。

### 2. 访问的数据范围
仅在获得您明确 OAuth 授权后，插件访问实现功能所需的最小数据：
- **邮件元信息与精简正文**：发件人、收件人、主题、当前邮件标签、附件文件名（**绝不读取或上传附件文件内容**）及去除引用/签名/追踪参数后的精简纯文本（默认截断上限 3000 字符）。
- **Gmail 标签信息**：标签 ID、名称及颜色，用于建立映射并应用标签。
- **插件配置与密钥**：所有设置、标签语义描述、去重状态、脱敏运行日志及 API Key 均仅保存在 Google 提供的单用户隔离存储 `PropertiesService.getUserProperties()` 中。

### 3. 数据使用与第三方 AI 服务商
- **明确且绑定服务商域名的授权前提**：在您针对当前服务商域名勾选同意数据授权前，插件不会向任何第三方 AI 接口发送邮件内容；更换至新服务商域名或启用备用 API 时均须单独重新确认授权。
- **仅发往您自行配置的服务商**：精简邮件文本仅通过 HTTPS（并禁用未验证重定向）由 Google 云端直接发送至您自行填写的 OpenAI 兼容接口；API Key 与接口域名严格绑定，更换域名时须重新确认密钥。
- **敏感认证邮件本地保护（基于规则的尽力而为防护）**：默认在正文清洗与截断之前执行本地规则检测，尽可能在本地拦截常见验证码、密码重置链接与异常登录告警，避免上传第三方 AI；普通邮件中匹配到的局部敏感码、认证链接参数与令牌也会在发送前对完整 payload 执行本地脱敏。鉴于规则匹配存在固有边界，高度敏感发件人/标签建议同时配合排除规则或 `AI/Skip` 使用。
- **无模型训练与无数据出售**：分类采用无状态单封分析，开发者绝不出售、出租您的邮件数据或用于广告/模型训练。您所选第三方 AI 服务商的数据处理规则以该服务商官方隐私政策为准。

### 4. OAuth 权限范围与插件实际行为说明
- 本插件申请 `gmail.modify` 权限以实现邮件读取、标签管理、已读、归档及系统分类整理功能。虽然 Google 的 `gmail.modify` OAuth 权限范围本身涵盖更多 Gmail 操作，但**本插件代码从不调用邮件发送、转发、永久删除或修改 Gmail 原生过滤器的接口**。
- 绝不读取或上传附件文件内容（仅传脱敏后的附件文件名）。
- 不在运行日志或导出配置中保存完整邮件正文、原始 Prompt 或 API Key（模型返回的短理由在落盘前亦会做敏感信息脱敏与长度截断）。

### 5. Google API 用户数据政策合规声明（Limited Use）
AI LabelKit 对从 Google API 获取信息的使用与传输严格遵守 [Google API Services User Data Policy](https://developers.google.com/workspace/workspace-api-user-data-policy)（含 **Limited Use 限制使用要求**）。

### 6. 数据保留与完全删除
- 运行日志（不含正文与密钥）按保留天数（默认 14 天）和条数上限（默认 150 条）自动滚动清理；去重 Message ID 30 天后自动过期。
- 您随时可在插件 **设置 → 重置及清除插件数据** 中一键停止自动分类、删除全部后台触发器、清除全部 API Key 或**彻底清空全部插件用户数据**（不会删除您的 Gmail 邮件与标签），也可在 [Google 账号权限管理](https://myaccount.google.com/permissions) 随时撤销授权。

### 7. 联系方式
如有隐私相关问题，请联系：`[support@example.com]`。
