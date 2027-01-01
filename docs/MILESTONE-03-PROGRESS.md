# Milestone 03 progress

Own drive, sharing and backup, after the approved design M01-R2. Branch `milestone/03-backup`, made from 0.2.0. Version 0.3.0, a test version, not published. Backup comes first: real files only after a passed restore.

| # | Work | State |
|---:|---|---|
| 1 | Backup engine: encrypted, while people work, only what is new, checked; restore onto an empty machine; server closed after a restore | Done |
| 2 | Worker with schedule (daily), how long backups are kept, weekly check, warning after 48 hours | Done. Every file on the server is read again by the monthly restore test |
| 3 | Pages: backup, disk and recovery key, restore onto a new server, who may still have access | Done |
| 4 | Restore to a copy on the running server, check it, then replace; rights withdrawn since stay withdrawn; monthly restore test | Done, reviewed |
| 5 | Backup to S3 storage | Done on 1 January 2027, see below |
| 6 | Lift the 5 GB limit where a daily backup works | Done, see below |
| 7 | Older versions of files | Done, see below |
| 8 | Sharing with people and workspaces, public links | Done, see below |
| 9 | Several items at once, copy, folders as a whole, search, viewer, grid with small pictures, favourites, search inside files, tags | Done, see below |
| 10 | List of changes for sync apps: spaces and shares, large changes in pages, server generation | Done on the server, see below. The apps themselves come later |
| 11 | Notifications and their settings | Done, see below |
| 12 | Uploads: pause, another try, time left, going on after a reload | Done, see below |
| 13 | Recent files on Home, more details beside a file and in the trash | Done, see below |
| 14 | Script that gives the files back without the server | Done, see below |
| 15 | Every page checked for accessibility; uploads interrupted at every part, with 2 GB | Done, see below |
| 16 | Release 0.3.0 as a test version | Done: [release notes](RELEASE.md), [installation](INSTALL.md), see below |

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
| Afterwards | No old session or device. Nobody can sign in before `open-server`. Everybody chooses a new password. Passkeys and mail addresses are removed, because one that somebody gave up since the backup would be back |

## Worker and pages

| Topic | Behaviour |
|---|---|
| Worker | Own process and container, same code. Takes one job after the other from PostgreSQL. Only it reaches the backup disk. Killed in the middle: the job is noted as interrupted, a planned backup starts again at once, after the third time only every hour |
| Time | Every day at one hour, in the time zone of the administrator, also with half hours and clock changes. Missed because the machine was off: runs when it is on again. Failed: again after an hour |
| What stays | The newest complete backup of each of the last 7 days, 4 weeks and 12 months that have one. Incomplete ones for a week. A backup that was complete and lacks a file now keeps its place, next to the newest undamaged one of that time. Nothing is removed as long as there is no complete one. Content goes only if the lists of all remaining backups could be read |
| Check | Once a week the newest complete backup is read completely, or on request |
| Warnings | On the home page and by mail: failed, not complete, damaged, no complete backup for 48 hours, or a worker that does not run. Sent by the API, so also when the worker is dead. The same kind once a day |
| Restore onto a new server | Setup code and recovery key. Only the browser that entered them can look at who has access and open the server; another one can take over with a new code and the key |

## Going back on the running server

| Topic | Behaviour |
|---|---|
| Copy | A second schema in the same database. The server keeps running. Content is stored once for both, so only what the server lacks needs space |
| Check | Every file is read from the backup to its end and compared on the server. What is damaged or missing on the server is repaired from the backup, logged and mailed. If a file is right in neither place, it is named, and replacing needs an extra confirmation |
| Before replacing | Number and list of changes that would be gone, files that come back, deleted workspaces that come back, rights that stay withdrawn |
| Replacing | One database transaction. Files come from the copy. People, roles, passwords, second factors, passkeys, memberships, settings and the audit log stay as they are now. Everybody signs in again |
| Needs | A passed check, the typed server name, a recent sign-in, an administrator who still is one when it happens, and a worker that is free within two minutes |
| Removed people | If their files were deleted with them, the files come back under a disabled account that no password opens. Files that were given to somebody stay with that person |
| Deleted workspaces | Come back to those who owned them when they were deleted, otherwise to the administrator who replaces the server. Other members are invited again |
| The replaced server | Kept in its own schema until it is deleted. It can be put back the same way |
| Trash | Comes back too, and stays for another 30 days |
| New readers | If files come back into a place where people were added since, the page names both |
| Deleting content | Only when neither the server, nor the copy, nor the replaced server names it |
| Monthly test | The newest complete backup is restored into a copy by the clock and deleted again. After a failure: a mail, a note on the home page, again after a week. No passed test for 40 days: a warning |

An independent reviewer looked for lost data and returned rights. No P0; 3 P1, 8 P2 and smaller points.

| Class | Finding | Fix |
|---|---|---|
| P1 | One lost file made "put it back" impossible, and the message advised deleting the kept server | It is put back anyway, and the number of missing files is logged |
| P1 | An owner who had been thrown out got a deleted workspace back | The owners at the moment of deletion are recorded and used |
| P1 | What came back in the trash was deleted for good minutes later | It gets 30 new days |
| P2 | A leftover test copy, or a clock that was once ahead, stopped the monthly test | Leftovers are removed, the future is ignored, 40 days without a test are told |
| P2 | Repairs before an interruption were not reported | Kept in the note until they are told |
| P2 | A long audit log made everybody wait | The table moves instead of being copied |
| P2 | A running clean-up of the database stopped the replacement | It is ended first, while nobody waits |
| P2 | Files came back in front of new members, and lost trash was not named | Both are shown before |
| P2 | One file damaged everywhere blocked every backup | Named, and accepted by hand |
| P3 | Success told as failure after a crash; parts of files left behind; acting on an old page; notes left after undoing an upgrade | Fixed |

These fixes were checked by tests and by us, not by the reviewer again.

Known limits: After putting the server back, workspaces and disabled accounts that came with the copy stay, empty. A renamed or moved folder counts as one change, not the files in it. The copy cannot be browsed. The list of changes shows names of files of other people to administrators, as designed; looking at it is logged.

