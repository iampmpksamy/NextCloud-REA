# Changelog

## [0.4.0] - Milestones 04, 06 and 07, test version, January 2027
Sync, calendar, contacts, mail, documents, boards, photos and Talk. A database of 0.3.0 or 0.2.0 is brought up to date at the first start; how to update and go back is in `docs/INSTALL.md`.

### Added
- Other apps can open the files over WebDAV, each with an app password of its own: Settings, Other apps. See `docs/WEBDAV.md`.
- File locks: a program can lock a file while somebody works on it. Others can read it, see who has it, and work on a copy. Owners and managers can end a lock with a reason.
- Library `saxes` 6.0.0 (ISC) with `xmlchars` 2.2.0 (MIT) for reading the XML of WebDAV requests.
- Two versions of one file, after a change in two places at once, can be compared and settled in the browser. The version that is not kept stays as an older version.
- An app for Windows 10 and 11, with a window, an icon beside the clock and an installer, and the sync program for the terminal. See `docs/WINDOWS.md`. It is not signed and not part of the release yet. Libraries `windows-sys` 0.61 and `tauri-winrt-notification` 0.7 (both MIT or Apache-2.0).
- On Windows, files can come only when somebody opens them, and give their space back. `dainas-sync on-demand` and `dainas-sync free`. See `docs/WINDOWS.md`.
- The app can limit its uploads, lets files over 10 MB wait on metered networks, and tells about new shares and workspaces. `dainas-sync run --upload-limit`.
- Signs and a menu in Nautilus and Dolphin, a menu in the Windows Explorer, and the same actions in the app. See `docs/FILE-MANAGERS.md`. New address `/item/<id>` in the web app, which finds an item wherever it lies; with `?show=share` or `?show=versions`.
- Packages for Linux (`.deb`, `.rpm`, Flatpak, AppImage) and a signed folder for their updates can be built. See `docs/LINUX-PACKAGES.md`. They are not part of the release yet.
- Backup to S3 storage instead of a disk, encrypted like there: `BACKUP_S3_URL` and its companions in `.env`. See `docs/INSTALL.md`, Backup.
- Calendar, tasks and contacts in the browser, for oneself and for workspaces, with repeating events, time zones and invitations by mail. Other programs use them over CalDAV and CardDAV. See `docs/CALENDAR.md`.
- Notes: Markdown files in the folder "Notes", stored while you type.
- Photos by the time at which they were taken, and a page for music and videos.
- Activity: who added, changed or shared what.
- Mail: connect mailboxes of any provider with IMAP and SMTP, read, search, answer and send in the browser, with 10 seconds to undo. See `docs/MAIL.md`. Microsoft is not possible.
- A second part of the server, written in Rust, in a container of its own: `services`. Nothing has to be set up for it. Libraries `axum` 0.8, `tokio` 1, `tokio-postgres` 0.7, `deadpool-postgres` 0.15, `async-imap` 0.12, `lettre` 0.11, `reqwest` 0.12, `rustls` 0.23, `mail-parser` 0.11, `mail-builder` 0.4, `ammonia` 4 and smaller ones, all under MIT, Apache-2.0 or ISC. Two that `ammonia` needs are under the MPL-2.0, see `docs/LICENSE-AUDIT.md`.
- Word, Excel and PowerPoint files in the browser, also several people at once, if the administrator turns on an office server (Collabora Online, MPL-2.0, a container of its own). New settings `OFFICE_ADDRESS`, `OFFICE_HTTPS`, `OFFICE_PORT`, `OFFICE_MEMORY`, `OFFICE_HOME`. Libraries `hyper` 1 and `hyper-util` 0.1 (both MIT), which `axum` has used already. See `docs/OFFICE.md`.
- Boards: lists with cards, for oneself or a workspace, moved with the mouse, the keyboard or a button. See `docs/BOARDS.md`.
- App passwords open either files, or calendars, tasks and contacts. Those that exist open files, as before.
- Desktop app: the settings show the licence and where the source code is. Each download of a release names the source of exactly that version.
- Talk: messages between two people and in groups, with files, who has seen them and who is online. See `docs/TALK.md`. Library `tokio-tungstenite` 0.29 (MIT) for WebSocket, used through `axum`.
- Talk: meetings can be planned in a conversation, and put into the own calendar.
- Talk: calls for up to 8 people with voice, camera and a shared screen, from browser to browser. For calls between different networks there is a TURN server to turn on, `infrastructure/docker/calls.yml` (coturn, BSD-3-Clause). See `docs/TALK.md` and ADR-029. Libraries `hmac` and `sha1` (MIT or Apache-2.0), which were there already through others.
### Changed
- A file that takes the name of the deleted folder it came out of no longer leaves an empty folder behind.
- Changing the own password asks whether app passwords should go too. A password that an administrator sets, and going back to a backup, always remove them.
- Deleting a workspace also deletes its calendars, address books and boards. Giving the files of a deleted account to somebody else does not give calendars, contacts and boards.
- Going back to an earlier state on the running server leaves calendars, contacts and boards as they are now.
### Fixed
- If the worker was killed so suddenly that the database did not hear of it, no backup ran any more for up to two hours. The database now notices within half a minute.
- The package that people download holds the files and guides for the office server and for calls.

