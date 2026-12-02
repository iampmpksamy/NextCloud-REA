# Feature Parity Matrix — 6DAiNAS Cloud vs Nextcloud Ecosystem

**Milestone:** M01 (`v0.1.0`)
**Policy:** No fake working apps or nonfunctional buttons. Modules outside Milestone 01 are explicitly marked `Deferred` and shown only in the clearly labeled Roadmap section.

| Capability / Module | Nextcloud Reference | 6DAiNAS Cloud M01 Status | Target Milestone | Verification / Notes |
|---|---|---|---|---|
| Self-hosted server URL entry & normalization | Desktop / Mobile Wizard | **Implemented (M01)** | M01 | Supports user-entered HTTPS/approved LAN URLs + optional `globalconnect.6dainas.cloud` suggestion |
| SSRF-safe URL, DNS, redirect & protocol guard | N/A (6DAiNAS API gateway control) | **Implemented (M01)** | M01 | Blocks `file://`, metadata IPs, private IP bypass unless explicitly allowed LAN, invalid redirects |
| Server discovery (`status.php`) | Core `status.php` | **Implemented (M01)** | M01 | Verifies `installed`, `maintenance`, `needsDbUpgrade`, version |
| Capabilities discovery (`ocs/v2.php/cloud/capabilities`) | Core + App Capabilities | **Implemented (M01)** | M01 | Discovers `webdav-root`, `pollinterval`, supported apps |
| Nextcloud Login Flow v2 | `POST /login/v2` + poll | **Implemented (M01)** | M01 | Browser grant flow + polling + app password session storage |
| App Password / Basic Auth fallback (fixture & explicit test) | WebDAV / OCS Basic Auth | **Implemented (M01)** | M01 | Supported for automated/staging integration and servers without interactive browser popout |
| Secure HTTP-only session cookie & logout/revocation | Core session + `DELETE /core/apppassword` | **Implemented (M01)** | M01 | Terminates 6DAiNAS session and calls upstream app-password revocation where supported |
| Read-only WebDAV file & folder listing (`PROPFIND`) | Files app (`/remote.php/dav/files/{user}`) | **Implemented (M01)** | M01 | Displays folders, files, size, MIME type, permissions, modified time, ETag |
| Folder breadcrumb navigation & refresh | Files app | **Implemented (M01)** | M01 | Real folder navigation and explicit refresh; zero silent fallback to mock files |
| File details side panel | Files sidebar | **Implemented (M01)** | M01 | Metadata inspector (ID, ETag, owner, permissions, checksums if provided) |
| Connection diagnostics screen | Desktop settings / Admin | **Implemented (M01)** | M01 | Displays latency, TLS status, capability flags, sanitized request status |
| Light / Dark / System theme & Neon-Blue tokens | Nextcloud Theming | **Implemented (M01)** | M01 | CSS custom properties + persistent user theme preference |
| Responsive Web + PWA shell | Nextcloud Web | **Implemented (M01)** | M01 | Tested at `1920x1080`, `1366x768`, `768x1024`, `390x844` |
| File upload, download, rename, move, copy, delete, share, versions, trash | Nextcloud Files M03 | **Deferred** | M03 | Explicitly out of scope for M01 (read-only) |
| Multi-account switching, MFA challenge UI, RBAC | Nextcloud Auth | **Deferred** | M02 | Basic user isolation tested in M01; full tenancy in M02 |
| Windows & Linux native sync (Tauri 2 + Rust + SQLite) | `nextcloud/desktop` | **Architecture & Crate Contracts Only** | M04 | `crates/sync-contracts` provides schema/path unit-tested contracts; native binaries deferred |
| Android & iOS mobile/tablet apps (Capacitor) | `nextcloud/android`, `nextcloud/ios` | **Deferred** | M05 | Architecture documented; no fake native wrappers claimed complete |
| Office, Calendar, Contacts, Mail, Photos, Notes | `office`, `dav`, `photos` | **Deferred** | M06 | Shown in Roadmap view only |
| Cloud Talk & WebRTC calling | `nextcloud/talk-desktop` | **Deferred** | M07 | Shown in Roadmap view only |
| 6DAiNAS Personal & Business AI Assistant (Ollama/pgvector) | 6DAiNAS original | **Contracts Only** | M08 | Typed API/policy interfaces in `packages/shared-types` & `docs/AI-ARCHITECTURE.md` |
| App ecosystem & automation | AppAPI / Workflow | **Deferred** | M09 | Shown in Roadmap view only |
| Self-hosted admin & independent server migration | AIO / Independent | **Deferred** | M10–M12 | Shown in Roadmap view only |

## Live Nextcloud `30.0.17.2` Staging Observations (Milestone 01.1)
- Verified real `GET /status.php`, `GET /ocs/v2.php/cloud/capabilities?format=json`, and `POST /index.php/login/v2` initialization against `nextcloud:30.0-apache` (`127.0.0.1:18080` on `10.0.0.2`).
- Confirmed Nextcloud 30 browser `authpicker.php` renders `#app-token-login-field` hidden behind an initial `Log in` button before transitioning to `/login` and `grant.php`; real Playwright headless flow completed browser authentication, grant, poll, WebDAV navigation (`/` -> `/Projects` -> `/Projects/Architecture` -> `spec-a.md`), 2-user isolation (`testuser_a` vs `testuser_b`), and upstream `DELETE /ocs/v2.php/core/apppassword` revocation.
- Hardened `packages/nextcloud-provider` with `parseJsonSafe()` to handle non-JSON upstream payloads with structured `502 UPSTREAM_ERROR` responses, and synchronized `LoginFlowPollResponse` preferences with `apps/web` `CloudStateService`.
