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
| Several servers | Each writes into its own folder on the disk and touches no other. A restored server gets a new name, so a restore can be tried out while the original lives. If the old machine is gone for good, the new one can go on with its backups |
| Recovery key | Six groups, the last one shows typing mistakes. Shown once. The server keeps it encrypted with its own key, so that backups can run alone. A new key counts only after it was confirmed, and starts a new set; old backups keep their old key |
| While people work | One moment in time from the database. Deleting for good waits until the backup is finished |
| Backup disk | Marked with an ID. Missing or another disk: the backup fails and writes nothing. The disk of the server itself is refused unless `--same-disk` is given |
| Damaged file on the server | It is named, the backup goes on and says "NOT COMPLETE" |
| Damaged file in the backup | The check finds it, and the next backup copies it again. A restore names it and stops before the database is touched, unless `--without-damaged` is given |
| Restore | Only onto an empty server. The list is read to its end first. Every file is compared before the database gets a row. Can be repeated after an interruption at any point; the server starts in between |
| Afterwards | No old session or device. Nobody can sign in before `open-server`. Everybody chooses a new password |

## Worker and pages

| Topic | Behaviour |
|---|---|
| Worker | Own process and container, same code. Takes one job after the other from PostgreSQL. Only it reaches the backup disk. Killed in the middle: the job is noted as interrupted, a planned backup starts again at once, after the third time only every hour |
| Time | Every day at one hour, in the time zone of the administrator, also with half hours and clock changes. Missed because the machine was off: runs when it is on again. Failed: again after an hour |
| What stays | The newest complete backup of each of the last 7 days, 4 weeks and 12 months that have one. Incomplete ones for a week. Nothing is removed as long as there is no complete one. Content goes only if the lists of all remaining backups could be read |
| Check | Once a week the newest complete backup is read completely, or on request |
| Warnings | On the home page and by mail: failed, not complete, damaged, no complete backup for 48 hours, or a worker that does not run. Sent by the API, so also when the worker is dead. The same kind once a day |
| Restore onto a new server | Setup code and recovery key. Only the browser that entered them can look at who has access and open the server; another one can take over with a new code and the key |

## Review of backup and restore

An independent reviewer looked for ways to lose data. No P0 for one server with one disk. 7 P1, 10 P2, 10 smaller points; all are changed.

| Class | Finding | Fix |
|---|---|---|
| P1 | A restored server and its original on the same disk removed each other's backups | A folder for each server |
| P1 | The weekly check found a damaged list and told nobody | Marked, logged, mailed |
| P1 | One unreadable spot on the disk made the whole restore impossible | It counts as one damaged file |
| P1 | A clock that was once ahead stopped the schedule and the warning | Times in the future say nothing |
| P1 | Warnings came only from a healthy worker | They come from the API, and name a worker that does not run |
| P1 | A tiny damaged file made the right key look wrong | Two copies, and the backups themselves prove the key |
| P1 | A restore that failed late left a broken server | Everything that can be known is checked before anything is touched |
| P2 | A crash at the end could not be repeated; pages locked after the command line; a closed browser blocked the restore; damage in shared files; a full disk; failing because of a clean-up; a backup during an update; an unreadable folder looked like "no backups"; the home page showed less than promised; the script for switching off protections did not run | Fixed |

These fixes were checked by tests and by us, not by the reviewer again.

Different from the design: daily only, no hourly backup; what stays is fixed; the disk is always `/backup` inside the container, so there is no field for the folder.

Without a test of their own: a full backup disk, the third interruption in a row, a job that hangs on a dead disk.

Known limits: a restore onto the running server is not possible yet; the monthly restore into a copy is missing; only one disk, no S3.
