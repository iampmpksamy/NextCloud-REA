# 6DAiNAS Cloud 0.4.0, test version

January 2027. Calendar, contacts, notes, photos, mail, documents, boards and Talk have come to the files, and other programs can use the server. **Keep a copy of your files somewhere else as well.**

## New since 0.3.0

- **Calendar, tasks and contacts,** for yourself and for workspaces. Programs on phones and computers use them over CalDAV and CardDAV.
- **Mail:** your mailboxes of any provider with IMAP and SMTP, in the browser. Microsoft is not possible.
- **Word, Excel and PowerPoint files** in the browser, also several people at once. An administrator turns on an office server for it, Collabora Online.
- **Boards** with lists and cards, **notes**, **photos** by the time they were taken, music and videos, and a page that shows who changed what.
- **Talk:** messages between two people and in groups, planned meetings, and calls for up to 8 people with camera and shared screen.
- **Other programs** open the files over WebDAV, each with a password of its own. A file can be locked while somebody works on it.
- **Two versions of one file,** after a change in two places at once, are compared and settled in the browser.
- **Backup to S3 storage** instead of a disk.

Installation and update from 0.3.0: [INSTALL.md](INSTALL.md#update). All changes: [CHANGELOG.md](../CHANGELOG.md).

**With the update, some names change:** where Windows takes two names in one folder for the same, such as `a.txt` and `a.txt.`, the younger file gets a number. Nothing is lost.

## What does not work yet

| Missing | Planned for |
|---|---|
| Apps for Windows and Linux | Built, and not part of this release: they are not signed yet. Whoever wants to try them builds them: [Windows](WINDOWS.md), [Linux](LINUX-PACKAGES.md) |
| Apps for Android and iOS, and ringing on a closed phone | M05. Until then: the web page in the browser of the phone |
| Assistant | M08 |
| Signed packages and updates from the page | M10, M12 |

The pages are in English only. Search needs spaces between words, so it does not find words inside Chinese or Japanese text.

## Tested, and not

On Linux with Node 22, PostgreSQL 17 and Chromium: server, database and pages, every route with the IDs of somebody else, every page for accessibility as far as a program can check it, 310 protections switched off one by one, containers killed while saving, backing up and restoring, a full backup disk, 2 GB interrupted at every part, and the updates from 0.3.0 and 0.2.0 and back. Mail was tried with a real mail server (Dovecot), documents with a real office server, calls through a real TURN server. Details: progress of [M04](MILESTONE-04-PROGRESS.md), [M06](MILESTONE-06-PROGRESS.md) and [M07](MILESTONE-07-PROGRESS.md).

**Not tested:** a person with a screen reader, a real phone as authenticator or passkey, the mailboxes of the large providers, calendar programs on real phones, calls between real homes and phone networks, Firefox and Safari, ARM processors, backup disks with FAT or NTFS or on a network, a restore of terabytes, more than a few people at the same time.

## Licence

AGPL-3.0, version 3 only: you may use, change and pass it on. Whoever passes it on, or lets others use a changed version over a network, gives them the source under the same licence. There is no warranty. Full text: [LICENSE](../LICENSE).