## More than 5 GB

| Topic | Behaviour |
|---|---|
| No limit | Daily backup turned on, disk and confirmed key, a backup that ended in the last 72 hours, one passed restore test with this backup disk |
| Limit of 5 GB | In every other case, also after a restore onto a new machine until its backup works |
| One bad night | A warning only, also while the backup of the next night still runs |
| Damage on the backup disk, or more than 10 files that the server cannot read | Does not count. Fewer are named in the audit log and the mail, and stop nobody |
| Limit returns while more is stored | No new files and no new versions. Reading, renaming, deleting and going back still work. The warning says so |

An independent reviewer looked at this and at the fixes of the last review. No P0 or P1; 4 P2 and smaller points, all changed. Of the 11 earlier fixes 10 were right, one was only half done.

| Class | Finding | Fix |
|---|---|---|
| P2 | One unreadable file of one person stopped the uploads of everybody after two days | Up to 10 count as a warning, are named, and can be repaired by uploading again |
| P2 | After one missed night uploads stopped until the next backup had ended | 72 hours, counted from the end of a backup |
| P2 | Each upload added up all files of the server, while all others waited: 0.4 s with 200,000 files, and refused requests when many came at once | A running total for each space; every server test compares it with the files at its end |
| P2 | Earlier content and trash came back in front of new members without being named | Counted too |
| P3 | Limit without a reason on the page; a test without any file, or on another disk, counted; a false alarm about the worker with very many files; a test that failed when two backups fell into one second | Fixed |

These fixes were checked by tests and by us, not by the reviewer again.

Measured with `npm run test:large` on 24 December 2026, real containers, files and backup on two SSDs. 24.4 GB in 100,526 files: 100,000 small ones, 525 of 20 MB, one of 8 GB. All made up, and deleted afterwards.

| Step | Time |
|---|---|
| First backup, 16.4 GB | 10 min |
| Check and restore test, by themselves | 7.5 min |
| One file of 8 GB: sending, finishing | 48 s, 21 s |
| Second backup, only the new file | 59 s |
| Backup without changes | 18 s |
| A copy beside the server | 6 min |
| Replacing the server | 7 s |
| Machine lost: everything back and running, each file compared | 10.5 min |
| Longest wait for somebody who opens a folder meanwhile | 0.1 s |

Small files set the pace, about 160 to 170 a second: an earlier run with 200,000 of them needed 20 minutes for the first backup. With a million, expect about two hours for the first one, on a hard disk more. This is calculated, not tried.

A backup disk that fills up: 15 tries with 0 to 200 KB of room. Each backup was either complete or refused with the reason, the newest good one always stayed whole, and the next one worked when there was room again.

Memory: the same run with 12 GB passed with 512 MB each for server and worker, at the same speed. Not tried: hundreds of GB, a million files, a hard disk, a real power cut.

## Older versions

| Topic | Behaviour |
|---|---|
| What is kept | Every content a file had, for 90 days after newer content took its place. The current one always stays, however old it is |
| Bringing one back | It becomes current as a new version. Nothing is overwritten, so it can be undone the same way |
| Who | The owner, in a workspace all members. Moving a file into a workspace shows its history to the members; the page says so |
| Storage | They count towards the limit of the space, as before |
| Going back to a backup, new machine | Older versions and trash get their full time again |

Not for people with whom a file was shared: what it said before is not part of the share.

Different from the design: a tab "Activity" is not there, because there is no activity log for files yet.

## Sharing

| Topic | Behaviour |
|---|---|
| Who may share | The owner of the files, in a workspace its owners and managers. Nobody can pass on what was shared with them |
| With whom | People of this server, and workspaces one is a member of. Whoever joins or leaves the workspace gains or loses access |
| Can view | Open folders and download. No older versions, no names of folders above |
| Can edit | Also upload, new folders, rename, move and delete inside the shared folder, or new content for one shared file. Not: the shared item itself, or taking something out of it. It counts towards the owner's storage, and goes into the owner's trash |
| End | At once, also for an upload that is running. By hand, by a date, when the item is in the trash, deleted or moved to another space. The person can leave too |
| Former managers | What they shared from the workspace ends together with their role, and does not come back with it |
| Whoever leaves a workspace | Shares of its files with this person end too |
| Public link | For looking and downloading only. 192 random bits, stored as a hash, so it is shown once. Not in the logs of the web server. Ends when its item goes into the trash |
| Password | In the body, never in the address. Opens this link for an hour in this browser. Changing it locks everybody out. Before it, not even the name is shown |
| Rules of the server | Links on or off, longest time, password required. At first: on, 90 days, optional. Turned off, all links stop at once |
| Disabled person | Their public links stop. What they shared with people stays, because the files are still there |
| Going back to a backup | Shares stay as they are now; ended ones do not come back. Public links end. The page names the shared items through which people get to see more files than now |
| New machine | Public links end. The page "Who may still have access" lists all shares |

Different from the design: "Copy link" works only while the dialog that made the link is open, because the link is not stored; later there is "New link". No "Save to my cloud" and "Report this content" on the public page yet.

Whoever may edit can put things into a folder that is shared with more people, or has a public link. That is not prevented, because the content could be copied there anyway.

An independent reviewer tried to break versions and sharing. No P0; 1 P1, 6 P2, 6 P3. No way was found to files outside a share. All are changed, except that editors can publish, which is described above.

| Class | Finding | Fix |
|---|---|---|
| P1 | A backup from before the version history, restored onto a new machine, lost older versions at the first clean-up | Their 90 days begin with the upgrade |
| P2 | Going back did not name files that had been taken out of a shared folder, or that a new member of a workspace would see | Compares what each share shows then and now |
| P2 | An unfinished upload of somebody whose share had ended took up the owner's storage for days | It goes with the share, and everybody can cancel their own |
| P2 | An older share kept somebody inside who was removed from the workspace | It ends with the removal |
| P2 | Wrong passwords of one person locked a link for others | Counted for each link and address |
| P2 | A folder with 20,000 shared items stopped the server for 8 s; the page for going back took 1 s more for each share | Both are worked out once |
| P3 | An upload in its last step after leaving a workspace; a link that came back out of the trash; the ID of a folder in an error; a link in the error log; a list cut at 1,000 | Fixed |

