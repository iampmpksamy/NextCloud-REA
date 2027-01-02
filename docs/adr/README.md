# Architecture Decision Records — 6DAiNAS Cloud

| ADR | Decision | Status |
|---|---|---|
| [ADR-001](ADR-001-hybrid-ts-rust.md) | Hybrid TypeScript and Rust strategy | Accepted |
| [ADR-002](ADR-002-postgresql-selection.md) | PostgreSQL selection over MongoDB | Accepted |
| [ADR-003](ADR-003-nextcloud-provider.md) | Nextcloud-compatible provider abstraction | Replaced by ADR-017 |
| [ADR-004](ADR-004-storage-ownership.md) | Authoritative storage ownership & zero file duplication | Replaced by ADR-017 |
| [ADR-005](ADR-005-authentication-boundaries.md) | Authentication boundaries & credential isolation | Replaced by ADR-017 |
| [ADR-006](ADR-006-desktop-sync-architecture.md) | Desktop synchronization architecture (Tauri 2 + Rust + SQLite) | Accepted |
| [ADR-007](ADR-007-mobile-limitations.md) | Native mobile limitations & Capacitor strategy | Accepted |
| [ADR-008](ADR-008-ai-privacy-permissions.md) | AI privacy, permission-aware RAG & approval gates | Accepted |
| [ADR-009](ADR-009-license-strategy.md) | Clean-room license strategy & AGPL/GPL isolation | Accepted; licence decided in ADR-025 |
| [ADR-010](ADR-010-independent-server-gates.md) | Independent server migration gates (M11) | Replaced by ADR-017 |
| [ADR-011](ADR-011-bearer-tokens-for-native-apps.md) | Bearer tokens for native apps | Accepted |
| [ADR-012](ADR-012-csrf-token-headers-and-rate-limits-before-file-writes.md) | CSRF token, headers and rate limits before file writes | Accepted |
| [ADR-013](ADR-013-themes-as-modes-of-one-token-set.md) | Themes as modes of one token set | Accepted |
| [ADR-014](ADR-014-desktop-syncs-directly-with-the-upstream-server.md) | Desktop syncs directly with the upstream server | Replaced by ADR-017 |
| [ADR-015](ADR-015-approval-tied-to-an-exact-change-list.md) | Approval tied to an exact change list | Accepted |
| [ADR-016](ADR-016-separate-host-agent-for-backup-and-updates.md) | Separate host agent for backup and updates | Accepted |
| [ADR-017](ADR-017-own-server.md) | 6DAiNAS Cloud is its own server | Accepted |
| [ADR-018](ADR-018-file-content-by-checksum-everything-else-in-postgresql.md) | File content by checksum, everything else in PostgreSQL | Accepted |
| [ADR-019](ADR-019-apps-are-approved-with-a-code-in-the-browser.md) | Apps are approved with a code in the browser | Accepted |
| [ADR-020](ADR-020-open-standards-for-other-apps-one-worker-for-background-jobs.md) | Open standards for other apps, one worker for background jobs | Accepted |
| [ADR-021](ADR-021-every-file-belongs-to-a-space.md) | Every file belongs to a space | Accepted |
| [ADR-022](ADR-022-file-locks.md) | File locks | Accepted |
| [ADR-023](ADR-023-push-without-depending-on-us.md) | Push without depending on us | Accepted |
| [ADR-024](ADR-024-names-that-fit-every-system.md) | Names that fit every system | Proposed |
| [ADR-025](ADR-025-agpl.md) | 6DAiNAS Cloud is under the AGPL-3.0 | Accepted |
| [ADR-026](ADR-026-calendars-and-contacts-keep-the-text-of-the-program.md) | Calendars and contacts keep the text of the program | Proposed |
| [ADR-027](ADR-027-the-server-in-rust-beside-the-one-in-typescript.md) | The server in Rust, beside the one in TypeScript | Proposed |
| [ADR-028](ADR-028-documents-in-an-office-server-beside-ours.md) | Documents in an office server beside ours | Accepted |
| [ADR-029](ADR-029-calls-from-browser-to-browser.md) | Calls from browser to browser | Accepted |
