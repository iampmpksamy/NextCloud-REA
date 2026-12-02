# Milestone 01.1 Recovery Plan — 6DAiNAS Cloud (`v0.1.0`)

**Project:** `NextCloud (REA)` / **Product:** `6DAiNAS Cloud`
**Development Root:** `Z:\NextCloud (REA)\app` (Branch: `milestone/01-foundation`, prior HEAD verified at recovery start: `fb1a90f`)
**Recovery Objective:** Preserve the Milestone 01 codebase and history, eliminate `BLK-02` using the reachable Ubuntu Docker Home Lab (`10.0.0.2`), harden PostgreSQL & Nextcloud edge cases, execute genuine live integration and browser tests against real `postgres:17-alpine` + `nextcloud:30.0-apache`, document `BLK-01` & Craft Anything reference target limits honestly, and pass independent Claude Code QA.

## Workstreams

1. **Preserve & Audit Existing Repository (`Section 1`):**
   - Verify actual Git HEAD (`fb1a90f`, ahead of M01 doc note `99d40f6`), clean working tree, tracked file hygiene (`141` tracked files, zero `.env` or reference binary leaks).
2. **Craft Anything Target Correction (`Section 2`):**
   - Inspect `Z:\NextCloud (REA)\craft.json`, `craft-anything-cli.exe commands/capabilities/rebuild --help`, and MCP `projects`/`setup` tools.
   - Establish non-destructive Nextcloud reference inspection via Craft Anything MCP (`core_target_open` on `latest.zip` + `core_brief_write`) and live Nextcloud `30.0.17` browser parity verification.
3. **GitHub Blocker Audit (`BLK-01`, `Section 3`):**
   - Verify `gh auth status`, `gh api user`, repository permissions, milestones, issues `#1`–`#19`, and Project #2 on Windows and `10.0.0.2`.
   - Maintain idempotent automation in `scripts/github-init.ps1` / `scripts/github-init.sh` (including `gh project link`) and document exact user steps without requesting plaintext secrets.
4. **Isolated Ubuntu Home Lab Docker Staging (`BLK-02`, `Section 4`):**
   - Audit `10.0.0.2` (`6DAiNAS-ASUS-Server`, Ubuntu 24.04.5 LTS, Docker 29.10.0, Docker Compose v5.8.0) and inspect active containers, networks, and ports so production `nextcloud-aio-*` and host apps remain untouched.
   - Deploy isolated Compose project `dainas-m01-staging` on loopback ports (`18080`, `13000`, `14200`, `15432` via override) with dedicated bridge network and isolated volumes.
5. **SMB Development Analysis (`Section 5`):**
   - Preserve Windows SMB-safe `npm` + `package-lock.json` + `scripts/link-internal-packages.mjs` workflow; validate reproducible clean `npm ci --ignore-scripts` on local SSD and inside Linux Docker builds; document NVMe recommendation without moving user workspace automatically.
6. **Live Nextcloud 30 & PostgreSQL Integration (`Sections 6–7`):**
   - Harden `MetadataStoreService` (`pool.on('error')`, SQL `CHECK` constraints, real `SELECT 1` health check & automatic DB restart recovery) and `NextcloudProvider` (`parseJsonSafe`).
   - Run `tests/live/live-staging.test.ts` verifying live Login Flow v2 browser approval, App Password & credentials auth, WebDAV navigation, two-user isolation, upstream revocation, DB constraints, and live Postgres stop/restart recovery.
7. **UI Validation, Independent Claude Code QA & Final Reporting (`Sections 8–11`):**
   - Validate live Docker web UI across `1920x1080`, `1366x768`, `768x1024`, `390x844` plus real Nextcloud `30.0.17` screens.
   - Run independent read-only Claude Code audit (`claude -p`), commit verified docs/code cleanly, and render the explicit Milestone 02 gate recommendation.