These fixes were checked by tests and by us, not by the reviewer again.

Devices hear about shared folders through the list of changes, see below.

## List of changes for sync apps

For apps on computers and phones. There is no such app yet; a sync client in the tests plays its part.

| Topic | Behaviour |
|---|---|
| What to keep in step | `GET /sync/scopes`: every space, and every file or folder that was shared with this person. A shared item inside another one with the same rights is not listed twice |
| Changes | `GET /sync/changes?space=` or `?item=`, 500 in one answer. One change of any size is cut into pages. Apply them together when `hasMore` is false, and then drop every item whose folder is not known: it went away in between |
| Deleted | Only the ID, no name. Everything inside is gone too. What comes back is sent with everything inside |
| Shared folder | Only what lies in it. What leaves it is gone, without saying where to. What comes in is sent with everything inside. A share that ended is missing in the list and answers 404; the app removes the files and forgets its position |
| Position (cursor) | Encrypted, and only for this person and this place. It tells a guest nothing about how much the owner does elsewhere |
| Load | Two requests of one person and six of everybody run at the same time. The others wait their turn |
| 410 `START_OVER` | The share was ended and made again, or the position cannot be read: ask from the beginning and compare |
| 410 `GENERATION_CHANGED` | The server went back to a backup: compare everything, delete nothing on the device. `GET /server-info` names the generation without a sign-in. Apps send the one they know as `X-Server-Generation`, so that old notes are not carried out |
| Not up to date | Renaming and moving take `expected` (name, place, version), deleting takes `?version=`. If something else is there now: 409 `ITEM_CHANGED` with the present state |

Measured with 200,000 files: a new device learns all of them in about 11 seconds, a guest with a small folder among them in 6, one change takes 0.1 seconds.

Known: a guest can receive the ID of something deleted that they never saw, for example when old trash of a shared folder is emptied. It is only an ID, without a name. Deleting a folder does not ask whether something inside is newer than the device knows; it goes to the trash and stays there for 30 days. Apps have to ask regularly, the server does not call them yet.

Independent review of this part, on 25 December 2026. No way to files outside a share and no lost data were found:

| Class | Found | Now |
|---|---|---|
| P1 | An app kept a file when a folder above it went away between two pages | Rule for apps: drop what lies in a folder that is not known |
| P1 | Putting back the database copy from before an update did not change the generation, so apps missed changes without knowing | Fixed |
| P2 | A guest heard about every later change to something that had left the shared folder | Fixed, told once |
| P2 | After going back to a backup, a guest got "share ended" instead of "compare everything" | Fixed |
| P2 | One person could make everybody wait with many requests | Fixed, they take turns. With 40 requests at once others waited at most 0.19 seconds instead of 1.5, with 200 it was 1.3 instead of 7.5 |
| P3 | IDs of deleted items that a guest never saw; notes about moves are kept as long as the item | Known, described |
| P3 | A request that passed the generation check just before the server is replaced could still run afterwards | Suspicion, open |
| Tests | Six places could be switched off without a test noticing | Tests added |

The fixes were checked with the reviewer's own tests, but not reviewed again.

## Several items, folders, search and viewer

| Topic | Behaviour |
|---|---|
| Several items | Select with checkboxes, Shift or "all"; Escape lets go. Move, copy, download, delete. Each item is a change of its own: if one fails, the page names it with the reason, and the others are done |
| Taken name | Nothing is replaced without asking. Skip, keep both (with a number), or replace: then the item that was there goes to the trash |
| Copy | Content is stored once, but counts towards the storage of the place it goes to. Without older versions and shares. Whoever may look at something may also copy it. At most 50,000 items at once, and no more copies into a place that has had two million |
| Download | A folder or a selection as one ZIP file, made while it is sent, without a copy on the disk. Not compressed, so the length is known, and a download that was cut off is noticed. Access is checked again when it begins. Also on the page of a public link |
| Unreadable file | The ZIP download fails instead of looking complete. The log of the server says why |
| Depth | Folders can lie inside each other up to 100 levels |
| Heavy work | Of one person only one copy or move, one packing and two searches run at a time; the others wait without a database connection. A search ends after 10 s |
| Upload | Whole folders, chosen or dropped. Empty ones only when dropped: the button of the browser does not name them. A folder that is there is used, not doubled. "Do the same for all others" answers the question about taken names once |
| Search | By all words of the name, everywhere the person may go: own files, workspaces, shared items. Not in the trash. Filters: type, date, place. They stand in the address |
| Viewer | Pictures, video, sound, plain text (the first 512 KB) and PDF. Arrow keys go on, Escape closes. Everything else offers the download |
| Harmful files | HTML is shown as text, SVG only as a picture. Only PDF files open inside a page, with a fixed type, and only inside our own pages. A file is never opened as a page |

Measured with 200,000 files of one person on this machine: a search took 0.2 to 1.1 s. Copying a folder with 40,000 files took 5 s, and changes in the same space wait for that long. A ZIP file of more than 4 GB was opened with two other programs (`unzip` and Python).

Different from the design:
- There is no filter for the owner; "Where" has "Shared with me" instead.
- The viewer keeps the address of the folder and adds the file (`?open=`), instead of an address of its own. It has no separate origin; the rules above take its place. Office files are not shown.
- No "New folder" inside the box for moving, no shares for several items at once.
- Phones cannot choose whole folders.

Not tried: Safari, Firefox, and opening the ZIP files on Windows and macOS.

An independent reviewer tried to break these parts. No P0; 2 P1, 4 P2, 5 P3. No way was found to files outside a share, and two stress runs with copying, moving, replacing and deleting at the same time lost nothing. All are changed.

