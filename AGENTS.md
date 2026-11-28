# AGENTS.md — 6DAiNAS Cloud Engineering Rules

1. **Primary Implementation Agent:** Antigravity implements features, tests, builds, and documentation on milestone branches (`milestone/01-foundation`).
2. **Independent Verification Agent:** Claude Code performs independent architecture review, clean install, test execution, security review, and bug filing without modifying files concurrently with Antigravity.
3. **Production Isolation (`globalconnect.6dainas.cloud`):** Treat as a strict read-only production reference. Never run automated tests, destructive calls, container restarts, app installs, or credential checks against it.
4. **Clean-Room & Storage Boundaries:**
   - Never copy AGPL/GPL source code, icons, or branding from Nextcloud repositories or `reference/`.
   - Never directly read/write Nextcloud's underlying database or raw storage folder.
   - Store only 6DAiNAS application metadata in PostgreSQL.
5. **Security Non-Negotiables:**
   - Never disable TLS verification.
   - All user-supplied server URLs must pass SSRF validation (`SsrfGuardService`) before outbound requests.
   - Never store upstream tokens in browser `localStorage` or log raw secrets.
6. **Honest Reporting:** Never mark a check `PASS` or platform complete without reproducible execution evidence.
