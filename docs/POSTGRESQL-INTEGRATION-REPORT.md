# PostgreSQL Integration Report — Milestone 01.1

**Database Container:** `dainas-m01-staging-postgres-1` (`postgres:17-alpine` / `17.12-alpine`, `sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73`)
**Storage Scope Policy (`ADR-002`, `ADR-004`):** PostgreSQL stores **only** 6DAiNAS metadata (`server_connections`, `pending_login_flows`, `cloud_sessions`, `user_preferences`, `diagnostic_events`); Nextcloud files remain exclusively in Nextcloud WebDAV storage.

## 1. Schema, Constraints & Indexes Verified (`\d+`)
Confirmed live via `psql -U dainas -d dainas_cloud`:
- `server_connections` (`normalized_origin` PK)
- `pending_login_flows` (`flow_id` PK)
- `cloud_sessions` (`session_id` PK, `idx_cloud_sessions_expires_at`, `chk_cloud_sessions_auth_method` CHECK IN `('login_flow_v2', 'app_password', 'basic')`, `chk_cloud_sessions_expiry` CHECK `expires_at > created_at`)
- `user_preferences` (`user_scope_key` PK, `chk_user_preferences_theme` CHECK IN `('light', 'dark', 'system')`, `chk_user_preferences_density` CHECK IN `('comfortable', 'compact')`)
- `diagnostic_events` (`id` PK, `idx_diagnostic_events_scope_created`, `chk_diagnostic_events_latency` CHECK `latency_ms >= 0`)

## 2. Section 7 Verification Matrix (`tests/live/live-staging.test.ts` — `5/5 PASS`)

| Criterion | Test & Observed Behavior | Result |
|---|---|---|
| Database connectivity | API container & Vitest live runner connected cleanly (`GET /api/v1/health` -> `200`, `database: { mode: "postgres", connected: true }`) | **PASS** |
| Schema initialization | All 5 metadata tables verified via `information_schema.tables` | **PASS** |
| Required constraints | Direct SQL inserts violating `chk_user_preferences_theme` (`'neon'`) and `chk_diagnostic_events_latency` (`-1`) rejected with PostgreSQL SQLSTATE `23514` | **PASS** |
| Metadata persistence | Verified non-zero live persisted rows across `server_connections` (2), `cloud_sessions` (14), `user_preferences` (2), `diagnostic_events` (14) | **PASS** |
| Session persistence | Verified active encrypted `cloud_sessions` row written on Login Flow v2 completion and `encrypted_secret` omits plaintext credential | **PASS** |
| Database restart recovery | Stopped `dainas-m01-staging-postgres-1`, confirmed API stayed alive (no unhandled `pg.Pool` `'error'` crash), restarted container, and confirmed `/api/v1/health` recovered `503 -> 200` with saved session & preferences intact | **PASS** |
| Invalid credential handling | Instantiated API with wrong PG password -> `/api/v1/health` returned `503`, API routes returned `503 DATABASE_UNAVAILABLE` | **PASS** |
| Unavailable DB & fail-closed | While Postgres container was stopped, `/api/v1/health` returned `503 degraded` and `/api/v1/preferences` returned `503 DATABASE_UNAVAILABLE` with **zero** fallback to in-memory storage | **PASS** |
| User isolation | User A (`theme='dark'`, `density='compact'`) and User B (`theme='system'`) isolated via `user_scope_key` | **PASS** |
| Staging/prod secret-key guard | Missing, short (`<32`), or `.env.example` placeholder `SESSION_ENCRYPTION_KEY` rejected fatally on boot (`staging` & `production`) | **PASS** |