| Class | Finding | Fix |
|---|---|---|
| P1 | With a large trash a search could take 15 s and more, and a few of them would have stopped the server | Another query, with an end after 10 s |
| P1 | Very deep folders, made quickly by copying, used 1 GB of memory for one download | At most 100 levels, and a limit for the length of all names |
| P2 | Many copies or searches of one person took the database connections of all | They take turns |
| P2 | Copies of folders and empty files filled the database, because they take no storage | Copies stop at two million items in one place |
| P2 | In the box for moving, another folder could be opened while it ran, and "Replace" then worked there | The place is fixed with the first click, and the buttons are off |
| P2 | Closing the box while it ran hid what had failed | It stays open until the answer is there |
| P3 | "For all others" stayed ticked; a renamed file kept its old type; earlier results were lost when a later part failed; "Replace" could meet another file than the one asked about; empty folders promised for the button | Fixed; the last one is described |

These fixes were checked by tests and by us, not by the reviewer again. Still possible: somebody who sends many single changes to a place, while a large copy runs there, can keep others waiting for some seconds.

## Grid, small pictures and favourites

| Topic | Behaviour |
|---|---|
| Grid | The same order and selection as the list. The choice is kept for the account. What is needed for one item (share, rename) is offered when it is selected |
| Small pictures | JPEG, PNG, WebP, GIF and AVIF, up to 100 MB. At most 512 pixels wide or high, turned as the camera was held. What the camera noted, such as the place, is left out. Everything else shows its icon |
| When | Made when somebody first looks, and only for what is in sight. Kept beside the content, not in the backup, and not counted as used storage. When the disk is almost full, they are shown but not kept |
| Who | The same rule as for the file, asked each time. If a share ends, its small pictures end too, also in a browser that has them already |
| Deleting | They go away together with the content |
| Harmful pictures | Read in a process of its own that is given no settings and no passwords. It is ended after 20 s. The system gives it no more than 600 MB, whatever the file asks for. Only these five kinds are opened, whatever the name says. Refused from their size alone: more than 300 megapixels, or 40 where all of it would lie in memory (everything but plain JPEG), or 16 for AVIF |
| Heavy work | At most three at a time, two of one person. Whoever has the fewest running comes next, so long lists do not hold up the others |
| Old processors | If the library does not run, everything else works, with icons |
| Favourites | Files and folders from everywhere, up to 1000. Only the person sees them. They give no access: what cannot be opened any more is not shown, and does not count once the limit is reached. They move along into another workspace, wait while something is in the trash, and survive going back to a backup |

Different from the design:
- The server makes the small pictures itself, not the worker: they are needed at once, and the worker may be busy with a backup for a long time. They still run in a process of their own.
- `GET /files/{id}/preview` has one size. Favourites have their own address, `GET /favourites`.
- The cards have no menu; the bar above has the actions.

Known limits: no small pictures for HEIC (photos of many iPhones), because the library leaves it out for patent reasons, and none for video, PDF, Office files and SVG. The page of a public link shows icons only. The process is given no passwords, but runs under the same user as the server. If somebody found a gap in the library, it could still read files on the disk and the settings of the server: keep it up to date. Stars are not part of the changes for sync apps. A folder with 5,000 items takes about 2 s to open as a grid, and 4 s to go back to the list.

An independent reviewer tried to break this. No P0, and no way to a picture or file without the right. 1 P1, 3 P2 and smaller points; all are changed.

| Class | Finding | Fix |
|---|---|---|
| P1 | A PNG of 780 KB with hidden texts made the process use 3.9 GB of memory | A hard limit by the system, and lower limits for the size |
| P2 | File names had no room in the list on tablets and small laptops. Older than this part, but made worse by the star | Columns go by the width of the list itself |
| P2 | Marks in a share that had ended were not shown, but used up the limit | They are removed when the limit is reached |
| P2 | Two people with long lists kept a third one waiting to the end | Turns go to whoever has the fewest |
| P2 | A failure that was not the fault of the picture was remembered for an hour, for everybody | Only what the library itself refuses. Otherwise a minute |
| P3 | A waiting picture was given after the share had ended; leftovers after a crash; marks taken away came back with a backup; a mark on something just deleted; a star shown wrongly by a late list; no second try after a failure; a click on the picture did nothing; slow selection with thousands of items | Fixed |

These fixes were checked by tests and by us, not by the reviewer again.

## Search inside files

| Topic | Behaviour |
|---|---|
| Which files | Text, HTML, PDF, Word, Excel, PowerPoint and OpenDocument. Only the current content, not older versions |
| Finding | All words have to be in the name, or all inside the file. Inside, the beginning of a word is enough. Files whose name fits come first; the others say "In the text" |
| Languages | Every script that puts spaces between words, without a list of languages. In PDF files the letters are put into the order in which people type them. Tried with Tamil, Hindi, Bengali, Malayalam, Telugu, Gujarati, Sinhala, Arabic, Hebrew, Greek and Russian, in files printed by Chromium |
| Who | The same rule as for names: only what the person can open |
| When | The worker reads new files one after the other, the newest first, also beside a long backup. Until all are read, the page says so |
| What is stored | Each word of a file once, in the database, without order. No sentences, so results show no extract. It goes away together with the content |
| Backup | The words are not in it. After a restore onto a new machine the worker reads all files again; after going back on the running server only those that it does not know |
| Harmful files | The same kind of process as for pictures: it is given no settings and no passwords, gets at most 600 MB of memory, and is ended after 30 s. A second try comes ten minutes later, then the file is left alone until the same content is uploaded again |
| Trouble with the disk | Is not blamed on the file: it is tried again every hour, and at once after a repair |
| Better readers later | Read everything again by themselves |
| Limits | The first 20 MB of a text. PDF and Office files up to 100 MB, and of an Office file at most 100 MB when it is unpacked: with more, only the parts that fit. Of a very long PDF what can be read in 15 s. About 900 KB of different words |

Measured with 200,000 files, half of them with words: 0.3 to 0.7 s for a search, also for a word that is in all of them.

Known limits: no scanned pages (they are pictures), no old Office files (.doc, .xls, .ppt), no protected PDF files, no mails or e-books, and no files without an ending. Dates in Excel files are only found as the number that Excel stores. Chinese, Japanese and Thai have no spaces between words, so only the beginning of a whole passage is found. The words can be read by whoever can read the database, as the files can by whoever can read the disk.

An independent reviewer tried to break this. No P0, no access to words of others, and every harmful file stayed inside its limits. 3 P1, 6 P2 and smaller points, most of them words that got lost; all are changed.

