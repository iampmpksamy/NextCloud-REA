# Reference Target Correction — 6DAiNAS Cloud Milestone 01.1

## 1. Cause of Invalid `47%` GitHub Visual Score
Craft Anything was initialized at project creation (`Z:\NextCloud (REA)\craft.json`) with:
```json
"target": {
  "kind": "website",
  "url": "https://github.com/pmpksamy/NextCloud-REA"
}
```
Because `https://github.com/pmpksamy/NextCloud-REA` is the empty source-code repository host rather than a Nextcloud cloud application, Craft Anything's `capture/` recorded GitHub repository HTML, `/login` ("Sign in to GitHub"), `/platform` ("GitHub Platform"), `/features/copilot` ("GitHub Copilot"), and `/features/actions` ("GitHub Actions"). Comparing 6DAiNAS Cloud against GitHub yielded `web-visual: 47% alike` and 6 missing GitHub header menu claims (`Products`, `Developers`, `Businesses`, `Resources`, `Toggle navigation`, `More items`).

Those GitHub comparisons are **invalid and irrelevant** to Nextcloud parity and **must not** be implemented inside 6DAiNAS Cloud (`Section 2`).

## 2. Inspection of Supported Craft Anything Mechanisms
We audited both `craft-anything-cli.exe` (`v0.6.1`, `commands`, `capabilities`, `rebuild --help`) and all Craft Anything MCP toolsets (`core`, `projects`, `setup`):
- `craft-anything-cli.exe rebuild --help` states: *"A folder that already holds a project keeps its saved target... If it already holds a project, its saved target, settings and stack are kept and the request becomes a follow-up."*
- Neither `projects` tools (`project_list`, `project_show`, `project_rename`, `project_duplicate`, etc.) nor `setup` tools (`settings_show`, `settings_set`) expose a command to rewrite an existing project's `target.url` or disable `rebuild_check` website comparison in `Z:\NextCloud (REA)\craft.json`.
- Manual modification of `Z:\NextCloud (REA)\craft.json` or deletion of `Z:\NextCloud (REA)\capture/` outside `app/` is prohibited (`outside_files` harness state integrity).

**Documented Limitation:** The saved `target.url` inside `Z:\NextCloud (REA)\craft.json` cannot be changed in-place via supported Craft Anything commands for the existing project wrapper.

## 3. Corrective Actions Taken (Supported Workflows Only)
1. **Preserved Application Integrity:** Kept `Z:\NextCloud (REA)\app` 100% branded as **6DAiNAS Cloud** with zero GitHub UI, menus, or routes.
2. **Re-anchored Craft Anything MCP Investigation Session:**
   - Opened the genuine Nextcloud Server reference archive (`Z:\NextCloud (REA)\reference\NextCloud Server\latest.zip`, `296,395,312` bytes, SHA-256 `d4c926f3523fb3ef9bb89ee78111d5305ffa400d03b346c2a7b0308f7db1e222`, target ID `t_d4c926f3523f`) via `core_target_open`.
   - Recorded a Milestone 01.1 investigation brief (`core_brief_write`) targeting `latest.zip`, `Z:\NextCloud (REA)\app`, and the Nextcloud protocol/reference verification workflow.
3. **Established Genuine Live Nextcloud `30.0.17` Functional & UI Reference Workflow:**
   - Replaced GitHub page comparison as our product parity standard with live headless browser verification against an isolated `nextcloud:30.0-apache` (`30.0.17.2`) Docker container (`tests/live/live-staging.test.ts` Test #5 and Test #2):
     - Observed real Nextcloud 30 Login Flow v2 pages (`authpicker.php`, `/login`, `grant.php`, `done.php`) end-to-end.
     - Observed real Nextcloud 30 Files web UI (`/apps/files/` showing `Dashboard`, `Files`, `Photos`, `Activity`, `All files`, `Personal Files`, `Projects`, `notes-a.txt`, sortable `Name`/`Size`/`Modified` table) and Personal Settings (`/settings/user`) across `1440x900`, `768x1024`, and `390x844` viewports alongside live 6DAiNAS Cloud screens (`Welcome`, `Connect Server`, `Server Status`, `Sign In`, `Dashboard`, `Files Explorer`, `File Details`, `Account Settings`, `Theme & Appearance`, `Connection Diagnostics`).
   - Kept `https://globalconnect.6dainas.cloud/` completely untouched and non-probed.
