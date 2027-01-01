# 6DAiNAS Cloud 0.3.0 (27122026), test version

27 December 2026. Your files now have a backup that is tested by restoring it, can be shared, and can be found by what is written in them. **Keep a copy of your files somewhere else as well.**

## New since 0.2.0

- **Backup:** encrypted, to another disk, every day by itself. Once a month it is restored completely as a test. Restore onto a new machine, or go back to an earlier state, in the browser. The limit of 5 GB ends when it works.
- **Sharing:** with people and workspaces, for viewing or editing, and by public link with end date and password.
- **Older versions:** kept for 90 days, to look at or bring back.
- **Finding:** search by name and inside text, PDF, Office and OpenDocument files. Tags, favourites, recent files.
- **Everyday:** a viewer for pictures, video, sound, text and PDF, a grid with small pictures, several items at once, whole folders up and down, uploads that can be paused, notifications.
- **For the worst day:** a script that writes all files into a normal folder, without the server.

Installation and update from 0.2.0: [INSTALL.md](INSTALL.md). All changes: [CHANGELOG.md](../CHANGELOG.md).

## What does not work yet

| Missing | Planned for |
|---|---|
| Backup to S3 storage | With 0.4.0 |
| Apps for Windows and Linux, WebDAV for other apps | M04, partly built, not released. Until then: the web page in the browser |
| Apps for Android and iOS | M05. Until then: the web page in the browser of the phone |
| Calendar, contacts, notes, photos | M06, built, not released |
| Mail, documents, Talk | M06, M07 |
| Assistant | M08 |
| Signed packages and updates from the page | M10, M12 |

The pages are in English only. Search needs spaces between words, so it does not find words inside Chinese or Japanese text.

## Tested, and not

On Linux with Node 22, PostgreSQL 17 and Chromium: server, database and pages, every route with the IDs of somebody else, every page for accessibility as far as a program can check it, 228 protections switched off one by one, containers killed while saving, backing up and restoring, a full backup disk, 2 GB interrupted at every part, and the update from 0.2.0 and back. Details: [evidence](evidence/0.3.0.md), [progress](MILESTONE-03-PROGRESS.md).

**Not tested:** a person with a screen reader, a real phone as authenticator or passkey, a real mail provider, Firefox and Safari, ARM processors, backup disks with FAT or NTFS or on a network, a restore of terabytes, more than a few people at the same time.

## Licence

AGPL-3.0, version 3 only: you may use, change and pass it on. Whoever passes it on, or lets others use a changed version over a network, gives them the source under the same licence. There is no warranty. Full text: [LICENSE](../LICENSE).