| Class | Finding | Fix |
|---|---|---|
| P1 | In PDF files many words in Tamil, Hindi and other Indian scripts were lost, and Arabic was stored backwards | Another library, PDFium, and the place of each letter on the page decides |
| P1 | Word: the first word after a picture or in a text box was lost | Only real text is taken, and every paragraph ends a word |
| P1 | Excel files of some other programs gave no words | The first part of the names in the file does not matter any more |
| P2 | One problem with the disk hid a file from the search for ever | Tried again |
| P2 | Improvements would not have reached files that were read before | The number of the reader is kept |
| P2 | Texts over 20 MB could lose all letters outside English; `&uuml;` cut words in HTML; an older version that came back was not read; very large Excel files gave nothing at all | Fixed |
| P3 | Deleted text in OpenDocument files; a word longer than 64 letters ignored; an error for a strange sign; a first run that held up others for seconds; two workers reading the same file; content that was deleted and came again meanwhile | Fixed |

These fixes were checked by tests and by us, not by the reviewer again. Not tried: files saved by Microsoft Office or LibreOffice themselves; they were made with other programs in the same formats.

## Tags

| Topic | Behaviour |
|---|---|
| Whose they are | Each place has its own: those of the personal files are private, those of a workspace belong to all its members |
| Using them | Every member can add tags, also new ones, to one or many files and folders. Only what was changed in the box is saved, so two people do not undo each other |
| Changing them | Renaming or deleting a tag counts for everybody, so in a workspace only owners and managers can do it. The files stay |
| Finding | "Favourites and tags" lists everything with a tag. The search has a filter for them |
| Shared folders | Guests do not see tags, cannot set them, and cannot ask for them: a name can say something that the share does not. The same for copies that they make |
| Moving and copying | Within one place the tags go along. Into another place only those that exist there by the same name, so that private words do not end up in a workspace |
| Trash, backup | They wait with the item in the trash, and end when it is deleted for good. Going back to a backup brings the tags of that time |
| Removed people | If their files are given to somebody, their private tags are deleted. Going back to a backup does not bring them back there |
| Limits | 200 tags in one place, 20 on one item, 100 characters |

Measured with 200,000 files, half of them with one tag: the list of tags took 0.1 s, with 100,000 tagged items in the trash 0.3 s, and everything with that tag 0.3 s.

Different from the design:
- `POST /tags/assign` with what to add and what to remove, for several items at once, instead of `PUT /files/{id}/tags` with the whole list.
- Tags have no colours. A tag on a folder does not count for what lies inside.
- Tags are not part of the changes for sync apps yet.

Known limit: whoever joined a workspace since can read its old tag names after going back to a backup. The page before going back names the new members and files, but not the tags.

An independent reviewer tried to break this. No P0 or P1, and no way to see or change tags without the right. 4 P2 and smaller points; all are changed.

| Class | Finding | Fix |
|---|---|---|
| P2 | One request with 200 tags for 1000 items kept a workspace busy for 11 s, and some at once took all connections | At most 20 tags to add, and people take turns |
| P2 | With a large trash the list of tags took up to 9 s | Another query |
| P2 | Private tags of a removed person were readable for whoever got the files | Deleted, also after going back to a backup |
| P2 | A tag typed before the list had arrived was lost | It stays |
| P3 | Closing the box while it saves; an error in the middle of very many items; a tag deleted meanwhile; the lost place of the keyboard; names that look the same; no more than 10,000 results; some rules without a test | Fixed |

These fixes were checked by tests and by us, not by the reviewer again.

## Backup to S3 storage

| Topic | Behaviour |
|---|---|
| Where it is set | In `.env`, like the disk. So an empty machine finds its backups in the same way, and the key of the storage is neither in the database nor in a backup, nor on any page |
| The same engine | `place.ts` is what the engine needs from a place: list, read, write, rename, remove. A disk and S3 do it each in their way. Format and encryption are the same |
| No new library | The signature and the few requests are our own code, `s3.ts`. All calls go through `packages/safe-http` with its rules for addresses. New there: a client for large and many requests. It keeps connections, and ends a request when nothing moves, not when it is long |
| Large files | In parts of 16 MiB, all the same size, because some services insist on it. What interrupted uploads left is removed with the next clean-up |
| Sure that it arrived | The checksum of every part is in the signature, so the service compares it. At the end of a backup the list of the storage is read anew |
| Is it there already? | The list of all content is read as a whole, not one question for each file |
| No answer | Six tries; 25 tries in about 20 minutes while files are on their way. Then it is trouble with the storage, never "missing" or "damaged": nothing is set aside or removed. A restore test goes on the next day |
| Only the words of S3 count | "Not there" only with the code of S3 for it, a copy only with its result. A page of something in between is trouble on the way |
| Taking over the backups of the old machine | S3 cannot rename a folder. So the new server goes on in the same one, and puts its mark beside it. Before writing, deleting and finishing, a server looks whether the mark is still its own |

Tested with a small S3 server of our own in the tests, which checks every signature by itself, breaks lines, gives errors and half answers, and against SeaweedFS in a container. The signature is compared with the examples of Amazon. Not tried with a real provider.

Another reader who had not written it (another Claude, without changing files) looked for ways to lose backups. No P0, 2 P1, 8 P2, 12 P3.

| | Found | Now |
|---|---|---|
| P1 | Taking over copied everything and deleted the old without looking again. A clean-up at the same time could have removed the copies | Nothing is copied any more, and choosing a place waits for running backups to end |
| P1 | A wrong character in the key or region ended the worker after a minute | Said on the page |
| P2 | A backup whose report could not be read once stayed unknown; a finished one lost its report when an old name could not be removed; a strange 404 meant "not there"; any 200 meant "copied" | Changed, with tests |
| P2 | Too little patience for files of hours; a failed restore test waited a week; buckets with a lock refused; large copies ran out of time | Changed. Locks not tried with a real provider |
| P2 | The audit log called a check "damaged" when the storage did not answer | "Check did not work" |
| P3 | Lists that never end, memory for a million files, lost answers, rights of the key, sentences that were not exact | Changed |
| P3 | A removed list could come back after a power cut, also on a disk | Written to the disk before content goes |

