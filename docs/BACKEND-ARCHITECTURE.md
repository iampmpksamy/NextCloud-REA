# Backend Architecture — 6DAiNAS Cloud (`apps/api`)

**Milestone:** M01 (`v0.1.0`)
**Stack:** Node.js LTS (`v26.13.0` observed), NestJS `12.6.3`, Express adapter, Zod `4.6.7`, OpenAPI (`@nestjs/swagger` `12.1.3`), PostgreSQL (`pg` `8.23.1`), `packages/nextcloud-provider`.

## 1. Modular Monolith Structure

`apps/api` is structured as cleanly bounded NestJS domain modules with zero unnecessary microservices:
- **`ConfigModule` & `SecurityModule`**: Environment validation, `SsrfGuardService`, credential redaction logger (`RedactingLogger`), TLS enforcement (`rejectUnauthorized: true` always enabled by default).
- **`DatabaseModule`**: Metadata persistence via `MetadataRepository` supporting PostgreSQL (`DATABASE_URL`) and an explicit in-memory/test repository for hermetic unit/contract tests when PostgreSQL isn't running.
  - Tables in PostgreSQL (`infrastructure/docker/postgres/init.sql`):
    - `server_connections` (id, normalized_origin, display_name, product_name, server_version, allow_private_lan, last_checked_at)
    - `cloud_sessions` (id, connection_id, user_id, login_name, display_name, encrypted_app_password, auth_method, created_at, expires_at, revoked_at)
    - `user_preferences` (user_key, theme, default_view, updated_at)
    - `diagnostic_events` (id, connection_id, event_type, status_code, latency_ms, redacted_summary, created_at)
  - **Strict Storage Ownership Boundary:** Nextcloud's MySQL/Postgres database and data directory are **never** accessed directly.
- **`DiscoveryModule`**: Validates URLs via `SsrfGuardService`, probes `/status.php` and `/ocs/v2.php/cloud/capabilities?format=json` (with `/ocs/v1.php` fallback), measures latency, returns structured capability flags.
- **`AuthModule`**:
  - Initiates Nextcloud Login Flow v2 (`POST /index.php/login/v2`), stores short-lived pending flow state, polls upstream (`POST /index.php/login/v2/poll`), encrypts obtained App Password (`AES-256-GCM`) into session vault, sets HTTP-only `SameSite=Lax` (`Secure` in HTTPS/prod) cookie `dainas_sid`.
  - Supports explicit credential/app-password sign-in (`POST /api/v1/auth/credentials`) validated against upstream `/ocs/v2.php/cloud/user` + WebDAV `PROPFIND Depth: 0`.
  - Terminates session via `POST /api/v1/auth/logout`, calling upstream `DELETE /ocs/v2.php/core/apppassword` when authenticated with an app password, and purging local session record.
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
