# Milestone 03 progress

Own drive, sharing and backup, after the approved design M01-R2. Branch `milestone/03-backup`, made from 0.2.0. Not released. Backup comes first: real files only after a passed restore.

| # | Work | State |
|---:|---|---|
| 1 | Backup engine: encrypted, while people work, only what is new, checked; restore onto an empty machine; server closed after a restore | Done, on the command line |
| 2 | Worker with schedule (daily), how long backups are kept, regular check, warning after 48 hours | Open |
| 3 | Pages: backup, target and recovery key, restore onto a new server, who may still have access | Open |
| 4 | Restore to a copy on the running server, check it, then replace; rights withdrawn since stay withdrawn | Open |
| 5 | Backup to S3 storage | Open |
| 6 | Lift the 5 GB limit | Open, after 2 to 4 and an independent review |
| 7 | File operations, versions, sharing, search, previews | Open |
| 8 | Change feed: server generation, large changes in pages | Open. A restore already sets a new generation; nothing reads it yet |

## Backup engine

| Topic | Behaviour |
|---|---|
| What is in it | All content, the whole database, the server key. Not: unfinished uploads, sessions |
| Encryption | AES-256-GCM in pieces of 1 MiB. Changed, swapped, repeated or missing pieces and a cut-off end are noticed. File names, people and checksums cannot be read on the disk; the number, size and time of files can |
| Recovery key | Six groups, the last one shows typing mistakes. Shown once. The server keeps it encrypted with its own key, so that backups can run alone. A new key starts a new set; old backups keep their old key |
| While people work | One moment in time from the database. Deleting for good waits until the backup is finished |
| Backup disk | Marked with an ID. Missing or another disk: the backup fails and writes nothing. The disk of the server itself is refused unless `--same-disk` is given |
| Damaged file on the server | It is named, the backup goes on and says "NOT COMPLETE" |
| Damaged file in the backup | The check finds it, and the next backup copies it again. A restore names it and stops before the database is touched, unless `--without-damaged` is given |
| Restore | Only onto an empty server. Every file is compared before the database gets a row. Can be repeated after an interruption |
| Afterwards | No old session or device. Nobody can sign in before `open-server`. Everybody chooses a new password |

Known limits: backups are never removed yet, so the disk fills up in the end; backups run only when started by hand; a restore after losing `server-key` alone is not needed, but a backup without a readable `server-key` is refused.
