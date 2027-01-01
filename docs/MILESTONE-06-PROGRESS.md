# Milestone 06: progress

Calendar, tasks, contacts, notes, photos, media and activity in the browser. Made from `milestone/04-sync`. **Built; nothing of it is released.** The owner chose on 1 January 2027 to begin M06 with the browser, before the apps of M05. Mail and office come later.

| Work package | State |
|---|---|
| Calendar and tasks, also over CalDAV | Built: [guide](CALENDAR.md), [ADR-026](adr/ADR-026-calendars-and-contacts-keep-the-text-of-the-program.md). The owner decides about the ADR |
| Contacts, also over CardDAV | Built, same guide |
| Notes | Built, see below |
| Photos, media | Built, see below |
| Activity | Built, see below |
| Mail, office, boards | Not begun |
| Talk | M07 |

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

## Database

Steps 16 and 17. New tables: `collections`, `entries`, `gone_entries`, `pictures`. App passwords say what they open; those that exist open files, as before.

## Tests

| What | Where |
|---|---|
| Calendar, zones, repeating, rights | `tests/server/calendar.test.ts`, `tests/unit/work.test.ts` |
| CalDAV and CardDAV, four programs writing at the same moment | `tests/server/calendar-dav.test.ts`; with `vdirsyncer` only if `VDIRSYNCER` names it, so **not in the checks on GitHub** |
| What other programs wrote stays after a change in the browser; moving whole series, also across summer time | `tests/server/calendar-kept.test.ts` |
| Invitations by mail | `tests/server/invitations.test.ts` |
| Contacts | `tests/server/contacts.test.ts` |
| Notes, photos, media, activity on the server | `tests/server/library.test.ts` |
| The pages, also with a keyboard and a narrow window | `tests/e2e/calendar`, `contacts`, `notes`, `library`, `accessibility` |
| Twelve protections switched off one by one, all noticed | `tests/protections.cases.mjs` |
| A worker that is gone without a goodbye frees its lock | The settings: `tests/server/worker.test.ts`. That the lock is freed was tried by hand, with a container that lost its network |

**Not tested:** real phones and calendar programs, Firefox and Safari, a real mail provider.
