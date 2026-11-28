# Claude Code Reproducible Handoff — Milestone 01

Use this handoff to repeat independent QA verification on any host with Docker and GitHub write access:

## 1. Repository & Branch
- Local Git & Monorepo Root: `Z:\NextCloud (REA)\app`
- Branch: `milestone/01-foundation`
- Remote: `https://github.com/pmpksamy/NextCloud-REA.git`

## 2. Independent Verification Commands
```bash
# Clean install & builds
npm ci --ignore-scripts
npm run build
npm run typecheck
npm run lint

# Automated verification suites
npm test          # unit (6) + security (8) + integration (5) + Rust sync-contracts (4)
npm run test:e2e  # Playwright headless browser workflow + 4 responsive viewports (2)

# Verify zero leaked secrets in Git history (SMB share requires safe.directory flag unless configured)
git -c safe.directory=* log -p -n 5 | grep -iE "appPassword|BEGIN RSA PRIVATE KEY" || echo "Clean"
```

## 3. Docker & GitHub Completion Steps (Once Host Blockers Are Cleared)
```bash
# 1. Start Docker staging stack (after creating .env from .env.example with a strong SESSION_ENCRYPTION_KEY)
docker compose up -d --build
curl -fsS http://localhost:3000/api/v1/health

# 2. Authenticate GitHub CLI as repository owner `pmpksamy`
gh auth login
pwsh -NoProfile -File scripts/github-init.ps1
git push -u origin milestone/01-foundation
gh pr create --base main --head milestone/01-foundation --title "feat(m01): 6DAiNAS Cloud Milestone 01 foundation (#1)"
```
