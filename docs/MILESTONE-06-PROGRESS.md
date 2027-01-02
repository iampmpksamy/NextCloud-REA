# Milestone 06: progress

Calendar, tasks, contacts, notes, photos, media, activity, mail, documents and boards in the browser. Made from `milestone/04-sync`. **Part of 0.4.0, which is prepared and not published yet.** The owner chose on 1 January 2027 to begin M06 with the browser, before the apps of M05. Mail followed on the same day, its server part in Rust. Office came after it.

| Work package | State |
|---|---|
| Calendar and tasks, also over CalDAV | Built: [guide](CALENDAR.md), [ADR-026](adr/ADR-026-calendars-and-contacts-keep-the-text-of-the-program.md). The owner decides about the ADR |
| Contacts, also over CardDAV | Built, same guide |
| Notes | Built, see below |
| Photos, media | Built, see below |
| Activity | Built, see below |
| Mail | Built: [guide](MAIL.md), [ADR-027](adr/ADR-027-the-server-in-rust-beside-the-one-in-typescript.md). The owner decides about the ADR, and agreed to the two libraries under the MPL-2.0 on 2 January 2027 |
| Office | Built: [guide](OFFICE.md), [ADR-028](adr/ADR-028-documents-in-an-office-server-beside-ours.md). The owner agreed to Collabora on 2 January 2027 |
| Boards | Built: [guide](BOARDS.md) |
| Talk | M07: [progress](MILESTONE-07-PROGRESS.md) |

## Notes

A note is a Markdown file. The page shows the `.md` files in the folder "Notes" of your files and of your workspaces, and single `.md` files that somebody has shared with you.

- It is stored about 5 seconds after you stop typing, and at least once a minute. Each time is an older version of the file.
- What is not stored yet is kept in this browser, also without a connection, and sent when Notes is opened again. If the browser has no room for it, the page says so.
- If the note is gone by then, or can only be read, the text is shown with two buttons: keep it as a new note, or discard it.
- Each tab keeps its own text. If two of them have written in the same note, both texts are stored.
- Whoever signs out with a text that is not stored is warned first. The text then stays in this browser, where others who use it could read it.
- If somebody else has changed the note meanwhile, both are kept: yours lies beside it, or in your own notes if you may not write there.
- Up to 1 MB, and only text in UTF-8. HTML inside a note is shown as text.

**Different from the design:** no button for pictures. Instead of pinning a note there is the favourite that every file has.

## Photos and media

- Photos are all pictures and videos in your files and workspaces, by the time at which they were taken. The time comes from the file itself (JPEG and HEIC), and otherwise from when the file was changed. It is read by the worker after the upload.
- What others have shared with you is not among them.
- Ten thousand photos come in parts, and only the small pictures in sight are loaded.
- Music and videos have a page of their own. Subtitles are shown if a `.vtt` file of the same name lies beside the video. Which formats play is up to the browser; nothing is converted.

**Different from the design:** no albums and no map.

## Activity

Who added, changed or shared what, in everything that you can open now. It is worked out from the older versions and the shares, so it ends where versions are deleted (90 days). More than three files of one person in one folder on one day are one line. Whoever sees a file only because it was shared with them does not read the names of others who changed it.

Not in the list: deleted items, going back to a version, sign-ins.

## Mail

What it can and cannot do is in the [guide](MAIL.md). The part of the server is `crates/server`, in Rust.

**Different from the design:** no "Extract fields", which belongs to the assistant of a later milestone. The address in a contact still opens the mail program of the computer.

## Office

What it can and cannot do is in the [guide](OFFICE.md). Everything was tried together in containers as in `office.yml`: the office server without any rights of the system and without the internet, our web server in front of it, a new document made, changed and stored.

**Different from the design:** the design shows an editor of our own look. What is seen inside the frame is the editor of Collabora.

## Boards

What they can and cannot do is in the [guide](BOARDS.md). The server part is `crates/server/src/boards.rs`.

