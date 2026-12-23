# ADR-020: Open standards for other apps, one worker for background jobs

**Status:** Accepted with M01-R2, 2026-12-23. Applies from M03, M04 and M06.

## Context
People already use Explorer, Finder and calendar apps. Previews, search and backup need work outside a request.

## Decision
- Other apps connect through WebDAV (M04), CalDAV and CardDAV (M06), each with a password that works for that app only.
- Our own apps use our API, because it can resume uploads and send only changes.
- One worker service, from M03, makes previews, the search index and backups, and connects to other storage itself, so the host mounts nothing, except a backup disk that the owner names in the Compose file. Backup targets in M03: another disk or S3. Extra folders on a NAS: M10. S3 as main storage: M11. It takes its jobs from PostgreSQL. Redis is added in M08 only if measurements show the need.
- ADR-016 changes in one point: the host agent does updates only.

## Rejected alternatives
- WebDAV for our own sync: no change list, no safe resume.
- Backup through the host agent in M10: seven milestones too late.

## Consequences
Two ways to write files must follow the same rules, so both use the same service code and tests.
