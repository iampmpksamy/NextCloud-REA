# Known Issues & Blockers — 6DAiNAS Cloud (`v0.1.0`)

| ID | Category | Severity | Status | Description & Resolution / Workaround |
|---|---|---|---|---|
| `BLK-01` | GitHub Remote Access | **Blocker (M01 Acceptance Gate)** | Open (External) | Local `gh` CLI is authenticated as `iampmpksamy` (read-only on `pmpksamy/NextCloud-REA`, cannot resolve `pmpksamy` Project #2). Re-authenticate as `pmpksamy` (`gh auth login`) and run `scripts/github-init.ps1` + `git push -u origin milestone/01-foundation`. |
| `BLK-02` | Docker Runtime | **Blocker (M01 Acceptance Gate)** | Open (Host Environment) | Docker daemon is unavailable on this Windows host (no Docker Desktop; WSL2 `nod` daemon stopped). Docker Compose & Dockerfiles are authored and ready; run `docker compose up -d --build` in a Docker-enabled environment to execute live container Nextcloud + PostgreSQL verification. |
| `BLK-03` | SMB Symlinks (`Z:\`) | Resolved / Documented | Mitigated | Mapped share `\\10.0.0.2\Developer-FastSSD` rejects directory symlinks and NTFS junctions. Workspace uses `npm` (`package-lock.json`) + `scripts/link-internal-packages.mjs` without symlinks. |
| `BLK-04` | Apple & Native Platforms | Platform Deferred | Expected (M04/M05) | Windows host has no macOS/Xcode toolchain; desktop/mobile binaries are deferred to M04 and M05. |
| `BLK-05` | Reference Media Missing | Inventory Gap | Documented | No reference videos, screenshots, or Android `.apk` binaries exist in `Z:\NextCloud (REA)\reference`. |