**Different from the design:** no button "Share", because a board is there for everybody in its workspace. A list can be marked as finished, so that nothing in it is shown as late.

## Independent review

Two reviewers who had not written it read the code and tried it, on 1 January 2027. No P0, and no way to read or change what belongs to another person. 20 points about the server and 23 about the pages. All are changed, except the last line below.

| Found | Now |
|---|---|
| Moving a whole series across a change of summer time shifted single dates, and a rule by weekdays stayed on the old days | The server counts in times of the clock and moves the rule along. The form shows the new days |
| A change in the browser cut long notes, and lost parts that it does not show | Only the lines that were really changed are written |
| Rules and zones made by hand could keep the server busy for seconds | The work for one answer is limited, and offsets are remembered |
| Two programs could delete and fill a calendar at the same moment | One waits for the other |
| Two tabs with one note overwrote each other's kept text; texts of deleted notes stayed hidden for ever | See above |
| Signing out left text behind without a word | It warns |
| A heading with many spaces froze the page | It takes no time |
| While a date was typed with the keyboard, the end and the weekday jumped; "All day" forgot the times | They stay |
| Escape threw away what was typed in an event, task or contact | It asks |
| With tasks and contacts, a change by somebody else left only the way to begin again | "Save mine instead", as with events |
| Every key in a long list of photos took long, and new photos sent the page back to the top | 6,000 photos: about 0.05 seconds for a key. The page stays where it is |
| The player blamed the browser for every error | It asks the server first |

Left: a program that asks for several thousand entries in one request gets an error, because requests are limited to 256 KB. The programs that were tried ask for fewer.

**Mail** was looked at by two others on the same day: 12 points about the server, two of them P0, and 21 about the pages, eight of them P1. All are changed. Those that could lose, leak or send something wrong have a test. A third one looked at the changes and found 11 more, one of them P1. They are changed too, and nobody has looked at these last changes again.

| Found | Now |
|---|---|
| P0: a mail of a few KB could use up the memory of the whole part, because attachments and drafts were taken apart outside the process with the limit | Everything that a stranger wrote is taken apart in the process with the limit |
| P0: a mail server could end the program with brackets inside brackets, or announce more than it sends | Answers are checked while they arrive. Such a connection ends, nothing else |
| One person with a slow mail server kept everybody waiting | Limits for each person |
| Big mails over a slow line ended after 30 seconds | They may take as long as something arrives |
| Fetched pictures could come from the own network, if a server there was allowed for mail | Never from the own network |
| A mail that was sent again with a changed text, after an answer got lost, went out with the old one | The page finds out what became of the first. The server refuses a second text under the same number |
| An older window overwrote a newer draft | Nothing is overwritten, the person chooses |
| "Undo" could put the text of one mail into the form of another | It opens the form of its own mail |
| "Delete for good?" could mean another mail after going back | It names the mail and closes with it |
| A slow answer took the person away from what they had opened meanwhile | They stay where they are |
| A mail that was refused was forgotten when the page was loaded anew | It is still named |
| Enter in a field sent the mail | It does not |
| P1: calling one mail back while another was being sent mixed up their forms | The second one is waited for |
| After a doubtful end, pressing "Send" again could send twice | Only after the person has closed the notice about it |
| Two windows that stored the same draft in the same moment: one text was lost | Both stay |
| Three people with slow mail servers kept the others from reading | Only from opening large mails, and it takes more of them |

**Office** was looked at by another one on the same day: 11 points, none of them P0, five of them P1. A second one looked at the changes and found 8 more, one of them P1. They are changed too, and nobody has looked at these last changes again.

