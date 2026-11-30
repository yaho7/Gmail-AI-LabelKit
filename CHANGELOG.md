# Changelog

## v0.2.0 (2026-11-30)

### Security & Stability Hardening
- **Resumable Gmail History API Pagination**: `GmailService.listHistory` and `Scheduler.runScheduledCheck` now persist all discovered Message IDs into the durable pending queue before advancing `historyId`; incomplete pagination saves `nextPageToken` and never commits the cursor prematurely.
- **Backpressure-Safe Queues**: Removed silent `.slice()` truncation on pending/retry queues; capacity overflow applies backpressure and holds `historyId` uncommitted until drained.
- **Failure & Budget Recovery**: Added per-message exception isolation, automatic next-day deferral on `token_budget_exceeded`, loop abort + queue preservation on auth/consent/host-mismatch errors, and atomic pending-to-retry handoff.
- **Strict AI Output Validation**: All safety fields (`priority`, `requires_action`, `requires_reply`, `requires_attention`, `uncertain`, `reason`, `label_ids`) are strictly type-checked; missing/invalid safety fields or any unknown label ID strictly forbid auto-read and auto-archive.
- **Interactive vs. Trigger Execution Budgets**: Enforced distinct 18s / 5-message interactive Gmail Add-on limits (`INTERACTIVE_MAX_DURATION_MS`) vs. 240s background trigger limits (`TRIGGER_MAX_DURATION_MS`).
- **Safe Historical Batch Pagination**: Added `pendingBatchIds` buffer so mid-page timeouts never skip remaining messages by advancing `nextPageToken` prematurely.
- **Unified Concurrency Lock**: Protected manual classification, scheduled checks, batch steps, and batch retries uniformly with `LockService.getUserLock()`.
- **Domain-Bound API Keys & Anti-Redirect Guard**: Bound primary and backup API keys to their configured HTTPS hostname (requiring re-confirmation if Base URL domain changes), enforced `followRedirects: false`, hardened anti-SSRF URL validation (credentials, CGNAT, IPv6 link-local/ULA), and expanded log secret redaction.
- **Explicit Third-Party AI Data Consent**: Added user consent gate (`aiDataConsent`) enforced before uploading preprocessed email text to third-party AI providers.
- **Zero Side Effects in Dry-Run**: Fixed `RuleEngine.resolvePostAiActions` so interactive and batch dry-runs never create `AI/NeedsReview` or modify Gmail.
- **Complete Lifecycle Controls**: Added Stop Automation & Delete Triggers, Clear All API Keys, Reset Configuration, and Wipe All Plugin User Data with explicit danger confirmation.
- **GitHub Actions CI & Regression Tests**: Added `.github/workflows/ci.yml` and 12 dedicated hardening regression tests (32 total passing tests).

### UI/UX 2.0 Refactor
- Upgraded brand identity to **AI LabelKit** (`Smart Labels. Clean Inbox.`), primary color `#2563EB`, and added independent geometric brand logo (`assets/logo.svg`, `assets/logo.png`).
- Rebuilt `UITheme.gs` with unified accessible text-plus-color status badges, Gmail light/dark compatibility, and shared `CardService` helpers.
- Redesigned **Home** as a lightweight operational dashboard with authentic runtime states, estimated next run time, honest empty states, and focused footer actions.
- Redesigned **Labels** with Gmail label color dots, status filtering (`all`/`enabled`/`disabled`), 10-per-page pagination, dedicated detail editor, and isolated low-frequency options card.
- Redesigned **Settings** with clean Basic Settings (masked key + bound host + host-change warning) and 7 dedicated Advanced Tool secondary cards.
- Upgraded **Current Email Contextual Card** with native-filter status, AI classification history, reply/action flags, Re-analyze/Classify, Dry-Run, and one-click `AI/Skip` exclusion (zero automatic AI calls on open).
- Added [docs/MARKETPLACE_CHECKLIST_CN.md](docs/MARKETPLACE_CHECKLIST_CN.md) and [docs/PRIVACY_POLICY_DRAFT.md](docs/PRIVACY_POLICY_DRAFT.md).

## v0.1.0 (2026-11-30)

### Added
- Initial single-project pure native Google Workspace Gmail Add-on release with hourly triggers, OpenAI-compatible API client, 10 default semantic categories, Native Filter First rule engine, full zh-CN/en i18n, and 19 automated tests.
