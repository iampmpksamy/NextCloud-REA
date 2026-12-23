# ADR-018: File content by checksum, everything else in PostgreSQL

**Status:** Accepted with M01-R2, 2026-12-23. Applies from M03. A prototype exists.

## Context
Files must survive broken uploads, crashes and renames, and clients need to know what changed.

## Decision
- Content lies in a data folder under its SHA-256. Names, folders, versions and owners are rows in PostgreSQL.
- A write is complete only after the checksum matched and one database transaction finished.
- Order of a write: receive, flush, read back and compare the checksum, write the rows, rename into place, flush the folder, commit. So the database never points at content that is not on disk.
- The client's checksum is required. Finishing an upload twice gives the same answer for 7 days. Other writes that create or send something take an `Idempotency-Key`.
- Backup while people work: stop deleting content, take one database snapshot, copy the content it names, compare checksums, write the list, allow deleting again. Rename and new files do no harm, because stored content never changes.
- The worker reads every stored file again within 30 days and compares it. Damage raises an alarm and is repaired from the backup. It also removes content without a row after a day.
- The data folder must be a local file system with safe rename and flush. Network folders are for backup and extra storage only.
- Each space has a counter that grows with every change (ADR-021). A client asks for everything after the number it knows. Deleted items stay as markers.
- Shares and workspaces are part of the feed: a person hears about changes in everything shared with them, and about a share that ended.
- The server has a generation number. A restore changes it. A client that sees a new number compares everything and deletes nothing locally. A manual rollback after an update is a restore too.
- An ID in both the folder and the database stops the server when the two do not belong together.

## Rejected alternatives
- Ordinary folders on disk: readable without us, but renames and changes from outside cannot be made safe.
- Files inside PostgreSQL: large backups, slow streaming.

## Consequences
Gaps of the prototype: counter per person only; no version check on rename, move and delete; optional checksum; a repeated finish answers 404; content whose commit failed is never removed; no regular check; no generation number. These are the first tasks of M03. Equal content is stored once. The data folder cannot be browsed by hand, so an export without our server is needed: a documented script in M03. Folder and database must be backed up together. A NAS folder used by other programs is not the data folder; it is mounted separately (F-ADM-03, M10).