These fixes were checked by tests and by us, not by the reviewer again.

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

Without a test of their own: the third interruption in a row, a job that hangs on a dead disk.

Known limits: only one place, a disk or S3.

## Compared with the approved design

On 26 December 2026 everything built so far was compared with the design, by reading. 16 of 17 features and 21 of 23 pages are there. Missing completely at that time: notifications and their settings; they are described below.

Done since:

| Topic | Now |
|---|---|
| Lists after an error | Home, trash, files, shared items, workspaces, people, audit log, devices and the box for sharing say that they could not be loaded. Before, some of them said they were empty |
| Restoring from the trash | If the folder is gone, the server asks for another one: 409 `FOLDER_GONE`, then `POST /trash/{id}/restore` with `parentId`. Before, the item went to the top folder without a word |
| Setup | Shows whether the daily backup really works |
| Content that the database does not know | For example after a crash between two steps. Looked for once a day, and deleted when the running server has found it on seven days. More than 20 such files are never deleted by themselves: administrators are told on Home and by mail, and decide with a command. Files with other names are left alone |
| Data folder on another machine | NFS, SMB and the like: the server does not start, changes neither folder nor database, and restores nothing into it. Backups may lie there |

Different from the design: unknown content waits for seven days on which the server runs, not for one. If somebody starts the server with an older copy of the database by mistake, all newer files look like this, and there has to be time to notice.

It is never deleted while a backup or a copy is being made, while a restore onto this server is not finished, or while a restored copy, the replaced server or an unfinished upload needs it.

An independent reviewer looked for a way to lose content that somebody needs, also with 40 races against uploads of the same content. None was found, and no P0. All findings are changed.

| Class | Finding | Fix |
|---|---|---|
| P1 | The week also ran while the server was off, or when its clock was corrected. Started again after a week with an older database, it would have deleted everything newer at once | Days on which the server has looked are counted, and a gap starts again |
| P2 | Only a line in the log told about it, and thousands of files were treated like one | From 21 files on nothing goes without an administrator |
| P2 | The network folder was refused only after the database had been upgraded, so the older version did not start either | Refused first |
| P2 | One folder that cannot be read stopped the clean-up and the warnings about backups | It runs last, and by itself |
| P3 | A restore by command onto a network folder; very many unknown files; seven more places in the pages with a wrong text after an error | Fixed |

These fixes were checked by tests and by us, not by the reviewer again.

Known limits: a network folder is recognised by its kind, as Linux names it. One that hides behind a general name (`fuse`) or a virtual machine is not noticed. Windows folders under WSL are refused too. Not tried with a real NFS or SMB server.

Later: small additions such as "Undo". For sync apps (M04): protection against the same request sent twice.

## Notifications

| Topic | Behaviour |
|---|---|
| What | Something was shared with me, by a person or through a workspace. Somebody added me to a workspace. For administrators: trouble with the backup and the disk |
| Where | Behind the bell on every page, with the number of unread ones. Asked for every minute, and when somebody comes back to the page |
| Opening one | Leads to the shared folder, to the file in the list "Shared", to the workspace, or to the backup page |
| What is stored | Which share or workspace it is about, never a copy of the name. So it always says what is true now, and is gone together with the access, in the trash too |
| Settings | For each kind: in the app, by mail. At first all in the app, and only backup problems by mail |
| Mail | About shares and workspaces at most one of each kind in a quarter of an hour. Before each one it is checked again whether it still holds. Names that look like a link or an address are left out. Mails that protect the account (password, address, devices) cannot be turned off |
| Kept | 90 days, and of each kind the newest 200, so that many shares cannot push out a warning about the backup |
| Forgotten tabs | Asking for news does not count as use, so a session still ends after seven days |
| Going back to a backup | They stay as they are now, without those about shares that are gone |

Different from the design:
- No column "Push" and no quiet hours. Push waits for the decision about ADR-023 before M05, and nothing rings yet.
- Conflicts, mentions, calls and approvals come together with these features.
- "New workspaces" was not in the design.
- `POST /notifications/read` marks as read; settings have their own address, `/notifications/settings`.

Known limits: they arrive up to a minute late. Whoever joins a workspace later hears nothing about what was shared with it before.

An independent reviewer tried to break this. No P0 or P1, and no way to read or change anything without the right. 3 P2 and 9 P3; all are changed.

| Class | Finding | Fix |
|---|---|---|
| P2 | With more than 100 notices "Mark all read" left some unread for good | Everything up to the newest one shown is marked |
| P2 | 200 shares of one person pushed a warning about the backup out of the list | Each kind has its own room |
| P2 | On the page "Shared", own shares could stand under "With me" after an error, where the button ends them | Rows of another view are cleared first |
| P3 | A warning could be lost if an administrator was removed at that moment | Mails go first, and the note that it was told last |
| P3 | Mails after the access had ended, or with links in names; a failed mail used up the quarter of an hour | Fixed |
| P3 | Any request could be marked as quiet | Only the question for notices |
| P3 | Lost keyboard focus; a message that stayed; two pages undoing each other's settings; a list that kept loading | Fixed |

These fixes were checked by tests and by us, not by the reviewer again. With 100,000 notices one list took 40 to 70 ms, and 100 at the same instant 1.5 s.

## Better uploads

| Topic | Behaviour |
|---|---|
| Pause and go on | Each one, or all. It goes on from what the server has. The browser reads the whole file again for the checksum, because the file may have been changed in between |
| Server or network away | Four tries within half a minute, then everything waits, and goes on when the server answers again. Nothing fails because of it |
| Other errors | "Try again" for one, or for all. After "no space" what has arrived is kept |
| Time left | From the speed of the last half minute, rounded. Nothing is said in the first seconds |
| After a reload | The browser has forgotten the file. The box shows what is not finished, and asks to choose the file again. Whoever simply uploads the same file to the same place goes on as well |
| The same file | Name, size and time of change must fit. In the end the checksum of the whole file decides |
| File changed meanwhile | During a pause: noticed by the checksum, and nothing is stored. While it is being sent: at the end the whole file is read once more and compared |
| Kept | Seven days, then the server deletes the beginning. "Give up" and "Cancel" delete it at once, "Not now" hides it in this tab |
| Another tab or computer | What is being sent there is not offered. Uploads of apps are not offered either: they go on by themselves |
| Signing out | What has arrived is kept, and offered again after signing in |

