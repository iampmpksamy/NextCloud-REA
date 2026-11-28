# Milestone 01 Test Report — 6DAiNAS Cloud (`v0.1.0`)

**Test Date:** 2026-11-28
**Branch:** `milestone/01-foundation`
**Build Environment:** Windows x64, Node `v26.13.0`, npm `11.20.0`, Rust `1.99.1`, Microsoft Edge `159.0.4402.13` (headless Playwright)

## 1. Automated Verification Matrix

| Check / Category | Command / Evidence | Result | Count / Details |
|---|---|---|---|
| Clean dependency installation | `npm install --no-audit --no-fund` | **PASS** | 570 packages installed cleanly, `package-lock.json` pinned |
| Packages, API & Angular prod build | `npm run build` (`task-603`) | **PASS** | Exit 0; Angular `apps/web` initial `323.33 kB` + 10 lazy chunks copied to `dist/` |
| TypeScript strict type checking | `npm run typecheck` (`task-603`) | **PASS** | Exit 0 across 7 projects (`design-tokens`, `shared-types`, `cloud-sdk`, `nextcloud-provider`, `ui`, `apps/api`, `apps/web`) |
| ESLint static checks | `npm run lint` (`task-603`) | **PASS** | Exit 0 (0 errors, 0 warnings) |
| Unit tests | `npm run test:unit` (`task-603`) | **PASS** | 6/6 tests passed (WebDAV paths, XML parser, malformed dates/hrefs, redaction, AI schema, tokens) |
| Security & SSRF tests | `npm run test:security` (`task-603`) | **PASS** | 8/8 tests passed (special IPv4/IPv6 ranges incl. `::ffff:0:a.b.c.d`, DNS rebinding, `ALLOW_PRIVATE_LAN_SERVERS=false` enforcement, cross-origin redirect auth block, trickle timeout, self-signed TLS fail-closed, prod/staging key validation, Postgres fail-closed, 2-user file/pref/diagnostics isolation & redaction) |
| API contract & Nextcloud fixture integration | `npm run test:integration` (`task-603`) | **PASS** | 5/5 tests passed against local real HTTP Nextcloud 35.0.3 protocol fixture (discovery, Login Flow v2 poll/grant + cross-origin server hijack rejection, WebDAV folder navigation & details, WebDAV 500 session rejection, App Password revocation on logout, distinct `loginName` vs `userId`, invalid creds 401, repeated query param 400) |
| Rust `sync-contracts` unit tests | `npm run test:rust` (`task-603`) | **PASS** | 4/4 tests passed (SQLite WAL journal DDL, path normalization, Windows reserved-name rejection, conflict filename generation) |
| Playwright E2E & responsive viewports | `npm run test:e2e` (`task-603`) | **PASS** | 2/2 tests passed against compiled Angular `dist/` + live NestJS API (`1920x1080`, `1366x768`, `768x1024`, `390x844` zero horizontal overflow, visible `contentinfo` footer, unclipped/non-overlapping mobile header in both unauthenticated and authenticated states, full Welcome -> Connect -> Status -> Auth -> Files -> Details -> Dashboard -> Diagnostics -> Dark theme -> Keyboard Tab -> Logout) |
| Docker Compose live container startup & live staging Nextcloud | `docker compose up` | **BLOCKED** | Docker daemon not available/running on host (`docker` missing on Windows PATH; WSL `nod` daemon stopped) |
| Real PostgreSQL database integration | `DATABASE_URL` live PG | **NOT TESTED** | No local `psql`/PostgreSQL daemon running; fail-closed unreachable Postgres behavior tested and passing |
| Live production Nextcloud (`globalconnect.6dainas.cloud`) | Manual opt-in only | **NOT TESTED** | Intentionally not probed in CI/agent run per Section 7 production isolation policy |
| Native Desktop (Windows/Linux/macOS) & Mobile (Android/iOS/iPad) | M04 / M05 targets | **NOT TESTED / DEFERRED** | Deferred to Milestones 04 & 05 (`crates/sync-contracts` unit tests only in M01) |

## 2. Independent Claude Code QA Summary
- Initial read-only Claude Code audit (`task-393`) surfaced 11 defects (#1–#11); Pass 2 (`task-449`) confirmed all 11 code fixes and added 4 follow-up hardening & regression-test items (`task-467`).
- Pass 3 (`task-589`) audited the mobile header & footer landmark changes (`PASS`), surfacing 3 follow-up items (bounded status badge width for long display names, real scrollWidth/bounding-box E2E header assertions, and adding `packages/ui` to root `npm run typecheck`), all fixed and verified in `task-603` (**25/25** automated tests + 7-project typecheck passing).
