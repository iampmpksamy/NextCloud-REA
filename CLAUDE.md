# CLAUDE.md — Independent QA & Architecture Audit Guide

When verifying a milestone in this repository:
1. Inspect `docs/MILESTONE-02-PROGRESS.md`, the approved design in `design/` (start with `design/README.md`), and `docs/adr/`. The documents of milestone 01 are on the branch `milestone/01-foundation`.
2. Do not trust builder summaries without running commands directly:
   - `npm ci`
   - `npm run build`
   - `npm run typecheck`
   - `npm run lint`
   - `npm run test:unit`, `npm run test:security`, `npm run test:rust`
   - `npm run test:server` and `npm run test:e2e`, with `TEST_DATABASE_URL` set to a disposable PostgreSQL 17
   - `npm run test:stack`, which needs Docker
3. Verify zero mocked silent fallbacks on server/database failure, zero hardcoded secrets in `git log`, strict SSRF rejection (private addresses only when named in `ALLOWED_PRIVATE_HOSTS`), isolation of two people (files, workspaces, preferences, devices), and honest status of unavailable platforms (`Windows`, `macOS`, `iOS`, `Android`).
4. Record confirmed defects as separate GitHub bug issues using `[M02][BUG][MODULE] Concise description` and never close a bug without regression test verification.
