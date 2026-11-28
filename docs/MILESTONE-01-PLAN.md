# Milestone 01 Execution Plan — Foundation & Reference Engineering

**Target Release:** `v0.1.0`
**Branch:** `milestone/01-foundation`
**Tracking Epic:** `#1` (`[M01][TASK] Foundation and reference audit`)
**Child Issues:** `#13` through `#19`

## 1. Issue Mapping & Delivery Plan

| GitHub Issue | Title | Phase Mapping | Deliverables & Acceptance Evidence |
|---|---|---|---|
| `#13` | `[M01.01][TASK] Reference inventory and license audit` | Phase A | `REFERENCE-INVENTORY.md`, `REFERENCE-ANALYSIS.md`, `FEATURE-PARITY.md`, `ENVIRONMENT-AUDIT.md`, `LICENSE-AUDIT.md` |
| `#14` | `[M01.02][TASK] Architecture and protocol contracts` | Phase B | `MASTER-ROADMAP.md`, `ARCHITECTURE.md`, `BACKEND-ARCHITECTURE.md`, `API-CONTRACTS.md`, `SECURITY-ARCHITECTURE.md`, `SYNC-ARCHITECTURE.md`, `AI-ARCHITECTURE.md`, `PLATFORM-COMPATIBILITY.md`, 10 ADRs, `packages/shared-types`, `crates/sync-contracts` |
| `#15` | `[M01.03][TASK] Monorepo and CI` | Phase C–D | `pnpm` workspace, `apps/web`, `apps/api`, `packages/*`, `.github/workflows/ci.yml`, templates, `scripts/github-init.*`, pinned dependencies & lockfile |
| `#16` | `[M01.04][TASK] Design system and adaptive shell` | Phase E | `packages/design-tokens`, `packages/ui`, Angular 10 functional screens, light/dark/system themes, accessible keyboard nav, Desktop/Laptop/Tablet/Mobile responsive layout |
| `#17` | `[M01.05][TASK] Nextcloud connection and read-only files` | Phase F | `packages/nextcloud-provider`, `packages/cloud-sdk`, `apps/api` discovery/LoginFlow v2/credentials/logout/WebDAV `PROPFIND`, genuine end-to-end file & folder exploration |
| `#18` | `[M01.06][TASK] Staging and security test harness` | Phase G–H | `docker-compose.yml`, `infrastructure/docker/`, SSRF tests, TLS fail-closed tests, credential redaction tests, two-user isolation tests, integration fixture tests |
| `#19` | `[M01.07][TASK] Independent Claude QA and evidence` | Phase H | `MILESTONE-01-TEST-REPORT.md`, `MILESTONE-01-EXECUTION-REPORT.md`, `MILESTONE-01-CLAUDE-HANDOFF.md`, `DEVELOPMENT-LOG.md`, `BUILD-ACTIVITY.log`, `KNOWN-ISSUES.md`, `RELEASE.md` |

## 2. Strict Acceptance Gate Criteria
Milestone 01 is marked **COMPLETE** only if all mandatory web/API/security/test gates pass cleanly with reproducible evidence and independent Claude Code QA; any missing prerequisite (such as Docker engine or GitHub `pmpksamy` credentials) must be explicitly evaluated against the acceptance gate without fabricating passes.
