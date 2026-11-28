# CLAUDE.md — Independent QA & Architecture Audit Guide

When verifying a milestone in this repository:
1. Inspect `docs/MILESTONE-01-PLAN.md`, `docs/MILESTONE-01-EXECUTION-REPORT.md`, and `docs/MILESTONE-01-CLAUDE-HANDOFF.md`.
2. Do not trust builder summaries without running commands directly:
   - `npm ci`
   - `npm run build`
   - `npm run typecheck`
   - `npm run lint`
   - `npm test`
   - `npm run test:e2e`
   - `cargo test --manifest-path crates/sync-contracts/Cargo.toml`
3. Verify zero mocked silent fallbacks on server/database failure, zero hardcoded secrets in `git log`, strict SSRF rejection (`ALLOW_PRIVATE_LAN_SERVERS=false` respected), two-user isolation (files, preferences, and diagnostics), and honest status of unavailable platforms (`Docker`, `macOS`, `iOS`).
4. Record confirmed defects as separate GitHub bug issues using `[M01][BUG][MODULE] Concise description` and never close a bug without regression test verification.