Known limits: after a pause or a reload a large file is read once more by the browser, about 50 MB in a second, so 1 GB takes some 20 seconds. Files that another program writes to all the time cannot be uploaded: close the program first. A folder cannot be chosen as a whole to go on; its files can, or the folder is uploaded again, and what is there already is asked about.

An independent reviewer tried to break this. All findings are changed.

| Class | Finding | Fix |
|---|---|---|
| P0 | A file that was changed on the computer during a pause was stored as a mixture of old and new, and shown as "Uploaded". Never released | The checksum is made of the whole file in every attempt, and kept from none |
| P1 | A short outage made a long list fail within moments, with a button for each file | The list waits for the server; "Try all again" |
| P2 | A full disk threw away what had arrived | It stays |
| P2 | Stopped at the very beginning, an upload stayed on the server and took up space | The browser chooses the ID, so beginning can be repeated and taken back |
| P2 | "Not uploaded" for a file that was stored; a chosen file still offered; lost keyboard focus, and no word for screen readers | Fixed |
| P3 | A file that had become shorter stopped everything; slow with 10,000 files; slow list with many uploads; an outdated version tried again for ever; wrong place without the list of workspaces | Fixed |

The reviewer looked at the fixes again. The mixture after a pause was gone in Chromium and Firefox, and the other points were closed. New, and changed since:

| Class | Finding | Fix |
|---|---|---|
| P2 | The same file unfinished in two folders: the first one was taken, not the one that was clicked | The clicked one |
| P2 | "Uploaded" for something that was finished in another tab and deleted since | Begins again |
| P2 | A change while the file is being sent was noticed only at the edges of the pieces | The whole file is compared |
| P3 | Focus after a question; buttons that did not fit on a phone; a shortened file offered again; one hiccup after hours counted as the second | Fixed |

These last changes were checked by tests and by us only. Known: "Duplicate tab" of the browser can offer an upload that is still running in the first one; if it is sent twice, one file is stored.

## Recent files and more details

| Topic | Behaviour |
|---|---|
| Home | The eight files that were changed or shared with me last, from my files, workspaces and shares, with who, when and where. The time is that of the upload, not the date of the file. Opening a file is not noted anywhere |
| Beside a file | A small picture, owner or workspace, place, who changed the content last, who can open it. For a folder: how many files and folders lie in it, and how large they are |
| Trash | Who deleted it, how many days are left, and what becomes free: everything inside, with older versions. The sum stands above. Who deletes a folder for good is told what was deleted from it before and goes too |
| Guests | In a shared folder nobody learns who else works there, or what lies above it |

Measured with 200,000 files: recent files 0.04 s, a folder with 100,000 files 0.9 s, a trash with 100,000 files 0.5 s.

A trash with 100,000 separate items takes a few seconds, and after 20 it gives up with a message.

Known limits: of each place the 100 files that were touched last are looked at, and up to 5,000 if too few of them can be opened. After even larger changes files can be missing for a while. Who deleted something is known only from now on. The tab "Activity" comes with M06.

An independent reviewer tried to break this. No P0, and no way to a name or a file without the right. All findings are changed.

| Class | Finding | Fix |
|---|---|---|
| P1 | With very many separate items in the trash its page took minutes | Another query, an end after 20 s, and one list at a time for each person |
| P2 | After deleting a folder with 100 new files Home was empty and said "Upload your first file" | More is looked at, and another text |
| P2 | Private work of the owner pushed the news of a shared folder out of the list of guests | The same |
| P2 | "Delete for good" named too little for a folder from which something had been deleted before | Named, with its size |
| P3 | Two names for the same share; own requests waiting for each other; a wrong text when another item was chosen; a large folder counted again and again | Fixed |

These fixes were checked by tests and by us, not by the reviewer again.

## Files without the server

| Topic | Behaviour |
|---|---|
| For | The day when the server cannot run any more, but its two volumes are there. `scripts/get-files-out.sh`, described in INSTALL.md |
| Needs | Docker and the image of the database. Nothing of this project, no Node, no network |
| How | The database is copied into a container and started there. The volumes are mounted for reading only. It refuses while the server runs |
| Gives | `Files`, on request also `Trash` and `Older versions`, with a folder for each person and each workspace. Empty folders and dates are kept |
| Checks | Every file with its checksum. Missing and damaged ones are named. A name that the other disk does not take gets another one, and a list. Two names that are one for that disk never overwrite each other. What cannot be reached in the database lies in `Lost` |
| Again | Goes on after an interruption, and repairs what was cut off |

Measured: 20,000 small files in 65 s, so about 300 in a second.

Known limits: the backups are encrypted and need this server to be read. Without the database there are no names, only contents.

An independent reviewer tried to break the first version. All findings are changed.

| Class | Finding | Fix |
|---|---|---|
| P1 | With workspaces named "Same", "Same" and "Same (2)" one file overwrote another, and the script said that all was right | Names with a part of the ID, and a check that no two files are one on the disk, also for disks that do not tell "a" from "A" |
| P2 | Files that cannot be reached in a damaged database were left out in silence | `Lost`, and a line for those without content |
| P2 | A closed terminal, Docker without an answer, a full disk here or there: misleading messages, or no list of what is missing | Each has its own message, and the list always comes |
| P2 | Very slow with many damaged files, or without the statistics of the database | Fixed |
| P3 | Folders inside each other, short paths, a second run with other options, files that belonged to root | Fixed |

These fixes were checked by a test with a real server and by us, not by the reviewer again. Not tried: real FAT, NTFS and network disks, Docker without root.

## Accessibility

`tests/e2e/accessibility.test.ts` opens every page of `app.routes.ts` with something in every list, and also boxes, menus, errors and the size of a phone, in light and dark. The rules are those of WCAG 2.2, levels A and AA, as far as `axe-core` can check them. A page that is added without being looked at makes the test fail.

