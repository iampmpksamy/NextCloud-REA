# Milestone 01.1 Execution Report — Recovery, Live Integration & Acceptance Audit

## 1. Starting State & Recovery Verification
- Preserved existing `Z:\NextCloud (REA)\app` repository on branch `milestone/01-foundation` without recreating or overwriting existing architecture, docs, UI, or branding.
- Verified actual pre-recovery HEAD commit was **`fb1a90f`** (`fix(ui): fix mobile topbar layout, bound status badge, and add contentinfo footer (#16, #17, #18)`), ahead of previously noted `99d40f6`.

## 2. Summary of Technical Changes Delivered in Milestone 01.1
1. **Resilience & Protocol Fixes:**
   - Hardened `apps/api/src/database/metadata-store.service.ts` (`pool.on('error')`, SQLSTATE/network error mapping to `503 DATABASE_UNAVAILABLE`, mutex reconnect, live `SELECT 1` readiness probe in `SystemController.health`).
   - Added SQL `CHECK` constraints and query indexes to `infrastructure/docker/postgres/init.sql` and runtime DDL.
   - Added `parseJsonSafe()` in `packages/nextcloud-provider/src/nextcloud-provider.ts` so malformed/HTML upstream proxy payloads throw structured `502 UPSTREAM_ERROR`.
   - Synced Postgres user preferences on Login Flow v2 completion (`packages/shared-types/src/schemas.ts`, `apps/api/src/modules/auth/auth.module.ts`, `apps/web/src/app/core/cloud-state.service.ts`).
2. **Container & Repository Hygiene:**
   - Added `.dockerignore` and `.gitattributes` (enforcing LF on shell/SQL/TS files).
   - Parameterized host loopback ports (`STAGING_NEXTCLOUD_PORT`, `STAGING_API_PORT`, `STAGING_WEB_PORT`) and trusted domains in `docker-compose.yml` to isolate from Home Lab workloads (`nextcloud-aio`, `bentopdf`, `bigdealify`), added `infrastructure/docker/docker-compose.test-ports.yml` for loopback-only live Postgres tests, aligned Dockerfiles on cached `node:22-bookworm-slim` + `nginx:1.27-alpine`, and expanded `provision-fixtures.sh` with multi-level fixtures for `testuser_a` and `testuser_b`.
   - Added `gh project link` in `scripts/github-init.ps1`.
3. **Live Staging Integration Suite:**
   - Added `tests/live/live-staging.test.ts` + `npm run test:live` script verifying real PostgreSQL, real Nextcloud `30.0.17` Login Flow v2 browser approval, WebDAV `PROPFIND` navigation, 2-user isolation, upstream revocation, Postgres stop/restart recovery, live Web container UI across 4 viewports, and live Nextcloud 30 UI parity check.

## 3. Infrastructure & Environment Outcomes
- **`BLK-02` (Docker Staging) — RESOLVED:** Deployed isolated stack `dainas-m01-staging` on user's Ubuntu 24.04.5 Home Lab (`10.0.0.2`), confirmed healthy across all 4 containers without affecting any running Home Lab services or `nextcloud-aio`.
- **`BLK-01` (GitHub Owner Write Access) — OPEN BLOCKER:** Verified on both Windows and `10.0.0.2` that `gh` remains authenticated as `iampmpksamy` (`pull: true, push: false, admin: false`; Project #2 unresolved).
- **SMB Clean-Install Verification:** Documented why `Z:` (`\\10.0.0.2\Developer-FastSSD`) restricts symlinks; verified `npm ci --ignore-scripts` clean exit `0` both in ephemeral Windows NVMe (`25.19s`) and inside Linux Docker builds while preserving `Z:\NextCloud (REA)\app\package-lock.json`.

## 4. Verification Totals
- Build (`npm run build`), 7-project `npm run typecheck`, `npm run lint`: **PASS**
- Local automated tests (`npm test` + `npm run test:e2e`): **26/26 PASS**
- Live Docker Home Lab tests (`npm run test:live`): **5/5 PASS**
- **Combined Verified Total:** **31/31 PASS** (plus Independent Claude Code QA — see `docs/MILESTONE-01-FINAL-STATUS.md` and `docs/MILESTONE-01-INDEPENDENT-QA.md`).
