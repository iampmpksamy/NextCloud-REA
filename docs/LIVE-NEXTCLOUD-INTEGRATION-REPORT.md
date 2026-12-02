# Live Nextcloud Integration Report — Milestone 01.1

**Staging Host:** `6DAiNAS-ASUS-Server` (`10.0.0.2`, Ubuntu 24.04.5 LTS, Docker `29.10.0`, Docker Compose `v5.8.0`)
**Compose Project:** `dainas-m01-staging` (isolated bridge network `dainas-m01-staging_dainas_internal`, isolated volumes `dainas_pg_data` & `nextcloud_staging_data`)
**Production Isolation:** Verified live `nextcloud-aio-*` containers, `nextcloud-aio` network, `nextcloud_aio_*` volumes, host ports (`8080`, `3000`, `5432`), and `https://globalconnect.6dainas.cloud/` remained untouched.

## 1. Deployed Staging Containers & Exact Image Identifiers

| Service / Container | Image / Version | Image ID (`sha256`) | Loopback Binding | Health Status |
|---|---|---|---|---|
| `dainas-m01-staging-nextcloud-staging-1` | `nextcloud:30.0-apache` (`Nextcloud 30.0.17.2`) | `sha256:fb966733647ea03f0446b0c22eac9733c8eb616d37b960caca9d4c3010e14a08` | `127.0.0.1:18080->80/tcp` | **healthy** |
| `dainas-m01-staging-postgres-1` | `postgres:17-alpine` (`17.12-alpine`) | `sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73` | `127.0.0.1:15432->5432/tcp` (test override only) | **healthy** |
| `dainas-m01-staging-api-1` | `dainas-m01-staging-api:latest` (`node:22.23.5-bookworm-slim`) | `sha256:32bb908c1a2c59e349ff90e0bd9c4a4ac93a3a2e2a1e57ec603e19e9bedd3d9f` | `127.0.0.1:13000->3000/tcp` | **healthy** |
| `dainas-m01-staging-web-1` | `dainas-m01-staging-web:latest` (`nginx:1.27.5-alpine`) | `sha256:4abc1c3259c7d0a224714524376d21dcbade475eac766745fe8b74f3cba0cbf1` | `127.0.0.1:14200->80/tcp` | **healthy** |

## 2. Synthetic Users & Fixtures Provisioned
Provisioned via `infrastructure/docker/nextcloud-init/provision-fixtures.sh`:
- `testuser_a` (`Test User Alpha`): `/notes-a.txt`, `/Projects/readme-a.txt`, `/Projects/Architecture/spec-a.md`
- `testuser_b` (`Test User Beta`): `/PrivateB/secret-b.txt`, `/PrivateB/Finance/budget-b.csv`
- Verified via `occ user:list` and live Nextcloud `/status.php`:
  `{"installed":true,"maintenance":false,"needsDbUpgrade":false,"version":"30.0.17.2","versionstring":"30.0.17","edition":"","productname":"Nextcloud","extendedSupport":false}`

## 3. Section 6 Functional Verification Matrix (`npm run test:live`)
All **17** live Nextcloud verification checks executed against real Nextcloud `30.0.17` (`tests/live/live-staging.test.ts` — `5/5 PASS`):

| # | Requirement | Verification Evidence | Result |
|---|---|---|---|
| 1 | Server URL validation | `POST /api/v1/servers/discover` enforces valid scheme & SSRF/LAN policy | **PASS** |
| 2 | Genuine `/status.php` discovery | Returns `Nextcloud` `30.0.17` with `installed: true` | **PASS** |
| 3 | Capability discovery | Returns OCS capabilities (`webdavRoot`, modules) | **PASS** |
| 4 | Login Flow v2 initialization | Real `POST /index.php/login/v2` returns `http://127.0.0.1:18080/login/v2/flow/...` | **PASS** |
| 5 | Browser authentication & grant | Headless browser completed `authpicker.php` -> `/login` -> `grant.php` (`testuser_a`) | **PASS** |
| 6 | Login polling | `POST /api/v1/auth/login-flow/poll` transitioned `pending` -> `authenticated` | **PASS** |
| 7 | App-password handling | Minted OCS app password for `testuser_b` signed in cleanly (`isAppPassword: true`) | **PASS** |
| 8 | Login name vs User ID | Session stores canonical Nextcloud `userId` (`testuser_a`, `testuser_b`) and `loginName` | **PASS** |
| 9 | Encrypted credential storage | Confirmed `cloud_sessions.encrypted_secret` in Postgres does not contain plaintext secret | **PASS** |
| 10 | Real WebDAV `PROPFIND` | Depth `1` and Depth `0` parsed SabreDAV XML cleanly | **PASS** |
| 11 | Folder navigation | Navigated `/` -> `/Projects` -> `/Projects/Architecture` -> `spec-a.md` details | **PASS** |
| 12 | File-list refresh | Live refresh on `/api/v1/files` and UI reload confirmed consistent directory data | **PASS** |
| 13 | User-scoped diagnostics | `GET /api/v1/diagnostics` showed only caller's redacted probe logs (`auth_login_flow_v2` visible to A, hidden from B) | **PASS** |
| 14 | Unauthorized rejection | Invalid password -> `401`; unauthenticated `/files` -> `401` (zero demo fallback) | **PASS** |
| 15 | Two-user data isolation | `testuser_a` sees `Projects`/`notes-a.txt` only; `testuser_b` sees `PrivateB`/`secret-b.txt` only; preferences isolated | **PASS** |
| 16 | Logout & session termination | `POST /api/v1/auth/logout` clears cookie, sets `revoked_at`, subsequent `/api/v1/files` returns `401` | **PASS** |
| 17 | App-password revocation | Direct HTTP check to `/ocs/v2.php/cloud/user` with `testuser_b`'s revoked app password returned `401 Unauthorized` | **PASS** |