| Found | Now |
|---|---|
| P1: with a trick in the address, strangers could have files turned into others by the office server | The address is compared as it was sent, and the office server refuses it too |
| P1: whoever lost the file went on reading and writing as long as somebody else was in the document | They are out within about 30 seconds |
| P1: changing to another account and back ended saving | The session counts, not its cookie |
| P1: "All changes saved" after a save that had failed, when somebody else came in | Only a new time of the file counts |
| P1: people who only look were held back with "could not be saved" | Nothing holds them |
| P1: what somebody was writing while the server was updated or stopped could be lost | The office server stops first, and tries to store for longer |
| The line of an editor stayed longer than its token, and one person could open any number | It ends with the token; 30 for each person |
| A page that asked for the office server kept a forgotten session alive | It does not count as use |
| When somebody's right was changed while the document was open, the page went on as before | It follows |
| A false "could not be saved" when two people write at once, and one that stayed after it had worked | Changed |
| The third Escape closed the editor | It stays |
| New document without a name was called ".docx" | It asks for a name |
| An office server that was still starting was not found until the page was loaded anew | It is asked again every minute |
| An address with capitals or with `:443` never opened | It is brought into the usual form |

**Boards** were looked at by another one: no P0, one P1 and ten P2. All are changed, each with a test where it can be seen, and nobody has looked at these last changes again.

| Found | Now |
|---|---|
| P1: a card that could not be stored in its new place was shown there as if it were, after the connection had been gone for a moment | The page asks for the whole board |
| Deleting a list could take a card along that the person had not seen | Nothing is deleted then |
| Saving a list undid what others had changed in it | Only what was changed is sent |
| Changes and the deletion of their workspace waited for each other | The workspace comes first |
| When the board was deleted, an open card could not say so | It does, and what was typed stays |
| The keyboard lost its place after a card was opened or moved | It stays at the card |
| "Delete" and then "Cancel" threw away what was typed | "Back" goes back to it |
| A card could not be saved after one of its people had left | It can |
| The reason why a card jumped back disappeared by itself, and a card that was gone was not mentioned | It stays, and it is |

## Database

Steps 16 to 20. New tables: `collections`, `entries`, `gone_entries`, `pictures`, `mailboxes`, `boards`, `board_lists`, `cards`, `card_people`. App passwords say what they open; those that exist open files, as before. Step 19: a lock can belong to the office server.

## Tests

| What | Where |
|---|---|
| Calendar, zones, repeating, rights | `tests/server/calendar.test.ts`, `tests/unit/work.test.ts` |
| CalDAV and CardDAV, four programs writing at the same moment | `tests/server/calendar-dav.test.ts`; with `vdirsyncer` only if `VDIRSYNCER` names it, so **not in the checks on GitHub** |
| What other programs wrote stays after a change in the browser; moving whole series, also across summer time | `tests/server/calendar-kept.test.ts` |
| Invitations by mail | `tests/server/invitations.test.ts` |
| Contacts | `tests/server/contacts.test.ts` |
| Notes, photos, media, activity on the server | `tests/server/library.test.ts` |
| Mail: a real Dovecot, rights, hostile mails, drafts, sending once and only once | `tests/server/mail.test.ts`, `cargo test -p dainas-server` |
| Documents: token, rights, lock, versions, losing the file, with a made-up office server | `tests/server/office.test.ts` |
| What of the office server can be reached from outside | `tests/security/office-address.test.ts` |
| Documents in a real Collabora: making, changing, two people at once, only looking, a save that fails | `tests/e2e/office.test.ts`, only if `TEST_OFFICE_URL` names one |
| Boards: rights, places, two people at once, limits | `tests/server/boards.test.ts` |
| The pages, also with a keyboard and a narrow window | `tests/e2e/calendar`, `contacts`, `notes`, `library`, `mail`, `boards`, `accessibility` |
| Thirty-seven protections switched off one by one, all noticed | `tests/protections.cases.mjs` |
| A worker that is gone without a goodbye frees its lock | The settings: `tests/server/worker.test.ts`. That the lock is freed was tried by hand, with a container that lost its network |

**Not tested:** real phones and calendar programs, Firefox and Safari, a real mail provider.
