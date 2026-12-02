# Milestone 01.1 Test Report — 6DAiNAS Cloud (`v0.1.0`)

**Execution Date:** `2026-12-02`
**Development Host:** Windows `x64` (`Node v26.13.0`, `npm 11.20.0`, `Rust 1.99.1`, `Microsoft Edge 159.0.4402.13`)
**Staging Container Host:** `10.0.0.2` (`6DAiNAS-ASUS-Server`, Ubuntu 24.04.5 LTS, `Docker 29.10.0`, `Docker Compose v5.8.0`)

## 1. Automated & Live Verification Matrix (`31/31 PASS`)

| Suite / Check | Command | Environment | Result | Count / Scope |
|---|---|---|---|---|
| Clean install (Local SSD NVMe check) | `npm ci --ignore-scripts --no-audit --no-fund` | `%TEMP%\dainas-clean-ci-verify` (deleted after) | **PASS** | Exit `0` (`25.19s`, 570 pinned packages) |
| Clean install (Linux Docker containers) | `RUN npm ci --ignore-scripts` | `node:22-bookworm-slim` (`api` & `web` Dockerfiles) | **PASS** | Exit `0` |
| Monorepo production build | `npm run build` (`task-815`) | `Z:\NextCloud (REA)\app` -> `dist/` | **PASS** | Exit `0` (`packages` + `api` + `web` `323.47 kB`) |
| TypeScript strict type checking | `npm run typecheck` (`task-815`) | All **7** TS projects (incl. `@dainas/ui`) | **PASS** | Exit `0` |
| Static lint checks | `npm run lint` (`task-815`) | ESLint (`apps/*/src`, `packages/*/src`, `tests/`) | **PASS** | Exit `0` (`0` errors, `0` warnings) |
| Unit tests | `npm run test:unit` (`task-815`) | Vitest | **PASS** | **7/7 PASS** (incl. non-JSON upstream `502` test) |
| Security & SSRF tests | `npm run test:security` (`task-815`) | Vitest + NestJS + TLS fixtures | **PASS** | **8/8 PASS** |
| Fixture integration tests | `npm run test:integration` (`task-815`) | Local HTTP Nextcloud protocol fixture | **PASS** | **5/5 PASS** |
| Rust synchronization contracts | `npm run test:rust` (`task-815`) | `cargo test` (`crates/sync-contracts`) | **PASS** | **4/4 PASS** |
| Playwright offline E2E & viewports | `npm run test:e2e` (`task-815`) | Compiled `dist/` + headless Edge (`1920`, `1366`, `768`, `390`) | **PASS** | **2/2 PASS** |
| **Live Docker Staging Integration & UI Parity** | `npm run test:live` (`task-811`) | Live `10.0.0.2` Docker Compose (`postgres:17-alpine`, `nextcloud:30.0.17`, `api`, `web`) | **PASS** | **5/5 PASS** (0 errors, DB constraints, Login Flow v2 browser approval, WebDAV nav, 2-user isolation, App Password revocation, live Postgres restart recovery, live Web UI + real Nextcloud `30.0.17` UI parity check) |
| Live production Nextcloud (`globalconnect.6dainas.cloud`) | Manual user-controlled opt-in only | Production isolation policy | **NOT TESTED** | Intentionally excluded per Section 7 |
| Native Desktop / Mobile binaries (`Tauri` / `Capacitor`) | Deferred to M04 / M05 | Platform roadmap | **NOT TESTED / DEFERRED** | Contract tests only in M01 |

## 2. Summary Total
- **Local Automated Suites:** `26/26 PASS`
- **Live Docker Staging Suites (`tests/live`):** `5/5 PASS`
- **Combined Passing Automated Tests:** **`31/31 PASS`** (zero skipped tests, zero mocked live APIs)
