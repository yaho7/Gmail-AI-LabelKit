# AI LabelKit – Smart Email Labeling

**Smart Labels. Clean Inbox.**

[简体中文说明](README_CN.md) | [Deployment Guide (CN)](docs/DEPLOYMENT_CN.md) | [Marketplace Checklist (CN)](docs/MARKETPLACE_CHECKLIST_CN.md) | [Privacy Policy Draft](docs/PRIVACY_POLICY_DRAFT.md)

AI LabelKit is a lightweight, privacy-first, **pure native Gmail Add-on (Google Workspace Add-on)** built with Google Apps Script and the Gmail API. It deploys as a **single Google Apps Script project**, requires zero self-hosted servers or external databases, and is engineered for both personal testing and **Google Workspace Marketplace** publication.

## Key Features

- **Google-Native UI/UX 2.0 (`CardService`)**:
  - **Home**: Lightweight operational dashboard showing authentic runtime status (Active, Paused, Setup Incomplete, API/Auth Error, Host Changed, Consent Required, Quota Limit), frequency, last run, estimated next run, today's overview, and recent activity.
  - **Labels**: Syncs Gmail labels (including actual Gmail label colors), supports status filtering and pagination, dedicated detail editor, and isolated low-frequency mode/recommendation tools.
  - **Settings**: Clean basic API/schedule settings with masked domain-bound API keys and 7 dedicated secondary Advanced Tool cards (Historical Organizer, Token Usage & Budget, Privacy & Safety, Logs, Backup API, Import/Export, Reset & Clear Data).
  - **Current Email Contextual Card**: Shows existing labels, native-filter status, AI classification history, reply/action flags, Classify / Re-analyze, Dry-Run preview, and one-click `AI/Skip` exclusion — never calls AI automatically when opening an email.
- **Single-Project Cloud Automation**: Runs on native Google Workspace Add-on hourly installable triggers (`everyHours(1)` default; `1/2/4/6/12/24h` configurable) with resumable Gmail `History.list` pagination, backpressure-safe queues, and distinct interactive (18s) vs. background trigger (240s) time budgets. Zero new emails = zero AI API calls.
- **Provider-Agnostic OpenAI-Compatible API (BYOK)**: Works with OpenAI, DeepSeek, Google Gemini, OpenRouter, SiliconFlow, Alibaba DashScope, Groq, Mistral, Together, Fireworks, xAI, Moonshot, Zhipu, Perplexity (pre-whitelisted for Marketplace), plus custom HTTPS gateways in personal deployments.
- **Security & Privacy Hardening**:
  - Explicit user data consent gate before uploading preprocessed email text to third-party AI APIs.
  - API keys bound strictly to their HTTPS hostname (host change requires re-confirmation), `followRedirects: false` to block unverified redirects, anti-SSRF URL validation, and automated secret redaction in logs and exports.
  - Local OTP / password-reset detection avoids uploading sensitive authentication emails to third-party AI; attachments are never uploaded.
  - Strict AI JSON schema & safety-field type validation; any malformed output or unknown label ID strictly forbids auto-read and auto-archive.
  - Complete lifecycle controls: stop automation & delete triggers, clear API keys, reset config, or wipe all plugin user data (with danger confirmation).
- **Full Bilingual i18n (`zh-CN` & `en`)**: Auto-detects Gmail `userLocale` and aligns UI, default Gmail label names, semantic descriptions, and AI reasoning with the user's language.

## Project Structure

```text
Gmail-AI-LabelKit/
├── .github/workflows/ci.yml  # GitHub Actions CI (Node 20 & 22)
├── assets/
│   ├── logo.svg              # Independent brand logo (vector)
│   └── logo.png              # 128x128 PNG brand icon for Gmail Add-on
├── src/
│   ├── appsscript.json       # Google Workspace Add-on manifest (Gmail API v1 + urlFetchWhitelist)
│   ├── Code.gs               # Entrypoints, hourly trigger, CardService action handlers
│   ├── I18n.gs               # Centralized Simplified Chinese & English copy
│   ├── UITheme.gs            # UI/UX 2.0 global design system (#2563EB, accessible badges, FixedFooter)
│   ├── HomeUI.gs             # Home dashboard, 3-step onboarding, contextual email card
│   ├── LabelsUI.gs           # Filterable & paginated label list, detail editor, options wizard
│   ├── SettingsUI.gs         # Basic Settings + 7 dedicated Advanced Tool secondary cards
│   ├── Scheduler.gs          # Trigger sync, resumable History sync, locking, recovery, safe batching
│   ├── GmailService.gs       # Single-message Gmail API v1 wrapper with structural safety guards
│   ├── AIService.gs          # OpenAI-compatible client (host-bound keys, followRedirects:false)
│   ├── Classifier.gs         # Stateless AI classifier + strict JSON/safety-field validation + consent gate
│   ├── LabelManager.gs       # Existing / Default / Hybrid modes, Gmail Label ID sync & color tracking
│   ├── MailPreprocessor.gs   # HTML->text, quote/signature/footer/URL cleanup, token optimization
│   ├── RuleEngine.gs         # Native-filter-first gate, 60s buffer, conservative conflict resolution
│   ├── ConfigManager.gs      # Defaults, provider presets, consent & health state, safe export/import
│   ├── Security.gs           # Per-user isolated host-bound API keys, anti-SSRF HTTPS, OTP redaction
│   ├── StateManager.gs       # Chunked UserProperties (<7KB/key), backpressure queues, dedup, full wipe
│   ├── UsageManager.gs       # Exact vs unknown token stats, daily runtime quota guard
│   └── Logger.gs             # Privacy-preserving ring-buffer logger with expanded secret redaction
├── tests/                    # Automated Node.js test suite (32 tests)
└── docs/                     # Deployment, security, API, troubleshooting, Marketplace checklist & privacy draft
```

## Automated Tests

Requires Node.js >= 18 (zero external npm dependencies):

```bash
npm test
```

## Documentation

- [中文安装部署与商店上架指南](docs/DEPLOYMENT_CN.md)
- [Google Workspace Marketplace 上架准备清单](docs/MARKETPLACE_CHECKLIST_CN.md)
- [Privacy Policy Draft / 隐私政策草案](docs/PRIVACY_POLICY_DRAFT.md)
- [权限、安全与平台限制说明](docs/PERMISSIONS_AND_SECURITY_CN.md)
- [AI API 配置与服务商说明](docs/API_GUIDE_CN.md)
- [常见错误与排查指南](docs/TROUBLESHOOTING_CN.md)
