# Reference Analysis & Evidence Matrix — 6DAiNAS Cloud

**Milestone:** M01 (`v0.1.0`)
**Scope:** Protocol, architecture, UI workflow, and synchronization analysis derived from `Z:\NextCloud (REA)\reference\NextCloud Server\latest.zip` (Nextcloud 35.0.3), local installer metadata, and official upstream documentation (`docs.nextcloud.com`, `github.com/nextcloud/*`).

## 1. Architectural Observations from Local & Upstream Sources

### 1.1 Nextcloud Is a Multi-Client Ecosystem Around Documented HTTP/DAV/OCS Contracts
Inspecting `nextcloud/all-in-one` and the local reference artifacts confirms that Nextcloud separates:
1. **Server Storage & Core Plane (`nextcloud/server` 35.0.3):** PHP `^8.3` server exposing `status.php`, `/index.php/login/v2`, `/ocs/v1.php`, `/ocs/v2.php`, and SabreDAV (`/remote.php/dav`).
2. **File Sync Client (`Nextcloud-35.0.3-x64.msi` / `nextcloud/desktop`):** C++/Qt native sync client using WebDAV + local SQLite sync database rather than direct server database access.
3. **Talk Client (`Nextcloud.Talk-windows-x64.msi` / `Flatpak` / `nextcloud/talk-desktop`):** Separate Electron desktop shell wrapping Talk signaling and calling APIs.
4. **Office Desktop Editors (`Nextcloud-Office-DesktopEditors-latest-*` `9.3.8.0`):** Standalone AGPL-3.0 desktop editor binary (Ascensio/ONLYOFFICE/Euro-Office lineage) packaged by Nextcloud GmbH.

This validates the 6DAiNAS Cloud strategy: build one unified **Angular + NestJS + Provider Abstraction** core first, integrate via Nextcloud's public HTTP/OCS/WebDAV contracts, and defer native desktop sync (Tauri 2 + Rust + SQLite journal) and mobile wrappers (Capacitor) to M04 and M05 while keeping shared contracts consistent.

### 1.2 Directly Observed Nextcloud 35.0.3 Protocol Endpoints (from `latest.zip`)

| Protocol / Flow | Exact Endpoint & Verb | Key Observed Behavior (`latest.zip`) |
|---|---|---|
| Server Health & Discovery | `GET /status.php` | Returns JSON (`installed`, `maintenance`, `needsDbUpgrade`, `version`, `versionstring`, `edition`, `productname`, `extendedSupport`) with `Content-Type: application/json` (`nextcloud/status.php`). |
| Login Flow v2 Init | `POST /index.php/login/v2` | Public route (`#[NoCSRFRequired]`, `#[PublicPage]`). Reads `User-Agent` header and returns `{ poll: { token, endpoint }, login }` (`ClientFlowLoginV2Controller::init()`). |
| Login Flow v2 Landing | `GET /login/v2/flow/{token}` | Browser page where the user authenticates (including MFA where configured) and authorizes an App Password (`ClientFlowLoginV2Controller::landing()`). |
| Login Flow v2 Poll | `POST /index.php/login/v2/poll` | Public route expecting `token`; returns HTTP `404` while pending or expired, and HTTP `200` JSON `{ server, loginName, appPassword }` once granted (`ClientFlowLoginV2Controller::poll()`). |
| OCS API Envelope | `GET /ocs/v2.php/...` or `/ocs/v1.php/...` | Requires header `OCS-APIRequest: true`; supports `?format=json` (`nextcloud/ocs/v1.php`, `v2.php`). |
| Capabilities Discovery | `GET /ocs/v2.php/cloud/capabilities?format=json` | Exposes `core.pollinterval`, `core.webdav-root`, `core.reference-api`, `core.mod-rewrite-working`, `core.user`, `core.can-create-app-token`, plus per-app capability blocks (`CoreCapabilities.php`, `core/AppInfo/Capabilities.php`). |
| User Profile | `GET /ocs/v2.php/cloud/user?format=json` | Exposes authenticated user UID, display name, email, quota, and groups (`apps/provisioning_api/appinfo/routes.php`, `UsersController.php`). |
| App Password Lifecycle | `GET /ocs/v2.php/core/getapppassword`, `DELETE /ocs/v2.php/core/apppassword`, `POST /ocs/v2.php/core/apppassword/rotate` | Exchanges password-authenticated session for a 72-character App Password, deletes/invalidates the active token by ID, or rotates it (`AppPasswordController.php`). |
| WebDAV Files & Metadata | `PROPFIND /remote.php/dav/files/{user}/{path}` | SabreDAV `FilesPlugin` exposes `{DAV:}displayname`, `{DAV:}getcontenttype`, `{DAV:}getlastmodified`, `{DAV:}getetag`, `{DAV:}resourcetype`, `{http://owncloud.org/ns}id`, `{http://owncloud.org/ns}fileid`, `{http://owncloud.org/ns}size`, `{http://owncloud.org/ns}permissions`, `{http://owncloud.org/ns}owner-id`, `{http://owncloud.org/ns}owner-display-name`, `{http://nextcloud.org/ns}has-preview`, `{http://owncloud.org/ns}checksums` (`FilesPlugin.php`). |