| Found | Fix |
|---|---|
| Escape did not close any box of `DialogComponent`, against the design. Angular reads a result of `false` as "do not" | Fixed. The test closes the boxes with Escape |
| Blue and green text on their tints: 4.2 to 4.4 to 1 on the grey background, 4.5 is needed | The two tints of the light theme have 8 % instead of 12 %. **This differs a little from the approved design tokens**, which were calculated on white only |
| Links inside a coloured message were blue | In the colour of the message, underlined |
| Colours faded for people who want less movement | They change at once |
| Small links to a folder were 15 pixels high | 24 |
| Names of four links and buttons did not contain what is written on them; the logo had no name on a phone | Fixed |

A program finds only a part of what matters. A person with a screen reader has not tried it yet; the design plans that for milestone 12.

## Interrupted uploads

`npm run test:uploads` sends 2 GB with the client of the web app through real containers. Not one request gets through undisturbed: cut at the beginning, in the middle or shortly before the end, or everything arrives and the answer is lost. In the middle the page is closed and opened again. Then a smaller file, while the server is killed during every request. In both cases the checksum of the stored and of the downloaded file is right, nothing that had arrived was sent again, and nothing is left behind.

## Release 0.3.0

[evidence/0.3.0.md](evidence/0.3.0.md) holds commit, date, commands and results of one complete run in a fresh clone. Anybody can repeat it: `node scripts/evidence.mjs <file>`. The same tests also run on GitHub, except the update and the 2 GB upload.

**Update from 0.2.0.** `npm run test:upgrade` starts the real 0.2.0 from the history of this repository, fills it, updates it as [INSTALL.md](INSTALL.md) says, goes back, and updates again. People and devices stay signed in, earlier versions of files from before can be opened, a half finished upload goes on, and words in old files are found.

**Installation from nothing**, by hand on 27 December 2026, after INSTALL.md and in a real browser:

| Way | Checked |
|---|---|
| On the server itself | Setup, 30 MB up and down with the same checksum, backup disk, recovery key, first backup, search inside a file |
| HTTPS with Caddy | The file is the same after `down` and `up`; Secure cookie; passkey added and used; invented sender addresses do not avoid the limit for wrong passwords |
| Network address without HTTPS | Sign-in and the same file |

Different from the guide, because of this machine: other ports, a fixed network range, a name of its own, and a backup disk in memory.

Found while preparing it: the image of the server contained all tools for building and testing, although the licence notes said the opposite. Fixed; the image went from 1.1 GB to 0.6 GB.

The first complete run (commit `03811ea`) failed in one browser test. The server begins a check by itself right after the first backup; whoever pressed "Check" in that moment saw a message and a page that stood still. Fixed, with a test for that moment.

## Review of 0.3.0 as a whole

Four independent reviewers read the finished release, each one part: sign-in and access, backup, files and sync, pages and guides. None of them had written it. No way was found to files of somebody else, and no mistake in the encryption. 2,679 random changes with a sync client, and 4,850 changes by six at a time, lost nothing.

| | Found | Now |
|---|---|---|
| P1 | One damaged or lost file on the backup disk made every backup that names it "incomplete". Those older than a week were deleted, together with files that existed only there | A backup that was complete once keeps its place, next to the newest undamaged one of that time. Only one whose list is lost goes after a week |
| P2 | Damage on a backup disk that had become read-only was forgotten at once | Remembered, and copied again as soon as the disk can be written |
| P2 | A backup disk with a read error looked like lost files | The backup stops and says so. Nothing is judged or removed |
| P2 | After `new-server-key` every backup failed, also with a new recovery key | Backups go on with a new recovery key. The guide says that one is needed |
| P2 | A file lost from a backup was not counted if another one had been unreadable when it was made | Counted by name |
| P2 | After a restore, passkeys that had been removed since the backup opened the account, although everybody was to choose a new password | "Ask everybody for a new password" removes passkeys and mail addresses |
| P2 | A new password by mail ended the lock of the second factor, so whoever reads the mail could go on guessing | It does not end the lock any more |
| P2 | Deleting a folder for good took an item with it that lay in the trash by itself | It stays |
| P2 | Looking up a name read the whole table: with 200,000 files and 500 copies of one name, one more copy took 21 seconds | Uses the index |
| P2 | Pages: the back button in Shared showed the wrong list, where "Leave" ended the share of somebody else; a new link lost its end date; a failed delete said nothing; an invalid number was saved as "no limit"; "the same for all others" reached files added later; signing in again deleted a half sent upload; a failed search for people said "Nobody found" | Fixed |
| P2 | Going back to 0.2.0 failed if the backup had been set up since | The guide says what to change in `.env` first |
| P3 | 19 smaller points, among them: a change that waited while its person was disabled was still made; the clean-up worked by an old list; signing out dropped waiting uploads; a page whose code is gone after an update did nothing | Fixed, except the points below |

A fifth reviewer then read only the fixes. One was not finished: if the disk failed for a moment during a check by hand, a good old backup was still removed. Now a backup is looked at again just before it would go. Five smaller points: old damage hid other trouble, a new backup counted as failed because of an old folder, damage found on the command line was not known to the worker, an unreadable old list keeps space from being freed (the warning now names the backup and the command that removes it), and a page that had been left pulled people back. The last changes were checked by tests only.

Nearly all fixes have a test, and twelve are among the protections that are switched off one by one. Without a test of their own: three messages about pages that cannot load, and watching a restored copy after a lost answer.

Known and left open:

- Names that Windows treats as one, such as `report.txt` and `report.txt.`, can lie side by side. To be settled in milestone 04, before there is an app for Windows.

Closed since, in the work on milestone 04:

- "Leave", "Stop" and "New link" ask first. "New link" ends the old link only when the new one is made.
- A public link is made only in a browser, by somebody who confirmed who they are in the last 10 minutes. The same holds for taking away or changing its password and for a later end date. Ending a link and an earlier end date need nothing more.
- If a choice about the look (theme, density, region, list or grid) cannot be saved, a message says so and offers to save it again.
