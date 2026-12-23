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
| [ADR-009](ADR-009-license-strategy.md) | Clean-room license strategy & AGPL/GPL isolation | Accepted |
| [ADR-010](ADR-010-independent-server-gates.md) | Independent server migration gates (M11) | Replaced by ADR-017 |
| [ADR-017](ADR-017-own-server.md) | 6DAiNAS Cloud is its own server | Accepted |
| [ADR-018](ADR-018-file-content-by-checksum-everything-else-in-postgresql.md) | File content by checksum, everything else in PostgreSQL | Accepted |
| [ADR-019](ADR-019-apps-are-approved-with-a-code-in-the-browser.md) | Apps are approved with a code in the browser | Accepted |
| [ADR-020](ADR-020-open-standards-for-other-apps-one-worker-for-background-jobs.md) | Open standards for other apps, one worker for background jobs | Accepted |
| [ADR-021](ADR-021-every-file-belongs-to-a-space.md) | Every file belongs to a space | Accepted |
| [ADR-022](ADR-022-file-locks.md) | File locks | Accepted |
| [ADR-023](ADR-023-push-without-depending-on-us.md) | Push without depending on us | Accepted |
