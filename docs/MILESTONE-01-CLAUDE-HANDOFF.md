# Claude Code Reproducible Handoff — Milestone 01 / 01.1

Because `claude 2.1.330` hit its weekly usage limit during the Milestone 01.1 Pass 4 invocation (`task-890`: `You've hit your weekly limit · resets Dec 4, 1:30am (Asia/Kolkata) · out of usage credits`), use this reproducible handoff once credits reset (or on a host with active Claude Code credentials) to execute the independent read-only M01.1 delta review cleanly.

## 1. Repository & Branch
- Local Git & Monorepo Root: `Z:\NextCloud (REA)\app`
- Branch: `milestone/01-foundation`
- Prior Verified Commit Before M01.1: `fb1a90f`
- Remote: `https://github.com/pmpksamy/NextCloud-REA.git`

## 2. Independent Verification Commands (Read-Only / Non-Destructive)
```powershell
Set-Location "Z:\NextCloud (REA)\app"

# Inspect Milestone 01.1 diff and tracked file hygiene
git -c safe.directory=* status --short
git -c safe.directory=* diff fb1a90f
git -c safe.directory=* grep -I -n -E "(BEGIN (RSA|OPENSSH|EC) PRIVATE KEY|ghp_[A-Za-z0-9]{20}|gho_[A-Za-z0-9]{20}|AIza[A-Za-z0-9_-]{30})" -- ":!node_modules" ":!dist"

# Builds & local test suites (26/26)
npm run build
npm run typecheck
npm run lint
npm test          # unit (7) + security (8) + integration (5) + Rust sync-contracts (4)
npm run test:e2e  # Playwright headless browser workflow + 4 responsive viewports (2)
```

## 3. Live Staging Verification (`10.0.0.2` Docker Home Lab — `5/5` Suite)
```bash
# Confirm isolated staging containers and untouched production AIO containers
ssh -o BatchMode=yes 10.0.0.2 'docker ps --format "{{.Names}} | {{.Status}} | {{.Ports}}"'
ssh -o BatchMode=yes 10.0.0.2 'curl -fsS http://127.0.0.1:18080/status.php && echo "" && curl -fsS http://127.0.0.1:13000/api/v1/health'

# Optional live suite re-run with loopback SSH tunnels + 10.0.0.2 PG override:
# Forward 127.0.0.1:{18080,13000,14200,15432} -> 10.0.0.2 and run:
#   LIVE_TEST_DATABASE_URL="postgresql://dainas:<STAGING_PG_PW>@127.0.0.1:15432/dainas_cloud" npm run test:live
```

## 4. Non-Concurrent Read-Only Claude Code Audit Command
```powershell
Set-Location "Z:\NextCloud (REA)\app"
claude -p --permission-mode plan "Audit all changes on branch milestone/01-foundation since fb1a90f (including metadata-store.service.ts, nextcloud-provider.ts, docker-compose.yml, tests/live/live-staging.test.ts, and docs/MILESTONE-01-FINAL-STATUS.md). Run npm run build, npm run typecheck, npm run lint, npm test, npm run test:e2e, inspect live staging health via ssh 10.0.0.2, check BLK-01 via gh auth status, report severity-ranked defects if any, and state MILESTONE 02 APPROVED or MILESTONE 02 NOT APPROVED."
```

## 5. GitHub Acceptance Gate Completion Steps (`BLK-01`, Repository Owner `pmpksamy` Only)
```powershell
gh auth login --hostname github.com --git-protocol https
Set-Location "Z:\NextCloud (REA)\app"
pwsh -NoProfile -File scripts\github-init.ps1 -CheckOnly
pwsh -NoProfile -File scripts\github-init.ps1
git -c safe.directory=* push -u origin milestone/01-foundation
gh pr create --repo pmpksamy/NextCloud-REA --base main --head milestone/01-foundation --title "feat(m01): 6DAiNAS Cloud Milestone 01.1 foundation and live staging verification (#1)" --body-file docs\MILESTONE-01-FINAL-STATUS.md
```
