# Development Log — 6DAiNAS Cloud Milestone 01

**Branch:** `milestone/01-foundation`
**Build Root:** `Z:\NextCloud (REA)\app` (preserving `Z:\NextCloud (REA)\reference`, `capture/`, `investigation.cany/`, and `craft.json` untouched as read-only evidence).

## Chronological Engineering Summary

1. **Phase A — Discovery & Reference Engineering:**
   - Audited local toolchain (`Git 2.56.0`, `gh` logged in as `iampmpksamy` read-only on `pmpksamy/NextCloud-REA`, `Node v26.13.0`, `npm 11.20.0`, `pnpm 10.33.2`, `rustc/cargo 1.99.1`, `MSVC 14.51`, `Edge WebView2 159.0`, `Android SDK android-37.0`, `Claude Code 2.1.330`; Docker daemon unavailable on host).
   - Inspected `Z:\NextCloud (REA)\reference` without executing binaries: computed SHA-256 hashes, extracted `Nextcloud 35.0.3` protocol contracts from `latest.zip` (`status.php`, `ClientFlowLoginV2Controller.php`, `AppPasswordController.php`, `CoreCapabilities.php`, `FilesPlugin.php`), verified Authenticode certs on Windows `.msi`/`.exe`, and checked `.deb`/`.pkg`/`.flatpak` metadata. Recorded absence of videos, screenshots, and `.apk` files locally.
   - Retrieved upstream repository metadata & licenses via GitHub API (`AGPL-3.0`, `GPL-2.0`, `GPL-3.0`, `Apache-2.0`).

2. **Phase B — Architecture & Roadmap:**
   - Authored M01–M12 `MASTER-ROADMAP.md`, system/backend/API/security/sync/AI/platform architecture specs, `MILESTONE-01-PLAN.md`, and 10 ADRs (`docs/adr/ADR-001`..`ADR-010`).

3. **Phase C–D — Repository, SMB Packaging Resolution & Contracts:**
   - Tested `pnpm` on `Z:\` (`\\10.0.0.2\Developer-FastSSD`); SMB share rejected both directory symlinks (`EPERM`) and NTFS junctions (`UNKNOWN`), and `pnpm` hoisted bin-linking hit `Invalid Version`.
   - Switched cleanly to pinned `npm` (`package-lock.json`, 570 packages installed) with pure-JS recursive `scripts/link-internal-packages.mjs` (`copyFileSync`) avoiding `fs.cpSync` (`-1073740791` SMB crash) and avoiding all symlinks.
   - Built `packages/design-tokens`, `packages/shared-types`, `packages/cloud-sdk`, `packages/nextcloud-provider`, `packages/ui`, `apps/api` (NestJS 12.6.3), `apps/web` (Angular 22.3.0 PWA), and `crates/sync-contracts` (Rust).

4. **Phase E–G — UI/UX, Nextcloud Integration & Docker Compose:**
   - Built all 10 functional Milestone 01 screens with Light/Dark/System themes, Neon-Blue tokens, accessible keyboard navigation, and responsive Mobile/Tablet/Laptop/Desktop layouts.
   - Authored `docker-compose.yml` + `infrastructure/docker/` (PostgreSQL internal-only, isolated Nextcloud 30 staging fixture, API, Web Nginx).

5. **Phase H — Verification & Independent Claude Code QA Remediation:**
   - Ran initial build, lint, unit, security, integration, Rust, and Playwright E2E suites. Caught and fixed IP-literal TLS `servername` validation error in `safe-http.ts`.
   - Executed independent read-only Claude Code QA pass (`task-393`), which surfaced 11 real defects (including `ALLOW_PRIVATE_LAN_SERVERS=false` client bypass, cross-user diagnostics leakage, cross-origin redirect `Authorization` forwarding, Postgres silent fallback, weak prod key handling, distinct `loginName` vs `userId`, and special IPv4/IPv6 SSRF ranges).
   - Resolved all 11 defects and added regression tests for every defect (`24/24` passing tests in `task-427`).
   - Completed QA Pass 2 (`task-449`) and Pass 3 (`task-589`) responsive header/landmark checks, resolving all follow-ups cleanly (`25/25` passing in `task-603`, commit `fb1a90f`).

6. **Milestone 01.1 — Recovery, Live Integration & Foundation Acceptance:**
   - Verified pre-recovery Git HEAD (`fb1a90f` on `milestone/01-foundation`, 141 tracked files, zero leaked secrets) and preserved existing angular/nestjs/postgres/rust codebase without recreating from scratch.
   - Inspected Craft Anything `0.6.1` CLI/MCP and documented the invalid `https://github.com/pmpksamy/NextCloud-REA` visual target (`47%` check invalid) in `docs/REFERENCE-TARGET-CORRECTION.md`, while linking official local reference archive `latest.zip` via `core_target_open` + `core_brief_write`.
   - Re-verified `BLK-01` (`gh` logged in as read-only `iampmpksamy`), updated `scripts/github-init.ps1` with `gh project link`, and resolved `BLK-02` by deploying isolated Compose stack `dainas-m01-staging` on Ubuntu Home Lab `10.0.0.2` (`18080`/`13000`/`14200`/`15432`) with zero impact on live `nextcloud-aio-*` or `globalconnect.6dainas.cloud`.
   - Hardened `apps/api` PostgreSQL runtime (`pool.on('error', ...)` preventing process crash during DB restart, mutex pool initialization, async `SELECT 1` `/api/v1/health`, SQL `CHECK` constraints & indexes), Nextcloud JSON error parsing (`parseJsonSafe`), Login Flow preference sync, `.dockerignore`, and `.gitattributes` LF rules.
   - Executed clean NVMe `npm ci --ignore-scripts`, live Nextcloud `30.0.17.2` + PostgreSQL `17.12-alpine` staging verification (`tests/live`: **5/5 PASS**, 17 Nextcloud checks + 10 PostgreSQL checks), full local build/typecheck/lint/unit/security/integration/Rust/Playwright E2E (**26/26 PASS**, total **31/31 PASS**), and final independent Claude Code QA audit.
