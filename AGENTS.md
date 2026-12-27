# AGENTS.md — 6DAiNAS Cloud Engineering Rules

1. **Own server.** 6DAiNAS Cloud works without any other cloud server (ADR-017).
2. **Independent review.** Whoever builds a part does not review it alone. A reviewer reads without changing files.
3. **Production is off limits.** Never run tests, calls, restarts or credential checks against live servers of the owner, whatever their address, and never stop or change containers that you did not start.
4. **Clean room.** Never copy AGPL or GPL source code, icons or branding, neither from Nextcloud repositories nor from `reference/`.
5. **Security.**
   - Never disable TLS verification.
   - Every address that somebody typed in is called through `packages/safe-http` or its address guard.
   - No token where a script of the page can read it. No secrets in logs. Secrets that must be readable are encrypted with the server key.
   - Whatever gives lasting access needs a recent sign-in and an entry in the audit log.
6. **Data.** Content is written, flushed and compared with its checksum before anybody is told that it was saved. A released database step is never edited.
7. **Honest reporting.** Nothing is called done or passed without evidence that others can repeat.
