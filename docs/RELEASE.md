# Release Readiness — 6DAiNAS Cloud `v0.1.0` (Milestone 01 / 01.1)

**Current Status:** **DO NOT TAG PRODUCTION RELEASE OR START MILESTONE 02 YET** (`MILESTONE 02 NOT APPROVED` under Section 11 mandatory acceptance gate until repository owner `pmpksamy` resolves `BLK-01`).

## Pre-Release Checklist
- [x] Reference inventory, license audit & invalid Craft Anything target documentation completed cleanly (`docs/REFERENCE-TARGET-CORRECTION.md`)
- [x] Master architecture, 10 ADRs, and M01–M12 roadmap documented
- [x] Monorepo installs cleanly via `npm ci --ignore-scripts` on local NVMe (`25,187 ms`, exit 0; `package-lock.json` pinned)
- [x] Web (`apps/web` Angular 22.3.0 PWA) & API (`apps/api` NestJS 12.6.3) build cleanly
- [x] Local automated suites (`unit` 7/7, `security` 8/8, `integration` 5/5, `rust` 4/4, `e2e` 2/2 = **26/26 PASS**) & live Docker staging suite (`tests/live` = **5/5 PASS**; **31/31 total**) pass
- [x] Independent Claude Code QA M01 Passes 1–3 completed (`task-393`, `task-449`, `task-589`, all fixed); M01.1 delta audit (`task-890`) blocked by external Claude quota reset (`Dec 4, 1:30am IST`), reproducible handoff documented (`docs/MILESTONE-01-CLAUDE-HANDOFF.md`)
- [x] Live Docker Compose staging run on `10.0.0.2` with PostgreSQL `17.12-alpine` + `nextcloud:30.0-apache` (`30.0.17.2`) verified (all 4 containers healthy; `nextcloud-aio-*` & `globalconnect.6dainas.cloud` untouched)
- [ ] Push branch `milestone/01-foundation`, configure GitHub Project #2 & milestones, and open/approve PR on `pmpksamy/NextCloud-REA` (Blocked: `BLK-01` — `gh` CLI authenticated as `iampmpksamy` read-only)
