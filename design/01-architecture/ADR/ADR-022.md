# ADR-022: File locks

**Status:** Accepted with M01-R2, 2026-12-23. Applies from M04; Office uses it from M06.

## Context
WebDAV apps and Office expect locks. Two people should notice that they work on the same file before both have finished.

## Decision
- One lock per file, against writing only. Reading always works. Folders are not locked.
- The lock belongs to a session, an app password or the Office service. A folder that holds a locked file can be moved, and the lock goes along; it cannot be deleted until the lock ends. It ends after 30 minutes unless renewed, and when its session ends.
- Every write path checks it: web, own apps, WebDAV, Office. Somebody else gets 423 with the holder and the end time.
- WebDAV LOCK and UNLOCK and the Office lock are the same lock. People editing together in Office share the one held by the Office service.
- The holder, a workspace manager or the owner of the space can end it. The reason is logged and the holder is told.

## Rejected alternatives
- Locks that never end: files stay blocked after a crash.
- Only locks, no conflict handling: a device without network cannot know about a lock.

## Consequences
A lock reduces conflicts, it does not replace them. An offline edit of a locked file becomes a second version and the person decides. The `locks` table is not part of a backup.