### 1.3 User Workflows & Screen Hierarchy Model
Across Nextcloud Server (`files`, `dashboard`, `settings`, `firstrunwizard`) and Nextcloud Desktop (`nextcloud/desktop`):
1. **Onboarding / Connection:** Server URL entry -> TLS/Reachability/Status check -> Browser Login Flow v2 (or app-password authentication) -> Capability discovery.
2. **Workspace Shell:** Persistent left/collapsible navigation rail (Dashboard, Files, Future/Roadmap modules clearly labeled, Diagnostics, Settings) + Top utility bar (breadcrumb/search context, refresh, theme toggle, user account menu).
3. **Files Explorer:** Breadcrumb trail -> Directory/file table & responsive cards -> Right-hand (or slide-over on tablet/mobile) File Details Inspector showing metadata (`fileId`, `size`, `etag`, `permissions`, `owner`, `lastModified`, MIME type).
4. **Honest Boundaries in M01:** Read-only browsing (`PROPFIND`), navigation, refresh, connection diagnostics, and session termination/token revocation. Write operations (upload, delete, rename, move, share) are strictly deferred to M03 and never faked in UI.

## 2. Reference Evidence Matrix

| Area / Claim | Classification | Evidence Source |
|---|---|---|
| Nextcloud Server 35.0.3 requires PHP `^8.3` and bundles 58 apps under AGPL-3.0 | **Directly observed behavior** | `latest.zip` -> `nextcloud/composer.json`, `version.php`, `COPYING`, `apps/*` |
| `status.php` returns JSON with `installed`, `maintenance`, `needsDbUpgrade`, `version`, `versionstring`, `productname` | **Directly observed behavior** | `latest.zip` -> `nextcloud/status.php` |
| Login Flow v2 uses `POST /login/v2`, `GET /login/v2/flow/{token}`, `POST /login/v2/poll` (404 pending -> 200 credentials) | **Directly observed behavior** | `latest.zip` -> `nextcloud/core/Controller/ClientFlowLoginV2Controller.php` |
| App password deletion uses `DELETE /ocs/v2.php/core/apppassword` (`AppPasswordController::deleteAppPassword`) | **Directly observed behavior** | `latest.zip` -> `nextcloud/core/Controller/AppPasswordController.php` |
| WebDAV file listing returns SabreDAV properties (`oc:id`, `oc:size`, `oc:permissions`, `oc:owner-id`, `nc:has-preview`, `d:getetag`) | **Directly observed behavior** | `latest.zip` -> `nextcloud/apps/dav/lib/Connector/Sabre/FilesPlugin.php` |
| Nextcloud Talk Desktop Linux Flatpak uses Electron (`org.electronjs.Electron2.BaseApp`) | **Directly observed behavior** | Header metadata of `Nextcloud.Talk-linux-x64.flatpak` |
| Nextcloud Office Desktop Editors `9.3.8.0` is AGPL-3.0 derived from Ascensio/Euro-Office | **Directly observed behavior** | PE VersionInfo of `Nextcloud-Office-DesktopEditors-latest-windows-x64.exe` & `.deb` control file |
| Nextcloud AIO combines Nextcloud + PostgreSQL + Redis + Notify Push + optional Collabora/Talk/BorgBackup | **Documented upstream behavior** | `nextcloud/all-in-one` `README.md` via GitHub API |
| WebDAV chunked uploads, versioning, and trashbin endpoints (`PUT`/`MOVE`/`DELETE`) | **Documented upstream behavior** | `docs.nextcloud.com/server/latest/developer_manual/client_apis/WebDAV/` |
| Desktop client uses SQLite sync journal + local filesystem watcher for bidirectional sync | **Inferred behavior** (from `nextcloud/desktop` README/architecture docs; local MSI not executed) | `nextcloud/desktop` docs + user project notes |
| Live configuration, installed apps, and MFA policy of `https://globalconnect.6dainas.cloud/` | **Unverified behavior** | Not probed to uphold Section 7 production isolation rules |
| Reference videos, reference screenshots, and Android APK internal screens/flows | **Unsupported / Unavailable locally** | Zero video, screenshot, or `.apk` files exist in `Z:\NextCloud (REA)\reference` |
