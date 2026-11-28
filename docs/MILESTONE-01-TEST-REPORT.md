# Milestone 01 Test Report — 6DAiNAS Cloud (`v0.1.0`)

**Test Date:** 2026-11-28
**Branch:** `milestone/01-foundation`
**Build Environment:** Windows x64, Node `v26.13.0`, npm `11.20.0`, Rust `1.99.1`, Microsoft Edge `159.0.4402.13` (headless Playwright)

## 1. Automated Verification Matrix

| Check / Category | Command / Evidence | Result | Count / Details |
|---|---|---|---|
| Clean dependency installation | `npm install --no-audit --no-fund` | **PASS** | 570 packages installed cleanly, `package-lock.json` pinned |
| Packages, API & Angular prod build | `npm run build` (`task-427`) | **PASS** | Exit 0; Angular `apps/web` initial `321.65 kB` + 10 lazy chunks copied to `dist/` |
| TypeScript strict type checking | `npm run typecheck` (`task-427`) | **PASS** | Exit 0 across 6 projects (`design-tokens`, `shared-types`, `cloud-sdk`, `nextcloud-provider`, `apps/api`, `apps/web`) |
| ESLint static checks | `npm run lint` (`task-427`) | **PASS** | Exit 0 (0 errors, 0 warnings) |
| Unit tests | `npm run test:unit` (`task-427`) | **PASS** | 6/6 tests passed (WebDAV paths, XML parser, malformed dates/hrefs, redaction, AI schema, tokens) |
| Security & SSRF tests | `npm run test:security` (`task-427`) | **PASS** | 8/8 tests passed (special IPv4/IPv6 ranges, DNS rebinding, `ALLOW_PRIVATE_LAN_SERVERS=false` enforcement, cross-origin redirect auth block, trickle timeout, self-signed TLS fail-closed, prod key validation, Postgres fail-closed, 2-user file/pref/diagnostics isolation & redaction) |
| API contract & Nextcloud fixture integration | `npm run test:integration` (`task-427`) | **PASS** | 4/4 tests passed against local real HTTP Nextcloud 35.0.3 protocol fixture (discovery, Login Flow v2 poll/grant, WebDAV folder navigation & details, App Password revocation on logout, distinct `loginName` vs `userId`, invalid creds 401, repeated query param 400) |
| Rust `sync-contracts` unit tests | `npm run test:rust` (`task-427`) | **PASS** | 4/4 tests passed (SQLite WAL journal DDL, path normalization, Windows reserved-name rejection, conflict filename generation) |
| Playwright E2E & responsive viewports | `npm run test:e2e` (`task-427`) | **PASS** | 2/2 tests passed against compiled Angular `dist/` + live NestJS API (`1920x1080`, `1366x768`, `768x1024`, `390x844` zero horizontal overflow, full Welcome -> Connect -> Status -> Auth -> Files -> Details -> Dashboard -> Diagnostics -> Dark theme -> Keyboard Tab -> Logout) |
| Docker Compose live container startup & live staging Nextcloud | `docker compose up` | **BLOCKED** | Docker daemon not available/running on host (`docker` missing on Windows PATH; WSL `nod` daemon stopped) |
| Real PostgreSQL database integration | `DATABASE_URL` live PG | **NOT TESTED** | No local `psql`/PostgreSQL daemon running; fail-closed unreachable Postgres behavior tested and passing |
| Live production Nextcloud (`globalconnect.6dainas.cloud`) | Manual opt-in only | **NOT TESTED** | Intentionally not probed in CI/agent run per Section 7 production isolation policy |
| Native Desktop (Windows/Linux/macOS) & Mobile (Android/iOS/iPad) | M04 / M05 targets | **NOT TESTED / DEFERRED** | Deferred to Milestones 04 & 05 (`crates/sync-contracts` unit tests only in M01) |

## 2. Independent Claude Code QA Summary
- Initial read-only Claude Code audit (`task-393`) surfaced 11 defects (#1–#11) across SSRF LAN override, diagnostics isolation, redirect auth header stripping, Postgres fallback, production session keys, distinct `loginName` vs `userId`, WebDAV verification, Login Flow origin match, special IP ranges, malformed input handling, and trickle timeouts.
- All 11 defects were remediated and covered by automated regression tests (`task-427`, 24/24 tests passing). A second read-only verification pass with Claude Code follows documentation & Git initialization.
