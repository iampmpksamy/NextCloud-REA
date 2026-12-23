# Milestone 03 progress

Own drive, sharing and backup, after the approved design M01-R2. Branch `milestone/03-backup`, made from 0.2.0. Not released. Backup comes first: real files only after a passed restore.

| # | Work | State |
|---:|---|---|
| 1 | Backup engine: encrypted, while people work, only what is new, checked; restore onto an empty machine; server closed after a restore | Done |
| 2 | Worker with schedule (daily), how long backups are kept, weekly check, warning after 48 hours | Done. Reading every file on the server again within 30 days is open |
| 3 | Pages: backup, disk and recovery key, restore onto a new server, who may still have access | Done |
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

## Worker and pages

| Topic | Behaviour |
|---|---|
| Worker | Own process and container, same code. Takes one job after the other from PostgreSQL. Only it reaches the backup disk. Killed in the middle: the job is noted as interrupted, a planned backup starts again at once |
| Time | Every day at one hour, in the time zone of the administrator, also with half hours and clock changes. Missed because the machine was off: runs when it is on again. Failed: again after an hour |
| What stays | The newest complete backup of each of the last 7 days, 4 weeks and 12 months that have one. Incomplete ones for a week. Nothing is removed as long as there is no complete one. Content goes only if the lists of all remaining backups could be read |
| Check | Once a week the newest complete backup is read completely, or on request |
| Warnings | On the home page and by mail: failed, not complete, damaged, or no complete backup for 48 hours (once a day) |
| Restore onto a new server | Setup code and recovery key. Only the browser that entered them can look at who has access and open the server; another one can take over with a new code and the key |

Different from the design: daily only, no hourly backup; what stays is fixed; the disk is always `/backup` inside the container, so there is no field for the folder.

Known limits: a restore onto the running server is not possible yet; the monthly restore into a copy is missing; only one disk, no S3.
