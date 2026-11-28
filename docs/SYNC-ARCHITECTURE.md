# Synchronization Architecture — 6DAiNAS Cloud (Desktop & Cross-Device)

**Target Implementation Milestone:** M04 (`v0.4.0`) — **M01 Deliverable:** Rust crate contract & SQLite journal design (`crates/sync-contracts`).

## 1. Design Goals
- Genuine cross-device file synchronization across Windows, Linux, and mobile/web clients without independent siloed databases.
- Inspired by `nextcloud/desktop` (`QSyncJournalDb` + WebDAV ETag propagation) while implemented cleanly from scratch in Rust + Tauri 2 (zero GPL C++ code reuse).

## 2. Architecture Components
1. **Tauri 2 Shell (`apps/desktop`, M04):** Hosts the shared Angular UI (`apps/web`) and bridges native OS dialogs, system tray, OS credential keyring (`Credential Manager` on Windows, `Secret Service` on Linux), and auto-start.
2. **Rust Sync Worker (`crates/sync-engine`, M04):**
   - **Local Filesystem Watcher:** Uses OS native events (`ReadDirectoryChangesW` on Windows, `inotify` on Linux) debounced into a sync queue.
   - **Remote Change Detection:** Periodic `PROPFIND` directory tree / ETag comparison (and Nextcloud `notify_push` WebSocket when advertised in capabilities).
   - **SQLite Synchronization Journal (`crates/sync-contracts` schema):** Tracks `(local_path, remote_path, file_id, etag, content_hash_sha256, size, mtime_unix_ms, permissions, sync_state)` atomically in WAL mode.
   - **Conflict Preservation:** When both local hash and remote ETag changed since the last journal snapshot, never overwrite silently — save conflicted copy `<stem> (conflicted copy <device> <YYYY-MM-DD HHMMSS>)<ext>` (`crates/sync-contracts::build_conflict_filename`).
   - **Case-Sensitivity & Windows Reserved Name Guard:** Prevents invalid NTFS filenames (`CON`, `PRN`, trailing dots/spaces) and case collisions between Linux and Windows clients.

## 3. Milestone 01 Implemented Artifacts
`crates/sync-contracts` provides compiled & tested Rust types and SQL DDL for:
- `SyncJournalEntry` and `SyncState` enum
- SQLite `CREATE TABLE sync_journal` schema migration
- Cross-platform path sanitizer & Windows reserved-name validator
- Deterministic conflict filename generator
