# AI LabelKit – Smart Email Labeling

**Your Mail. Your Rules. Your AI.**

[简体中文说明](README_CN.md) | [Chinese Deployment Guide](docs/DEPLOYMENT_CN.md)

AI LabelKit is a lightweight, low-cost, **pure native Gmail Add-on (Google Workspace Add-on)** powered by Google Apps Script and the Gmail API. It deploys as a **single Google Apps Script project**, designed for both personal installation and **Google Workspace Marketplace** publication.

## Key Features

- **Pure Native Gmail Sidebar UI**: Built with Google `CardService` (Home, Labels, Settings, 3-step onboarding, and instant contextual classification when opening any email).
- **Single-Project Cloud Architecture**: No self-hosted server, no external database, no cross-project bridges. Per-user settings and API keys are isolated natively in `PropertiesService.getUserProperties()`.
- **Hourly Background Automation**: Uses Google Workspace Add-on native installable time-driven triggers (`everyHours(1)` by default; configurable to 1/2/4/6/12/24h) with Gmail `History.list` incremental detection. Zero new emails = zero AI API calls.
- **Instant Manual & Historical Batch Classification**:
  - Open any email in Gmail → click **Classify This Email Now** (or **Preview Dry-Run**).
  - Run user-initiated **Historical Batch Classification** with time range, label filter, search query, max count, pause/resume, retry, and label-only safety defaults.
- **Provider-Agnostic OpenAI-Compatible API**: Bring your own API Base URL, API Key, and Model ID (`/chat/completions`). Built-in presets for OpenAI, DeepSeek, Google Gemini, OpenRouter, SiliconFlow, Alibaba DashScope, Groq, and more.
- **Gmail Native Filter First**: Respects existing Gmail filters with a 60-second grace buffer, skips already-labeled/archived/trash/spam/`AI/Skip` messages, and re-checks live message state before applying changes.
- **Full Bilingual i18n (`zh-CN` & `en`)**: Auto-detects Gmail user locale (`userLocale`), generates default labels and semantic descriptions in the user's selected language, and localizes AI classification reasons and Gmail default label names when switching languages.
- **Conservative Automation & Safety Engine**:
  - Three levels per label: **Label Only** (default), **Silent (Label + Read)**, **Auto-Process (Label + Read + Archive)**.
  - Multi-label conflicts always resolve to the most conservative action.
  - Action-required, reply-required, high-priority, security, payment-due, outage, deadline, and uncertain emails are always protected from auto-read and auto-archive.
  - Local OTP / password-reset detection avoids uploading sensitive verification emails to third-party AI APIs.
  - Never deletes, sends, forwards emails, modifies Gmail filters, removes user labels, or un-archives messages.

## Project Structure

```text
AI-LabelKit/
├── src/
│   ├── appsscript.json       # Google Workspace Add-on manifest (Gmail API v1 + urlFetchWhitelist)
│   ├── Code.gs               # Add-on entrypoints, hourly trigger, CardService action handlers
│   ├── I18n.gs               # Simplified Chinese & English i18n + userLocale auto-detection
│   ├── HomeUI.gs             # Home dashboard, 3-step onboarding, contextual email card
│   ├── LabelsUI.gs           # Label manager, detail editor, hybrid recommendation flow
│   ├── SettingsUI.gs         # Settings, collapsible Advanced section, Batch, Logs, Backup, Import/Export
│   ├── Scheduler.gs          # Hourly trigger sync, incremental History API sync, batch processor
│   ├── GmailService.gs       # Single-message Gmail API v1 wrapper with structural safety guards
│   ├── AIService.gs          # Universal OpenAI-compatible client (/chat/completions, /models)
│   ├── Classifier.gs         # Stateless AI classifier + built-in safety System Prompt
│   ├── LabelManager.gs       # Existing / Default / Hybrid modes, 10 default categories, Label ID sync
│   ├── MailPreprocessor.gs   # HTML->text, quote/signature/footer/URL cleanup, token optimization
│   ├── RuleEngine.gs         # Native-filter-first gate, 60s buffer, conservative conflict resolution
│   ├── ConfigManager.gs      # Defaults, provider presets, safe config export/import (no secrets)
│   ├── Security.gs           # UserProperties API key isolation/masking, HTTPS guard, OTP redaction
│   ├── StateManager.gs       # Chunked UserProperties (<7KB/key), dedup, pending/retry/batch state
│   ├── UsageManager.gs       # Exact vs unknown token stats, daily runtime quota guard
│   └── Logger.gs             # Privacy-preserving ring-buffer logger (no email bodies or keys)
├── tests/                    # Automated Node.js test suite (19 tests)
├── docs/                     # Chinese deployment, permissions, API & troubleshooting docs
├── .clasp.json.example
├── package.json
└── CHANGELOG.md
```

## Quick Test

Requires Node.js >= 18 (zero external npm dependencies):

```bash
npm test
```

## Documentation

- [中文安装部署与商店上架指南](docs/DEPLOYMENT_CN.md)
- [权限、安全与平台限制说明](docs/PERMISSIONS_AND_SECURITY_CN.md)
- [AI API 配置与服务商说明](docs/API_GUIDE_CN.md)
- [常见错误与排查指南](docs/TROUBLESHOOTING_CN.md)
