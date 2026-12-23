# Backend Architecture — 6DAiNAS Cloud (`apps/api`)

**Milestone:** M01 (`v0.1.0`), with the first part of M02
**Stack:** Node.js 22 or later, NestJS `12.6.3`, Express adapter, Zod `4.6.7`, OpenAPI (`@nestjs/swagger` `12.1.3`), PostgreSQL (`pg` `8.23.1`), `packages/nextcloud-provider`.

## 1. Modular Monolith Structure

`apps/api` is structured as cleanly bounded NestJS domain modules with zero unnecessary microservices:
- **`ConfigModule` & `SecurityModule`**: Environment validation, `SsrfGuardService`, credential redaction logger (`RedactingLogger`), TLS enforcement (`rejectUnauthorized: true` always enabled by default).
- **`DatabaseModule`**: Metadata persistence via `MetadataRepository` supporting PostgreSQL (`DATABASE_URL`) and an explicit in-memory/test repository for hermetic unit/contract tests when PostgreSQL isn't running.
  - Schema: numbered migrations in `apps/api/src/database/migrations.ts`, applied at start under a lock. They are the only definition; `migrate.js up | down <id>` runs them by hand.
    - `server_connections` (normalized_origin, product_name, server_version, allow_private_lan, last_checked_at)
    - `pending_login_flows` (flow_id, server_url, login_url, poll_endpoint, encrypted_poll_token, allow_private_lan, expires_at, device_kind, device_name)
    - `cloud_sessions`, browsers and devices alike (id, session_hash, device_kind, device_name, browser_hash, last_seen_at, server and user details, auth_method, encrypted_secret, created_at, expires_at, revoked_at, revocation_attempts, next_revocation_at)
    - `user_preferences` (user_scope_key, theme, density, updated_at)
    - `diagnostic_events` (id, user_scope_key, event_type, target_origin, status_code, latency_ms, ok, summary, created_at)
  - **Strict Storage Ownership Boundary:** Nextcloud's MySQL/Postgres database and data directory are **never** accessed directly.
- **`DiscoveryModule`**: Validates URLs via `SsrfGuardService`, probes `/status.php` and `/ocs/v2.php/cloud/capabilities?format=json` (with `/ocs/v1.php` fallback), measures latency, returns structured capability flags.
- **`AuthModule`**:
  - Initiates Nextcloud Login Flow v2 (`POST /index.php/login/v2`), stores short-lived pending flow state, polls upstream (`POST /index.php/login/v2/poll`), encrypts obtained App Password (`AES-256-GCM`) into session vault, sets HTTP-only `SameSite=Lax` (`Secure` in HTTPS/prod) cookie `dainas_sid`.
  - Accepts app passwords only (`POST /api/v1/auth/credentials`); an ordinary account password is refused. Validated against upstream `/ocs/v2.php/cloud/user` + WebDAV `PROPFIND Depth: 0`.
  - Terminates session via `POST /api/v1/auth/logout`, calling upstream `DELETE /ocs/v2.php/core/apppassword` and erasing the stored secret. If the server is unreachable, access still ends at once and the revocation is retried for about 34 hours.
- **`FilesModule` (M01 Read-Only)**:
  - Lists directories via `PROPFIND /remote.php/dav/files/{user}/{path}` (`Depth: 1`).
  - Fetches single-item metadata (`Depth: 0`) for the File Details panel.
  - Strictly rejects write operations in M01 (`501 Not Implemented` / not exposed) and never falls back to fake demo files on connection failure.
- **`DiagnosticsModule` & `HealthModule`**:
  - `/api/v1/health` (readiness/liveness including PostgreSQL probe when configured).
  - `/api/v1/diagnostics/check` and recent redacted diagnostic log feed.
- **`ProvidersModule`**:
  - Hosts `CloudStorageProvider` interface (`packages/cloud-sdk`) with `NextcloudProvider` (`packages/nextcloud-provider`) bound for M01, isolating future M11 `Independent6DainasProvider`.
- **`AiContractModule` (Contract Only in M01)**:
  - Exposes `/api/v1/ai/capabilities` returning `enabled: false, plannedMilestone: "M08"` with typed provider-gateway schemas documented in OpenAPI.

## 2. Error Handling & Logging

- All exceptions pass through `StructuredExceptionFilter` returning consistent RFC-style JSON `{ code, message, statusCode, requestId, details? }`.
- Every header/body serializer masks `Authorization`, `appPassword`, `password`, `token`, `cookie`, and `set-cookie` before logging or persisting diagnostics.
