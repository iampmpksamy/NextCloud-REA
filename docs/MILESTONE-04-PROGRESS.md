# Milestone 04: progress

Sync for Windows and Linux. Branch `milestone/04-sync`, made from 0.3.0. **Part of 0.4.0, which is prepared and not published yet.** The apps for Windows and Linux are not in it, because nothing is signed yet.

| # | Work package | State |
|---|---|---|
| 1 | One rule for names on all systems | Built: [ADR-024](adr/ADR-024-names-that-fit-every-system.md), migration 13. The owner agreed on 2 January 2027 |
| 2 | Sync program for Linux without a window | Built: [guide](SYNC.md) |
| 3 | Tests with made-up files: several computers, bad line, ended at bad moments | Built, see below |
| 4 | Choosing folders, noticing changes at once, starting with the sign-in | Built and reviewed, see below |
| 5 | Folders that others have shared | Built and reviewed, see below |
| 6 | Window and tray for Linux | Built and reviewed: [guide](DESKTOP.md), see below |
| 7 | Windows | Sync program, window, icon and installer are built: [guide](WINDOWS.md), see below. Not signed: the certificate is up to the owner |
| 8 | WebDAV, file locks (ADR-020, ADR-022) | Built and reviewed: [guide](WEBDAV.md), see below |
| 9 | Packages, signed updates | `.deb`, `.rpm`, Flatpak, AppImage and the signed folder for updates built: [guide](LINUX-PACKAGES.md). Nothing published; the key and the address are up to the owner |
| 10 | Two versions of one file: choosing in the browser | Built and reviewed, see below |
| 11 | Files that come only when they are opened (F-SYN-07), Windows | Built: [guide](WINDOWS.md#files-that-come-only-when-you-open-them), see below |

## How it works

`crates/sync-engine`. Three states are compared: what the server has, what lies on the disk, and what both had when they last agreed. The last one is the journal, a SQLite file in the synced folder itself. If the folder is away, so is the journal, and nothing looks deleted.

| Rule | Why |
|---|---|
| The journal is written after the disk and after the server | After a power cut it knows too little, never too much. What it does not know is compared by checksum and found equal |
| What cannot be read is unknown, not missing | A folder without rights, or a disk with errors, must not delete anything |
| Missing means: missing in two looks | A file can move while the disk is read |
| Every request that changes something names what this device believes | If the server has something newer, it refuses, and the program looks again |
| Files on the disk are exchanged in one step, and the old one keeps a second name in the trash until then | No moment without the file, and a program that writes in this moment loses nothing |
| No request follows a redirect | The key of the device never reaches another address |

A folder that is left out is remembered by its ID. It counts as gone for this computer only: its files take the same way to the trash as deleted ones, but only when nothing in it waits to be sent, and what is missing here is never deleted on the server. Messages of the system about changes only end the waiting; what has changed is always found by looking.

Different from the design: the journal is new, because the draft of milestone 01 was made for WebDAV and went by paths. This one goes by the IDs of the server.

## Tests

`npm run test:sync` runs the real program against a real server.

- Two and three computers: 16 situations, among them both changing, moving and deleting the same things, exchanged names, folders moved into each other, a disk that is taken out, a folder that cannot be read, and going back to a backup
- Ended at each of 17 places in the code, several times, as by a power cut
- A line that loses requests, answers, and halves of both
- Random: three computers and a browser change the same few names while programs are killed. Afterwards all are the same, and every content that a finished run has seen is still somewhere

- Everything that the independent review found, see below

Found by the random runs, and fixed: items that got stuck when their folder had been deleted on the other side; items that had exchanged their names here and waited for each other; new content for a file that had been renamed here meanwhile. Also a file that takes the place of the folder it came out of, and names that differ only in capital letters. In the first case the program even said "In step". After the last fixes 300 runs with new seeds had two failures, both from one case in which a person has to rename a file: the program waited for ever instead of saying so. That is changed too; those seeds and 46 others pass. Now everything that waits is counted, and named when it goes on for long.

## Folders that others have shared

The top folder here is the shared folder on the server. In questions and answers it has its ID, everywhere else in the program it is the top, as in a space. So the same code runs for both, and nothing outside of the shared folder can be named. Whether editing is allowed is asked every minute, and again when the server refuses. For viewing only, another step takes the place of sending: it puts back what was moved, fetches what was deleted, and names what was written here.

If editing is allowed later, the program first puts back what was moved or deleted while it was not, also when it did not run in between.

Tests: 13 situations, the random runs also with a guest at three computers while the owner takes things out and puts them in, and random runs with a guest who may only look.

**Different from the approved design (ADR-021), decided by the owner on 28 December 2026:** the design says that when access ends, the program moves unsent edits to the personal files and removes the rest. It is not done like that: the program stops, says so, and all files stay, as with workspaces. Removing them would not take anything away from a person who wanted to keep a copy, and it could remove files because of a mistake that is corrected a minute later.

## Independent review of the sync program

A reviewer who had not written it looked for ways to lose files, on 27 December 2026. No P0. 4 P1, 7 P2, smaller points; all are changed except the last lines below, and 20 tests of the reviewer were taken over.

| | Found | Now |
|---|---|---|
| P1 | What somebody wrote in the moment in which the program moved or replaced a file was noted as "in step" and never sent | The content is compared again whenever more than the move can be seen in a file |
| P1 | A new name that is no valid text deleted the file on the server and everywhere else | Such a file is recognised and stays where it is |
| P1 | One damaged file on the server, or one that is too large for something in between, stopped all others | It is named and tried again later, the others go on |
| P1 | After a journal had been removed by hand, files could go into the personal files instead of a workspace | What an old journal leaves behind is removed first |
| P2 | A device that was signed out could not be connected again | `connect` brings a new key for the same files |
| P2 | Two files with one name in the trash: the first was lost | Each finds its own place |
| P2 | Written to in the moment in which it was thrown away: the change went to the trash | The change wins |
| P2 | An answer that had got lost was believed later, although the file had been moved or deleted since | It counts only for what this device had sent |
| P2 | A connected folder inside another one grew without end | Refused, and left alone if it comes later |
| P2 | Folders called `x.part` were left out without a word | Only files are |
| P2 | Went to its end when the server went back to a backup during a download, or when a page of something in between answered | Goes on, or waits |

Known and left open: a clock that is far ahead empties the trash of the folder too early; only the first start and once a day are looked at. Not tried: FAT and network disks, a disk that is pulled out in the middle of a round, a real keyring in the tests, 100,000 files. The changes after the review were checked by tests only.

## Independent review of choosing folders

A second reviewer looked at choosing folders, watching, starting by itself and the fixes above, on 27 December 2026. No P0. 1 P1, 4 P2, 6 smaller points; all are changed, and 18 tests were taken over.

| | Found | Now |
|---|---|---|
| P1 | Ended while a folder was left out, for example by a sign-out, and then taken in again: a file was deleted on the server | What the program takes away itself is noted before, so it never looks like a deletion by a person |
| P2 | A new name or place inside the folder that had not been sent was lost | The folder waits until names and places are sent as well |
| P2 | A folder that lay here already was not compared before it was left out | It is compared first, and its new files are sent |
| P2 | A choice made while the program was busy was overwritten | Each choice is changed by itself |
| P2 | A file moved into a folder whose name is no valid text was deleted on the server | It is recognised in there |
| P3 | Files that are never sent, such as `film.part`, left without a word; a file kept as `x.bak` lost its history; `autostart --off` did not work for a folder that is gone; wrong messages | Changed |

Not tried: thousands of folders with the limit of the system, real systemd and a real keyring, FAT and network disks. The changes after this review were checked by tests only.

## Independent review of shared folders and of the fixes above

Two reviewers, one for each, on 27 December 2026. No P0. 2 P1, 8 P2, 7 P3. All are changed except the last lines below, and their tests were taken over (`review-shared`, `review-choose-2`).

| | Found | Now |
|---|---|---|
| P1 | A file that came into a folder while it was being left out, and that held a `*.part` as well, went to the trash unsent | Only what was seen goes, one by one. A folder is never thrown away as a whole |
| P1 | Ended while leaving out, taken in again, and the folder could not be read for a moment: a file was deleted on the server | The note about it stays until the folder can be read |
| P2 | A file moved out of the folder to keep it was taken away from its new place | The move is sent first |
| P2 | A folder never left when somebody had put a known file into a new folder inside it | The new folder is made, and both leave |
| P2 | Names that wait for each other through new folders, or through a deleted folder, stayed stuck | One search for all circles. A name of a deleted folder is only given up when the deletion may be sent |
| P2 | Viewing only: a crash at every start, when a renamed file could not be read and its owner had deleted it | It waits |
| P2 | Viewing only: with one unreadable folder nothing that was deleted came back, and the program did not say so | It says so |
| P2 | A deletion sent in the moment in which access ended was believed to be done: "In step", and the file was missing | The server is asked again |
| P2 | Deleted while only viewing was allowed, and deleted for the owner when editing was allowed later | It comes back first |
| P3 | Fetching went on after a folder had been left out; a large changed file was read again in every round; `autostart --off` with `/` or `..`; `autostart` a second time; two wrong messages | Changed |

- If editing ends in the moment in which two names are exchanged, a name with "(moving …)" stays at the owner. The guest may not repair it, so the program names it
- Choices made with the version of commit b029c31 are not taken over. It was never released

A file that cannot be read is named and tried again at the usual interval. Before, a single run waited a minute for it.

Not tried: many pages of changes in a shared folder, a disabled account, thousands of folders. The changes after this review were checked by tests only.

## Window and tray

Three parts, so that nearly everything can be tested without a window:

| Part | What it does |
|---|---|
| `crates/sync-engine`: `setup`, `runner` | Connecting and running, taken out of the program for the terminal. Both programs use the same code |
| `crates/desktop-core` | A thread for each connected folder, and the calls of the pages. Knows nothing about windows |
| `apps/desktop` | The pages (Angular, with the parts and colours of the web app) and `shell`, the frame around them: Tauri 2, tray, messages (ADR-006). `shell` is a Rust project of its own, so nobody else needs the libraries for windows |

- A pause, or the end of the program, looks to the sync engine like a line that was cut. That is what it was tested with most. A large file goes on from where it was
- The pages may only listen for news and call one command. An address that a server names is opened only if it is a web page; a file only if it lies in the folder and is no program
- Of two versions the one that was not chosen goes to the trash. If "this computer" wins, its content becomes a new version of the same file, so the other one stays in the history on the server

Tests: `npm run test:desktop`, 22 situations behind the window and 5 long ways through the pages, with a real server, and with the automatic check for barriers in both themes. `npm run test:window`, the real program on a screen that nobody sees: window, tray menu, closing, starting twice, quitting. The second one needs WebKitGTK and is not part of the tests on GitHub.

### In file managers

How it works and what was tried is in [FILE-MANAGERS.md](FILE-MANAGERS.md). The app answers over a socket that only the same person can reach; the extensions never wait for it, except the first menu in Dolphin, for at most 0.2 seconds. A file is called synced only if its time and size on the disk are those of the last agreement with the server, and a folder only while the server can be reached and nothing in it is open. `tests/window/file-managers.test.ts` runs with the real Nautilus and Dolphin, also on GitHub (`.github/workflows/linux-packages.yml`).

Somebody who had not written this part, nor the upload limit, the metered networks and the messages, read them on 1 January 2027. No P0. 1 P1, 5 P2, 9 P3; all are changed.

| | Found | Now |
|---|---|---|
| P1 | Metered: a large file that was changed on both sides was renamed to a second version at once, and nothing had its own name until the line was free. The app said "in step" | It keeps its name until the other one can come. It is counted as waiting |
| P2 | A folder was called synced while a large file in it waited, or while the app asked about many deletions | It waits, or has no sign |
| P2 | Each question read all notes again, and Nautilus asked for one file after the other: 11 seconds for 400 files | One question for a folder, and the notes are read again only after a change: 403 files had their signs in 0.1 seconds |
| P2 | Somebody who did not read the answers slowed the others, and threads piled up | Cut off after two seconds |
| P2 | One file whose name is no valid text took all signs away for ten seconds | It is left out, and a wrong question is no reason to hang up |
| P2 | Links, and files that programs make for themselves, were "waiting" for ever | No sign |
| P3 | A notice that went away and came back was told again; each menu in Dolphin stood still for 0.2 seconds while nothing was connected; names in Tamil or Chinese made questions too long; no signs when `/home` is a link; the menu of the Explorer depended on the language of Windows; a large file could begin before the app knew that the line is metered; "Share" for a single file that others shared ended without a word; a huge upload limit; wrong words in the code and the docs | Changed |

The same day's test on a real Windows said that the entry in the Explorer was missing. The test was wrong: Windows does not name second menus to scripts. Now `tests/helpers/explorer-menu.ps1` asks for the whole menu as the Explorer does.

**Different from the design:**

| In the design | Built | Why |
|---|---|---|
| Sharing from the menu of the Explorer, and a window of its own for it | Opens the share dialog in the web app, as on Linux | One dialog for all, with the same rules |
| Signs in the Explorer | Not there | Not built. Windows shows signs of its own for such files only after a further registration, which was not tried |
| Everything rests on metered networks | Only files over 10 MB, as the words under the switch in the design say | Small changes cost little, and a note should arrive |
| "Changed by" and a summary of the change in two versions | Time and size | The server does not tell the device who it was. Nobody can sum up every kind of file |
| Own title bar for GNOME | The frame of the desktop | So the buttons are where the desktop has them, also in KDE |
| Buttons in messages ("Compare", "Quit instead") | Text only | Not every desktop shows them; the design asks that text alone is enough |
| "Rename" for names that differ only in capitals | "Show" opens the folder | Open |
| "Disconnect and clean up", updates | Signing out in Accounts, files stay | Belongs to the packages |

Not tried: a network that is really metered, a real GNOME or KDE desktop, Wayland, a real keyring, a screen reader, large folders (the list of files reads all notes of the folder each time).

### Independent review of the window

Somebody who had not written it read this part on 31 December 2026. No P0. 1 P1, 2 P2, 4 P3; all are changed.

| | Found | Now |
|---|---|---|
| P1 | "Keep the version on this computer": if the trash or the disk failed in the moment of the exchange, what somebody had written in the other version was deleted for good | Everything goes back to its place. Only what is certainly the copy is deleted |
| P2 | "Go on" in the menu, or "Sync now", began to fetch everything into a folder for which nobody had chosen yet | Nothing starts before the choice |
| P2 | While the keyring asked for its password, the window and the menu stood still | They go on. Cancelling is refused in this moment |
| P3 | A second folder that was connected but not chosen could not be started after closing the app; the device of another person who had signed in by mistake stayed on the server; the storage line showed the numbers of the folder before; "Start when I sign in" looked on after the desktop had turned it off | Changed |

Six of the seven have a test; the storage line has none. The changes were checked by tests, not by another reviewer. Still not tried: a real GNOME or KDE desktop, Wayland, a real keyring, a screen reader.

**Decided by the owner on 2 January 2027:** the app may be delivered with what Tauri brings, five small libraries under the MPL-2.0 (`cssparser`, `cssparser-macros`, `dtoa-short`, `selectors`, `option-ext`). It also uses GTK and WebKitGTK of the system, which are under the LGPL. See [Licences](LICENSE-AUDIT.md).

## Corrections of earlier parts

| | Found | Now |
|---|---|---|
| P2 | A text of 20 MB in Tamil, or any other script outside of English, nearly filled the memory that its reader may use (600 MB). On some machines it was too much: the file was tried once more after ten minutes and then left out of the search | Half the memory (0.28 GB instead of 0.57 GB). A test reads such a file with 450 MB |
| Tests | The line between device and server in the tests stood still when the server refused an upload before it had arrived. Seen as "Peer disconnected" once on GitHub. The server itself was not the reason: 4,157 refused uploads sent straight to a small Node server all got their answer | The line takes the rest of the upload |

## WebDAV, app passwords and locks

31 December 2026. How to use it: [WebDAV](WEBDAV.md). The code is in `apps/api/src/modules/dav`, `files/locks.service.ts` and `auth/app-passwords.service.ts`, the tables came with migration 14.

| Decision | Why |
|---|---|
| WebDAV has no rules of its own. Every change goes through the services of the API | Access, limits, versions, trash and locks cannot differ between the two ways |
| It opens only with an app password, never with a cookie or the password of the account | One program can be shut out alone, and the second factor is not passed by |
| Requests from pages of others are refused | A browser keeps such a password and would send it along |
| A file is written aside first and compared by checksum. A broken connection leaves nothing | Nobody sees half a file |
| Without a condition in the request the last one wins, and the older content stays among the versions | These programs expect it, and nothing is lost |
| A lock belongs to one browser session, one device or one app password. A program also has to name it | As ADR-022 says |
| Only owners and managers end the lock of somebody else, with a reason that the holder reads. It is in the audit log | As in the design |
| Nothing moves into or out of a shared folder over WebDAV, it can only be copied | The file would change its owner without a question |

**Tried:** 25 tests of the server, among them every method with the files of somebody else; 16 protections switched off one by one, all noticed; 3 tests in the browser with the check for accessibility. `rclone` sent, compared, moved and deleted files up to 60 MB. `litmus`: basic 16 of 16, copy and move 13 of 13, http 4 of 4. In its groups `props` and `locks` it fails where it wants what is left out on purpose: properties of its own, shared locks, locks on folders. Two more of its tests cut off our long checksum in a header and get 400 for it.

**Different from the design:** there is no "Ask Lena" (chat comes with M07), and an app password may use all files, not some or only for reading. Calendar and contacts got their address with M06.

**Not tried:** Windows Explorer, Finder, Office, a phone app, nginx in front with a file of many gigabytes.

### Independent review of WebDAV

A second reviewer looked at it on 31 December 2026. No P0. 3 P1, 3 P2, 4 smaller points; all are changed, each with a test unless it says otherwise.

| | Found | Now |
|---|---|---|
| P1 | A program that went away right after its first words left an upload hanging, and its whole size stayed reserved | The broken connection is noticed at every moment |
| P1 | A new workspace with the same name could take over the address of an older one, and a program wrote into it | With two of one name, the plain name works for neither |
| P1 | A small question for many made-up properties filled the memory of the server | At most 100 properties and 8 KB of names, 4 questions of one person at a time, and the answer goes out piece by piece |
| P2 | `If-Match` counted only for writing | Also for moving and deleting, and `If-Unmodified-Since` too |
| P2 | Copying a folder without its contents over the folder it lies in threw that one away | Refused, and done in one step |
| P2 | Moving a file over another one ended its shares and hid its versions | The other one stays and gets the content as its newest version |
| P3 | A removed app password still finished the upload that was running | Looked at again before the file is saved |
| P3 | After a crash half a file stayed for up to 7 days | 20 minutes. Not tested |
| P3 | 409 instead of 412 when somebody was faster at the last moment; a check in a test that proved nothing | Changed. The first one is not tested |

Also, only WebDAV may take longer than five minutes for one request. The changes after the review were checked by tests only.

## Two versions of one file, in the browser

The sync program keeps both versions when two computers change the same file. Until now only the window for Linux could settle that. Now everybody can, in the browser.

| Topic | How it is |
|---|---|
| What counts | A file called `name (conflicted copy <computer> <date>)` with `name` beside it. Server and sync program read the rule from the same list of cases, `crates/sync-contracts/name-cases.json` |
| Where it is seen | On the home page with the number, in the list `/files/conflicts`, and as "Compare" beside the file in its folder |
| Choosing | Both versions side by side with who, when and size, and both can be opened. Nothing is chosen beforehand |
| Keep one | It becomes the content of the file. The other one becomes an older version of the same file and stays for 90 days. The second file is gone |
| Keep both | Both files stay, and nobody is asked again in the browser. The Linux window keeps its own list and may ask once more |
| Changed meanwhile | Nothing happens; both are shown again as they are now |
| Who | Whoever may change the file, also in a folder that was shared for editing. The number and the list show only one's own files and workspaces |
| Locked | A locked file is not replaced |
| Limits | A name so long that the sync program had to shorten it for the second version is not recognised, neither here nor in the Linux window. Both files stay. If a second version was itself changed in two places, settle the outer one first |

The design planned a table `conflicts`. It is not needed: what is open can be seen from the files themselves, so it can never disagree with them. Migration 15 only notes that both should stay.

A second reader (another Claude, without changing files) found no way to lose content. Changed after it: many look-alike names no longer hide a real pair; "keep both" also holds after moving to another workspace and in copies; the home page says so if it could not check; the page can try again; server and sync program refuse the same strange names; guests read who can bring the other version back.

Not there: a message under the bell when a second version appears.

## Packages for Linux

A second reader (another Claude, without changing files) looked at the packages and the signed folder and found nothing serious, but fourteen smaller points. Changed after it: the signing key is refused inside the repository and stays in the memory of the container; the licences of Rust's own library and of parts deep inside others are in the packages; a failed search for the needed libraries stops the building; the guide says what an update and a removal do not reach. Tried on: see the end of the [guide](LINUX-PACKAGES.md).

The Flatpak showed two mistakes that the other packages hid: the app stopped at once where the library for the icon is missing, and an older Flatpak cut off its messages to the desktop. The icon now needs no library (`ksni`), and messages go the way of GTK.

## Windows

The same engine. What differs between the systems is in `crates/sync-engine/src/os`: one file for each, with the same functions.

| Topic | On Windows |
|---|---|
| Which file is which | By its number. NTFS counts in it how often it was given away. The time of creation is not used: a file that takes the name of another one within 15 seconds gets the time of that one |
| `a.txt` and `A.txt` | One place. What is in the way there gives way first |
| `a:b` and `a_b` from the server | Windows can write only the second one. The other one gets a number, `a_b (2)`, and keeps its real name on the server |
| The folder comes to another disk | The numbers are forgotten, and files are found by place and content |
| Files that another program has open | They wait, and the program says so |
| Replacing a file | In two steps, because Windows cannot exchange two files in one. It is noted before, so that a power cut in between does not look like a deletion |
| The key of the device | In the Credential Manager |
| Links and programs | Links are left alone. What Windows would start is not opened from the app |

`.github/workflows/windows.yml` runs the Rust tests and the runs with two and three computers, bad moments and random changes on `windows-latest`. The first runs there found that new content could land in the wrong file after names had been exchanged, and that names with other capital letters waited for ever. Both came from the first two rows, and are fixed. They also showed a mistake on all systems: a file that took exactly the name of the deleted folder it came out of left an empty "conflicted copy" folder behind.

### Independent review of the port, the Flatpak and the AppImage

A reader who had not written them (another Claude, without changing files) looked at them on 31 December 2026. No P0. 3 P1, 3 P2, 8 P3; all are changed.

| | Found | Now |
|---|---|---|
| P1 | Two names of the server that become one on Windows, such as `a:b` and `a_b`: the program went round in circles, and nothing was sent any more | The second one gets a number |
| P1 | Numbers of files were believed on another disk. After copying a connected folder, the program could have exchanged two items on the server, with their shares | They are forgotten when the disk is another one |
| P1 | Ended while a file was replaced in two steps, and then the older version was brought back on the server: the file was deleted there | Noted before, and fetched again |
| P2 | If the second step failed, the file was missing at its place | The old one goes back |
| P2 | AppImage: some licence texts and sources were missing | Complete, and `make-linux-repo.mjs` refuses an AppImage without its sources |
| P2 | The guide named a way to start the AppImage that is not safe on a computer with several people | A safe one |
| P3 | Started from another AppImage, the app took itself for that one; Windows compares some letters differently; a Windows computer was called Linux on the server; numbers on disks that are not NTFS; a file on its way that was gone on the server lost its name; X11 for the Flatpak on Wayland; some kinds of files that start something | Changed |

The first three have tests that fail without the change. The changes were checked by tests, not by another reader.

### The app and the installer

The window, its pages and what stands behind them are the same as on Linux. `apps/desktop/shell/src/linux.rs` and `windows.rs` hold what differs: opening files, messages, the icon.

| Topic | On Windows |
|---|---|
| Installing | For one person, without an administrator, into `%LOCALAPPDATA%\Programs`. Made with NSIS |
| Updating while it runs | The installer starts the program with `--quit`, which asks the running one to end. It is never killed. The new files are unpacked beside the old ones first. If something still runs after 15 seconds, or the disk is full, the old version stays and goes on |
| Removing | Only files that were installed, by name. Synced files, settings and the key stay |
| Opening | A name without an ending is not given to Windows, because it would also try `Report.exe` for `Report` |

`tests/stack/windows-installer.mjs` installs, updates and removes it, and `tests/window/windows.test.ts` uses the real window: signing in, the key in the Credential Manager, starting with the sign-in, closing, a second start, the background, signing out. Both run in `windows.yml`.

Another reader who had not written it (another Claude, without changing files) looked at it on 1 January 2027. No P0. One point that could be a P1, 3 P2, 9 P3; all are changed.

| | Found | Now |
|---|---|---|
| P1? | Started in the background, and then opened by a second start: the window was made while Windows was still waiting for an answer, which can hang | It is made afterwards. The window test does exactly this |
| P2 | A full disk during an update left half a program | Unpacked beside the old one, and exchanged only when all is there |
| P2 | If `dainas-sync` was running, an update ended the app, failed, and left it ended | `dainas-sync` is looked at first, and the app goes on after a failure |
| P2 | Kinds of files that start something and were not known, such as `.searchconnector-ms` and Office files with macros | Added, and Windows is asked as well |
| P3 | Codes of the remover, `/D=`, old licence texts, Windows 10 on ARM, words about WebView2 for every mistake, the licence of LZMA, missing paths in the workflow, gaps in the test of the installer | Changed |

### Files that come only when they are opened

The design allowed this only if a test build proves it. `crates/sync-engine/src/cloud.rs` uses the part of Windows that is made for it, the Cloud Files API. On a real Windows a file of 9 MB, opened by another program, arrived whole after one second; a line that broke and content that was wrong gave an error and left nothing half behind.

| Rule | Why |
|---|---|
| The content comes into `.dainas-sync/tmp` first. Windows gets it only when the checksum was compared. Meanwhile Windows hears every five seconds that it goes on | Nobody works with half a file or a wrong one, and slow lines are no problem |
| The sync program never reads such a file itself. Its ID, checksum and size are noted with it, and count as its content | Otherwise comparing would fetch everything |
| What is here stays here when the server has something newer | Who works with a file offline must not lose it |
| "Free up space" opens the file so that nobody else can, compares its content with what the server has now, and only then gives it away. Without the server nothing is freed | A change in this moment cannot be lost, and the last copy never goes |
| In the trash, a file without content is removed | It would be a name that nothing can open. The server keeps the content |
| If Windows forgets about the folder, it drops all files that are not here. The journal knows that the folder had such files, so they are shown again, and nothing is deleted on the server | It looks the same as if a person had deleted them |
| Only folders that this program has registered itself are changed, by name and number | OneDrive and others use the same part of Windows |
| Turned off: everything is fetched first, and then Windows is told | The same reason |

Another reader who had not written it (another Claude, without changing files) looked at it on 1 January 2027. One P0, 3 P1, 6 P2, 6 P3.

| | Found | Now |
|---|---|---|
| P0 | Signing out asked Windows to forget the folder without looking whose it was. In a OneDrive folder that could have been OneDrive's own | Only folders of this program |
| P1 | A file of OneDrive that is not here could be taken for ours while OneDrive does not run, and be replaced | If it is not known whose it is, it is left alone |
| P1 | Files moved out of the folder or into the bin were not tried | Tried, see below |
| P1 | Ending the app while a file comes could wait for minutes, or use memory that was given back | Those who wait hear it at once, and Windows only gets a number |
| P2 | Space was freed by the notes of this computer, without asking the server | The server is asked first |
| P2 | A folder could stay half switched on if the program ended in a bad moment | The note stays until all is done |
| P2 | Wrong content was handed over before the checksum was known; slow lines ran into the limit of Windows | Everything is here and compared first |
| P2 | Turned on during a long first run, it had no effect until the end | At the next file |
| P2 | Choosing between two versions failed when one was online only | It is fetched first |
| P3 | Names that nothing can open after a restored backup; words that were not true when the access ends; opening files before the server was reached; a page that asked too much | Changed |

`tests/sync/on-demand.test.ts` tries all of it with two computers, `tests/window/windows.test.ts` in the app. Both need a real Windows and run in `windows.yml`. Wine has no Cloud Files API.

Files that the app fetches carry no mark that they come from the internet, so Office and Windows do not warn about them as they do after a download. Other sync programs do the same, as far as we know.

Not tried by a test: the menu of the icon beside the clock, and the pages of the installer that people click through. Not tried: FAT disks, network disks, OneDrive folders, a virus scanner that holds files for long.
