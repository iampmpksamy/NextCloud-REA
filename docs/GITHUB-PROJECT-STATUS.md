# GitHub Project & Repository Status (`BLK-01`) — 6DAiNAS Cloud

**Inspection Timestamp:** `2026-12-02T11:59+05:30`
**Repository:** `https://github.com/pmpksamy/NextCloud-REA`
**GitHub Project:** `https://github.com/users/pmpksamy/projects/2/`

## 1. Observed Account & Permission Evidence (Windows & `10.0.0.2`)

| Check | Command | Observed Output | Status |
|---|---|---|---|
| Active CLI account (Windows) | `gh auth status` & `gh api user --jq ".login"` | `iampmpksamy` (scopes: `gist`, `project`, `read:org`, `repo`) | **Account Mismatch (`BLK-01`)** |
| Active CLI account (`10.0.0.2`) | `gh auth status` | `iampmpksamy` (scopes: `gist`, `project`, `read:org`, `repo`, `workflow`, `write:packages`) | **Account Mismatch (`BLK-01`)** |
| Repository permissions | `gh api repos/pmpksamy/NextCloud-REA --jq "{full_name,permissions,default_branch}"` | `default_branch: "main"`, `permissions: { admin: false, maintain: false, pull: true, push: false, triage: false }` | **Read-Only (`BLK-01`)** |
| Existing milestones | `gh api repos/pmpksamy/NextCloud-REA/milestones` | Empty (`0` milestones created remotely) | **Blocked (`BLK-01`)** |
| Existing issues | `gh issue list --repo pmpksamy/NextCloud-REA --state all --limit 30` | Issues `#1`–`#12` (Milestone Epics) and `#13`–`#19` (M01 Tasks), all `OPEN` | Verified present |
| Project #2 access | `gh project view 2 --owner pmpksamy` | `GraphQL: Could not resolve to a ProjectV2 with the number 2. (user.projectV2)` | **Blocked (`BLK-01`)** |
| Local Git hygiene | `git -c safe.directory=* branch -a` / `ls-files` | Clean `milestone/01-foundation` branch; `141` tracked files prior to M01.1 docs; zero `.env`, secrets, private screenshots, or reference binaries tracked | **PASS** |

## 2. Local Automation Ready (Idempotent)
- Updated `scripts/github-init.ps1` (verified fail-safe `-CheckOnly` exits non-zero when write permissions are absent) and `scripts/github-init.sh` to:
  1. Verify active `gh` user has `push`/`admin` permissions before writes.
  2. Create or reuse native GitHub Milestones `M01`–`M12` using actual API milestone numbers (never assuming `issue_number == milestone_number`).
  3. Assign `#1`–`#12` to `M01`–`M12` and `#13`–`#19` to `M01`.
  4. Create labels (`type:*`, `platform:*`, `P0`–`P3`) idempotently.
  5. Expand `M02`–`M12` child tasks idempotently without duplicating existing issues.
  6. Add issues to Project #2, create custom fields (`Milestone`, `Priority`, `Issue type`, `Platform`, `Module`, `Target release`), and link Project #2 to `pmpksamy/NextCloud-REA`.

## 3. Defects Found in Milestone 01.1 (Ready for Separate Bug Issues Once `pmpksamy` Auth Is Active)
- `[M01.1][BUG][API] MetadataStoreService pg.Pool lacked error listener, live SELECT 1 health probe, and SQL CHECK constraints` — **Fixed & regression-tested (`tests/live/live-staging.test.ts`).**
- `[M01.1][BUG][PROVIDER] NextcloudProvider raw JSON.parse threw 500 on non-JSON Login Flow v2 / OCS HTML proxy bodies` — **Fixed & regression-tested (`tests/unit/provider-and-webdav.test.ts`).**
- `[M01.1][BUG][INFRA] Missing .dockerignore, .gitattributes, and loopback compose port overrides conflicted with host AIO ports on Ubuntu Home Lab` — **Fixed & verified via live Ubuntu Compose deployment.**

## 4. Known GitHub CLI Limitation (Project v2 Views)
Verified via `gh project --help`: the official GitHub CLI does **not** expose subcommands to create/edit custom Project v2 layout views or customize default `Status` single-select columns directly via CLI flags. After running `scripts/github-init.ps1`, the 7 views (`Master Roadmap`, `Development Board`, `Tasks`, `Bug Tracker`, `Platform Matrix`, `Testing and QA`, `Release Tracker`) and `Status` workflow options (`Backlog`, `Ready`, `In Progress`, `Testing`, `Bug Fix`, `Review`, `Blocked`, `Done`) must be finalized in the GitHub Project #2 web UI (or custom GraphQL `updateProjectV2Field` mutation).

## 5. Exact User Actions Required to Resolve `BLK-01`
Run the following commands interactively as repository owner `pmpksamy` (never paste tokens in chat):
```powershell
gh auth login --hostname github.com --git-protocol https
# Authenticate in browser as `pmpksamy` with scopes: repo, project, read:org
Set-Location "Z:\NextCloud (REA)\app"
pwsh -NoProfile -File scripts\github-init.ps1 -CheckOnly
pwsh -NoProfile -File scripts\github-init.ps1
git -c safe.directory=* push -u origin milestone/01-foundation
gh pr create --repo pmpksamy/NextCloud-REA --base main --head milestone/01-foundation --title "feat(m01): 6DAiNAS Cloud Milestone 01.1 foundation and live staging verification (#1)" --body-file docs\MILESTONE-01-FINAL-STATUS.md
```
Optional non-sensitive Wiki publish once writable:
```powershell
git clone https://github.com/pmpksamy/NextCloud-REA.wiki.git ../wiki-tmp
Copy-Item docs\MASTER-ROADMAP.md, docs\ARCHITECTURE.md, docs\MILESTONE-01-FINAL-STATUS.md ../wiki-tmp/
# Commit and push inside ../wiki-tmp, then delete ../wiki-tmp
```