## [0.3.0] - Milestone 03, test version, 27 December 2026
First release, under the AGPL-3.0. Backup with a tested restore, sharing, older versions and search. A database of 0.2.0 is brought up to date at the first start; how to update and go back is in `docs/INSTALL.md`.

### Added
- Encrypted backup to another disk: every day by itself, while people work, only what is new, with a recovery key. Old backups are tidied up, the newest is checked every week, and problems are reported.
- Restore onto a new machine in the browser, with a review of who may still come in.
- A worker for slow work, in its own container.
- Going back to an earlier state on the running server: first into a copy that is checked, with a list of what would be gone. Rights that were withdrawn since stay withdrawn, and the state before can be put back.
- The owners of a deleted workspace are recorded, so that going back never returns it to somebody who had been removed.
- A restore test every month. It also reads every file on the server and repairs damaged ones from the backup.
- After a restore onto a new machine nobody can sign in until an administrator has looked at who has access and opened the server.
- Sharing with people and workspaces, for viewing or editing, and public links with end date and password. Administrators set the rules for links.
- Several items at once: move, copy, download, delete. Nothing is replaced without asking.
- Folders as a whole: upload by choosing or dropping, download as a ZIP file, also through a public link.
- Search by name in everything a person can open, with filters.
- A viewer for pictures, video, sound, text and PDF, also on the page of a public link.
- List of changes for sync apps: also for shared folders, in pages of any size, and with a sign that the server went back to a backup.
- Renaming, moving and deleting can be bound to the state that a device knows.
- Older versions of a file: see them, download one, bring it back. They stay for 90 days after they were replaced.
- Files as a grid with small preview pictures. The choice between list and grid is kept for the account.
- Favourites: a star beside every file and folder, and a page with all of them.
- `scripts/get-files-out.sh` writes all files with their names into a normal folder, without the server.
- Home shows the files that were changed or shared last. Details name owner, place and who changed a file; the trash says who deleted something, how long it stays and how much becomes free.
- Uploads can be paused, tried again and continued after a reload, and tell how long they take.
- Notifications behind a bell: what was shared with me, new workspaces, and backup problems for administrators. Each kind can be turned on and off, in the app and by mail.
- Tags: private ones for the own files, shared ones in each workspace, with a page and a filter in the search.
- Search inside text, PDF, Office and OpenDocument files, in every script that puts spaces between words.
- Content on the disk that the database does not know is deleted after the server has found it on seven days, never while a backup, a copy or a restore needs it. More than 20 such files stay until an administrator decides.
- An automatic check of every page, in light and dark, against the rules for accessibility that a program can check (library `axe-core` 4.14.1, MPL-2.0, only for tests, not delivered).
- Library `@hyzyla/pdfium` 3.0.1 (MIT) for reading PDF files. It contains PDFium (BSD and Apache-2.0).
- Library `sharp` 0.35.6 for the small pictures. It contains parts under the LGPL, see `docs/LICENSE-AUDIT.md`.
### Changed
- The server does not start when its data folder lies on a network folder (NFS, SMB and the like).
- Restoring from the trash asks for a folder when the old one is gone, instead of using the top folder.
- Node 22.18 or newer is needed for development. The containers bring their own.
- `GET /sync/changes` works with a cursor instead of a number, and names deleted items only by their ID.
- The limit of 5 GB ends when a daily backup works and one was restored as a test. It returns when none was made for 72 hours; files that are there stay usable.
- The space that is used is kept as a running total, so uploads stay fast with very many files.
- A backup that misses files names them in the audit log and the mail.
- Public links end when somebody goes back to a backup or restores onto a new machine.
- After a restore onto a new machine, trash and older versions get their full time again.
- Content is not deleted for good while a backup copies it.
- Escape closes every box again. Animations stop for people who have asked their device for less movement.
- Tinted backgrounds in the light theme are a little paler, so that text on them is easy to read.
- Words in Tamil PDF files are also found where the letters of the font overlap.
- The checksum of an upload is calculated about half as fast again in the browser.
- The image of the server has half the size. Tools for building and testing were in it by mistake; now only what the server needs is delivered.
- "Check" beside a backup shows how it goes on, also when the server has just begun a check by itself.
- Both images contain the licence texts of the libraries in them, see `licenses`.

