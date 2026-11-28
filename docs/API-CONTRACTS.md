# API Contracts — 6DAiNAS Cloud Gateway (`v1`)

**Base URL:** `/api/v1`
**OpenAPI Docs:** `/api/docs` (Swagger UI) & `/api/docs-json`
**Validation:** Zod runtime schemas (`packages/shared-types`) enforced on every request and upstream response boundary.

## 1. Gateway Endpoints (Milestone 01)

### 1.1 Health & Platform Metadata
- `GET /api/v1/health`
  - Returns `{ status: "ok", service: "dainas-api", version: "0.1.0", timestamp, database: { mode, connected }, nextcloudProvider: "ready" }`.
- `GET /api/v1/roadmap`
  - Returns non-interactive M01–M12 roadmap status so UI never invents fake completed modules.

### 1.2 Server Discovery & Diagnostics
- `POST /api/v1/servers/discover`
  - Body: `{ serverUrl: string, allowPrivateLan?: boolean }`
  - Flow: SSRF validation -> `GET {origin}/status.php` -> optional unauthenticated `GET {origin}/ocs/v2.php/cloud/capabilities?format=json`.
  - Response: `{ normalizedUrl, reachable, tlsVerified, latencyMs, status: { installed, maintenance, needsDbUpgrade, version, versionString, productName, edition }, capabilities? }`.
- `GET /api/v1/diagnostics`
  - Requires optional or active session; returns redacted recent connection probe metrics and protocol support status.

### 1.3 Authentication & Session Lifecycle
- `POST /api/v1/auth/login-flow/start`
  - Body: `{ serverUrl: string, allowPrivateLan?: boolean }`
  - Upstream: `POST {origin}/index.php/login/v2` (`User-Agent: 6DAiNAS-Cloud/0.1.0`)
  - Response: `{ flowId, loginUrl, expiresAt }` (poll endpoint token stays server-side!).
- `POST /api/v1/auth/login-flow/poll`
  - Body: `{ flowId: string }`
  - Upstream: `POST {origin}/index.php/login/v2/poll`
  - Response: `{ status: "pending" }` or `{ status: "authenticated", session: SessionSummary }` + sets `HttpOnly` cookie `dainas_sid`.
- `POST /api/v1/auth/credentials`
  - Body: `{ serverUrl: string, username: string, secret: string, allowPrivateLan?: boolean, isAppPassword?: boolean }`
  - Upstream: validates credentials via `GET /ocs/v2.php/cloud/user?format=json` + `GET /ocs/v2.php/cloud/capabilities?format=json` + `PROPFIND Depth: 0`.
  - Sets `HttpOnly` cookie `dainas_sid`, returns `SessionSummary`.
- `GET /api/v1/auth/session`
  - Reads `dainas_sid` cookie; returns `{ authenticated: boolean, session?: SessionSummary, preferences?: UserPreferences }`.
- `POST /api/v1/auth/logout`
  - Clears `dainas_sid` cookie, marks session revoked in metadata store, and issues `DELETE /ocs/v2.php/core/apppassword` upstream when `authMethod === 'login_flow_v2'` or `isAppPassword`.

### 1.4 Read-Only WebDAV Files Explorer (M01)
- `GET /api/v1/files?path={encodedPath}`
  - Requires active `dainas_sid` session.
  - Upstream: `PROPFIND /remote.php/dav/files/{loginName}/{normalizedPath}` with `Depth: 1`.
  - Response: `{ path, breadcrumbs, parentPath, items: CloudFileItem[], fetchedAt, source: "webdav" }`.
- `GET /api/v1/files/details?path={encodedPath}`
  - Requires active `dainas_sid` session.
  - Upstream: `PROPFIND /remote.php/dav/files/{loginName}/{normalizedPath}` with `Depth: 0`.
  - Response: `{ item: CloudFileItem }`.

### 1.5 Account & Theme Preferences
- `GET /api/v1/preferences` / `PUT /api/v1/preferences`
  - Persists `{ theme: "light" | "dark" | "system", density: "comfortable" | "compact" }` keyed strictly to the authenticated `(connectionOrigin, userId)` tuple (enforcing multi-user isolation).

## 2. Error Response Shape
```json
{
  "code": "SSRF_BLOCKED",
  "message": "Private or loopback destinations require explicit administrator opt-in.",
  "statusCode": 400,
  "requestId": "req_01J...",
  "timestamp": "2026-11-28T05:30:00.000Z"
}
```
