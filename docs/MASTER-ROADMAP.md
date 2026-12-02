# Master Product Roadmap — 6DAiNAS Cloud (`NextCloud (REA)`)

**Product:** 6DAiNAS Cloud — *Your Data. Your AI. Your Cloud.*
**Target Ecosystem:** Web, PWA, Windows, Linux, Android, iOS, Tablets
**Backend Strategy:** Two-stage evolution (Stage 1: Nextcloud-compatible API provider; Stage 2: Optional independent server only after M11 ADR gate).

## Milestone Overview (M01–M12)

| Milestone | Title | Target Release | Core Scope & Deliverable |
|---|---|---|---|
| **M01** | **Foundation and reference engineering** | `v0.1.0` | Reference inventory/analysis, architecture & ADRs, monorepo (`apps/web`, `apps/api`, shared packages, Rust sync contracts), 6DAiNAS design system (light/dark/system), server URL setup, capability discovery, initial Nextcloud auth, read-only WebDAV file explorer, Docker Compose, automated tests, independent QA |
| **M02** | **Authentication, identity and security** | `v0.2.0` | Full Login Flow v2 lifecycle, multi-server & multi-account switching, device registration/revocation, MFA-compatible flows, personal/business workspaces, RBAC, persistent Postgres audit trail |
| **M03** | **Cloud Drive and file management** | `v0.3.0` | Full WebDAV read/write: list/grid toggle, chunked & resumable uploads, download, bulk operations, rename/move/copy, favorites/tags/search, OCS sharing (links/users/groups), trash & version history, quota UI |
| **M04** | **Windows and Linux native synchronization** | `v0.4.0` | Tauri 2 desktop app + Rust sync worker (`crates/sync-engine`), SQLite sync journal, native filesystem watcher, remote change polling, bidirectional & selective sync, offline queue, conflict preservation, Windows/Linux native integration & packages |
| **M05** | **Android, iOS and tablets** | `v0.5.0` | Capacitor apps with native plugins for secure credential storage, adaptive phone/tablet layouts, native file picker, camera/gallery auto-upload, offline cache, OS-compliant background tasks, biometric lock, push notifications, file provider extensions |
| **M06** | **Productivity, Office and media** | `v0.6.0` | Capability-gated adapters for Cloud Office (Collabora/ONLYOFFICE), Calendar (CalDAV), Contacts (CardDAV), Mail (IMAP/SMTP), Notes, Tasks, Photos timeline, Media player, Kanban Boards, Activity feed |
| **M07** | **Talk and collaboration** | `v0.7.0` | Nextcloud Talk OCS messaging, group rooms, file attachments, voice/video calling via WebRTC + TURN/STUN signaling, meeting scheduling, cross-device notifications & call recovery |
| **M08** | **Personal and business AI assistant** | `v0.8.0` | Provider-agnostic AI gateway (local Ollama + optional OpenAI/Anthropic/Gemini), permission-aware document ingestion & `pgvector` RAG with source citations, personal & business assistants, summarization/extraction, MCP tool calling with mandatory human approval for consequential actions |
| **M09** | **App ecosystem and automation** | `v0.9.0` | Signed app manifests, scoped permissions, capability registry, marketplace UI, 3rd-party SDK, webhooks, workflow automation, scheduled jobs, restricted MCP adapters |
| **M10** | **Self-hosted administration and NAS integration** | `v0.10.0` | Production Compose installer wizard, HTTPS/Cloudflare Tunnel/VPN guides, user/group & quota admin, external NAS mounts, health/metrics, scheduled backup & restore, safe upgrades & rollback |
| **M11** | **Independent server architecture and migration** | `v0.11.0` | **Architecture Decision Gate:** Evaluate standalone PostgreSQL metadata + local/S3 blob storage engine, file locking, WebDAV server parity, change notifications, non-destructive Nextcloud import/rollback utility |
| **M12** | **Production release and distribution** | `v1.0.0` | Full security & accessibility audit, dependency/license compliance, load testing, signed Windows/Linux installers, Play Store & App Store compliance, Docker image publishing, release checklists |

## Release Policy
- Only Milestone 01 / Milestone 01.1 (`v0.1.0`) is executed in the current development cycle.
- Unimplemented modules appear strictly as read-only Roadmap items until their milestone gate is approved.
- **Milestone 02 Gate Status:** Milestone 01.1 resolved `BLK-02` (live Docker Compose, PostgreSQL 17, and Nextcloud `30.0.17.2` integration on `10.0.0.2`), while `BLK-01` (GitHub remote push/PR/Project #2 by repository owner `pmpksamy`) remains open. Under Section 11, **`MILESTONE 02 NOT APPROVED`** stays in force until owner `pmpksamy` completes remote GitHub delivery and PR sign-off.