## [0.2.0] - Milestone 02, test version, 23 December 2026
6DAiNAS Cloud is now a server of its own. **It does not connect to Nextcloud any more, and does not read a database of version 0.1.** Start with empty volumes. For test files only.

### Added
- Setup with a code from the server log; own accounts, administrators and members, storage limits, audit log.
- Files: folders, uploads that continue after a broken connection, rename, move, trash. Changes for sync clients.
- Workspaces with owners, managers and members, each with its own files, limit and trash. Files can move between spaces.
- Second factor with recovery codes, passkeys, and a confirmation before risky actions.
- Outgoing mail, forgotten passwords by mail, confirmed mail addresses, notices about account changes.
- `maintenance.js reset-account` lets a locked-out administrator back in.
- Administrators can remove people and decide about their files, and help after a lost phone. A given password has to be replaced at the first sign-in.
- Audit log with address, result, filters and export.
- Setup steps, several accounts in one browser, connection check, region for dates.
- Apps connect with a code that is approved in the browser, and can be refused there.
- A copy of the database before every upgrade, and a command to restore it.
- A test that kills the running containers and compares every stored file.
### Removed
- Everything that belonged to the connection with a Nextcloud server. The code, tests and documents are on the branches `milestone/01-foundation` and `milestone/02-identity-security`.
### Changed
- Uploads need a SHA-256 checksum. Finishing one twice gives the same answer.
- Uploads go on while other pages are open.
- At most 5 GB are stored in total until backup exists.
- Containers run with fewer rights. `DATABASE_URL` is no longer needed in Docker.
### Security
- See the review table in [docs/MILESTONE-02-PROGRESS.md](docs/MILESTONE-02-PROGRESS.md).
- Addresses in the private network are allowed one by one instead of all together.

## [0.1.0] - Milestone 01 (Unpublished Development Candidate)
### Added
- Reference engineering inventory, evidence matrix, environment audit, and license audit (`docs/`).
- Master roadmap (M01–M12), system/backend/security/sync/AI/platform architecture specs, and 10 ADRs.
- Monorepo setup (`apps/web`, `apps/api`, `packages/ui`, `packages/design-tokens`, `packages/shared-types`, `packages/cloud-sdk`, `packages/nextcloud-provider`, `crates/sync-contracts`).
- Angular 22 PWA workspace with 10 functional Milestone 01 screens, Light/Dark/System themes, and responsive Desktop/Tablet/Mobile layout.
- NestJS 12 API gateway with SSRF-hardened Nextcloud discovery, Login Flow v2 & credentials auth, encrypted HTTP-only cookie sessions, and read-only WebDAV directory & metadata listing.
- Docker Compose configuration, GitHub Actions CI, issue/PR templates, GitHub setup automation scripts, and automated unit/security/integration/E2E tests.
