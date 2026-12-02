# Known Issues & Blockers — 6DAiNAS Cloud (`v0.1.0`)

| ID | Category | Severity | Status | Description & Resolution / Workaround |
|---|---|---|---|---|
| `BLK-01` | GitHub Remote Access | **Blocker (M01 Acceptance Gate)** | Open (External) | Local `gh` CLI is authenticated as `iampmpksamy` (read-only on `pmpksamy/NextCloud-REA`, cannot resolve `pmpksamy` Project #2). Re-authenticate as `pmpksamy` (`gh auth login`) and run `scripts/github-init.ps1` + `git push -u origin milestone/01-foundation`. |
| `BLK-02` | Docker Runtime | **Resolved (M01.1)** | Verified on `10.0.0.2` Staging | Windows host lacks Docker Desktop, so M01.1 deployed the isolated `dainas-m01-staging` stack on Ubuntu Home Lab `10.0.0.2` (Docker `29.10.0`, Compose `v5.8.0`) using non-conflicting loopback ports (`18080`, `13000`, `14200`, `15432`). Live `postgres:17-alpine` (`17.12-alpine`), `nextcloud:30.0-apache` (`30.0.17.2`), API, and Web containers are healthy and verified (`npm run test:live`), leaving existing `nextcloud-aio-*` containers and `globalconnect.6dainas.cloud` untouched. |
| `BLK-03` | SMB Symlinks (`Z:\`) | Resolved / Documented | Mitigated | Mapped share `\\10.0.0.2\Developer-FastSSD` rejects directory symlinks and NTFS junctions. Workspace uses `npm` (`package-lock.json`) + `scripts/link-internal-packages.mjs` without symlinks. |
| `BLK-04` | Apple & Native Platforms | Platform Deferred | Expected (M04/M05) | Windows host has no macOS/Xcode toolchain; desktop/mobile binaries are deferred to M04 and M05. |
| `BLK-05` | Reference Media Missing | Inventory Gap | Documented | No reference videos, screenshots, or Android `.apk` binaries exist in `Z:\NextCloud (REA)\reference`. |
