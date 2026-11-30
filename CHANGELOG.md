# Changelog

## v0.1.0 (2026-11-30)

### Added
- Single-project pure native Gmail Add-on (`Google Workspace Add-on`) architecture ready for personal test deployment and Google Workspace Marketplace publishing.
- Native `CardService` sidebar UI with 3 clean tabs (**Home**, **Labels**, **Settings**), 3-step first-time onboarding wizard, contextual open-email manual classification card, collapsible Advanced Settings, Historical Batch Classification, Execution Logs, Backup API, and safe Import/Export.
- Full Simplified Chinese (`zh-CN`) and English (`en`) internationalization with automatic Gmail `userLocale` detection and language-aligned default label names, descriptions, and AI reasoning.
- Hourly background automation via Google Workspace Add-on native `everyHours(n)` triggers (`1, 2, 4, 6, 12, 24` hours; default 1 hour) with Gmail `History.list` incremental detection, bounded expired-history compensation scan, per-user concurrency locks (`LockService.getUserLock()`), and daily runtime quota protection.
- Universal OpenAI-compatible `/chat/completions` and `/models` API client with provider presets, URL normalization, automatic JSON Mode fallback, error classification, honest token tracking, and strictly opt-in Backup API failover.
- Label Management System supporting Existing, Default (10 universal categories), and Hybrid (recommended) modes with immutable Gmail Label ID mapping and rename synchronization.
- Gmail Native Filter First rule engine with 60-second buffer, pre-AI & post-AI live state verification, `AI/Skip` exclusion, conservative multi-label conflict resolution, mandatory high-risk email protections, and local sensitive OTP/password-reset detection & redaction.
- Stateless email classifier with built-in safety System Prompt, prompt-injection delimiters, and strict whitelist output validation.
- Automated Node.js test suite covering 19 end-to-end scenarios.
