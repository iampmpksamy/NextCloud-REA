# Environment Audit — 6DAiNAS Cloud Milestone 01

**Audit Date:** 2026-11-28
**Host OS:** Windows (`x64`, PowerShell)
**Workspace Path:** `Z:\NextCloud (REA)` (SMB network share `\\10.0.0.2\Developer-FastSSD`)

## 1. Local Toolchain Inventory

| Tool / Component | Status | Observed Version / Path | Notes & Impact |
|---|---|---|---|
| Git | **Available** | `git version 2.56.0.windows.4` | Repository initialized inside `Z:\NextCloud (REA)\app` with remote `origin -> https://github.com/pmpksamy/NextCloud-REA.git` and branch `milestone/01-foundation` (preserving `Z:\NextCloud (REA)\reference` outside the Git repo). |
| GitHub CLI (`gh`) | **Available (Account Mismatch)** | `C:\Program Files\GitHub CLI\gh.exe` | Authenticated as **`iampmpksamy`**; `pmpksamy/NextCloud-REA` reports `pull: true, push: false, admin: false`, and Project #2 query fails (`Could not resolve to a ProjectV2 with the number 2`). **Blocker for remote push/milestones/Project #2.** |
| Node.js | **Available** | `v26.13.0` (`x64`) | Supports NestJS 12, Angular 22 build tooling, Vitest, Playwright |
| npm / pnpm | **Available (SMB Symlink Constraint)** | `npm 11.20.0`, `pnpm 10.33.2` | `Z:\` SMB share rejects both directory symlinks (`EPERM`) and NTFS junctions (`UNKNOWN`), blocking `pnpm` isolated stores (`_symlinkAllModules`). Monorepo uses pinned `npm` (`package-lock.json`) + `scripts/link-internal-packages.mjs` directory copy with zero symlinks. |
| Angular CLI (`ng`) | **Missing globally** | `MISSING` globally | Resolved locally inside monorepo (`@angular/cli@22.3.0`, `@angular/build@22.3.0`) via `pnpm` without modifying global settings |
| Rust & Cargo | **Available** | `rustc 1.99.1 (58cf8f9c3 2026-10-13)`, `cargo 1.99.1 (5f94df478 2026-08-27)` | Used to build & unit-test `crates/sync-contracts` |
| Docker / Docker Compose | **Missing / Daemon Unavailable** | `docker` missing on Windows PATH; no Docker Desktop at default path; WSL `Ubuntu` lacks `docker`; WSL `nod-57587d0bd73d` has `Docker version 28.5.1` client but daemon not running (`unix:///var/run/docker.sock`) | **Blocker for live Docker Nextcloud/Postgres container startup on this host.** Compose files, Dockerfiles, and healthchecks are authored and validated statically; integration tests use an isolated local Nextcloud protocol test server. |
| PostgreSQL (`psql`) / Redis | **Missing locally** | Not installed on Windows PATH or WSL `Ubuntu` | Metadata store supports PostgreSQL (`pg`) in production/Docker and an explicitly isolated SQL/memory test adapter when PostgreSQL is absent in CI/dev |
| Windows Native Build Tools | **Available** | Visual Studio Community 2026 (`MSVC 14.51.36231` `cl.exe` x64/x86/arm64) + Edge WebView2 (`159.0.4402.13`) | Sufficient for future M04 Tauri 2 Windows builds |
| Java & Android SDK | **Partial** | Java 20 (`20+36-2344`), `adb` present, Android SDK `platforms\android-37.0`, `build-tools\36.0.0` | Android Studio/Gradle wrapper not generated in M01 (deferred to M05) |
| Linux / macOS Build Environments | **Partial / Unavailable** | WSL2 `Ubuntu` 24.04 available for Linux checks; **no macOS / Xcode host available** | iOS/iPadOS & macOS builds cannot be compiled or tested locally (`NOT TESTED / PLATFORM UNAVAILABLE`) |
| Browsers (for E2E) | **Available** | Microsoft Edge `159.0.4402.13` & Google Chrome installed | Enables real headless browser Playwright E2E and responsive viewport verification |
| Claude Code CLI | **Available** | `claude 2.1.330` (`~/.claude.json` present, `ANTHROPIC_API_KEY` env false) | Used/invoked in Phase H for independent QA check (with fallback handoff documentation if API auth is absent) |

## 2. Recorded Blockers Requiring User / Environment Action

1. **GitHub Authentication & Permissions (`BLOCKER` for Phase C remote execution):**
   `gh auth status` is logged in as `iampmpksamy` instead of `pmpksamy` (owner of `pmpksamy/NextCloud-REA` and Project #2). Re-authenticate via `gh auth login` as `pmpksamy` (with `repo`, `project`, `read:org` scopes) and run `scripts/github-init.ps1`.
2. **Docker Engine Availability (`BLOCKER` for live Docker Compose startup):**
   Install/start Docker Desktop on Windows (or start the Docker daemon in WSL2) before running `docker compose up -d --build`.
3. **Apple Ecosystem (`BLOCKER` for M05 iOS/iPadOS/macOS):**
   Windows host cannot run Xcode or iOS simulators; requires macOS CI or Apple hardware in M05.
4. **SMB Drive Considerations (`Z:\`):**
   `Z:` is mapped to `\\10.0.0.2\Developer-FastSSD`. Concurrent multi-agent edits on the same tree must be avoided; build caches and `node_modules` should ideally be kept on local NVMe in heavy future milestones.
