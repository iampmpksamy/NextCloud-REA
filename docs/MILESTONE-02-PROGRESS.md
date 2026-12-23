# Milestone 02 progress

Own server, after the approved design M01-R2. Branch `milestone/02-own-server`, made from the prototype `milestone/03-own-server`. Not released. The work before, on top of a Nextcloud server, is on `milestone/02-identity-security`.

| # | Work package | State |
|---:|---|---|
| 1 | Full Docker and crash test | Done, `npm run test:stack` |
| 2 | Independent review of the prototype | Done: 3 P1, 7 P2, 9 P3. See below |
| 3 | Address guard in a neutral package | Done, `packages/safe-http`. Nothing uses it yet |
| 4 | Storage protection | Done, except the copy of the server key, which comes with package 7 |
| 5 | Files belong to spaces | Open |
| 6 | Workspaces | Open |
| 7 | Server key, second factor, passkeys | Open |
| 8 | Outgoing mail, forgotten password, reset command | Open |
| 9 | People: recover with notice, remove | Open |
| 10 | Setup steps, account switching, connection check | Open; refusing a device is done |
| 11 | Remove the Nextcloud parts | Code done; old documents and scripts open |
| 12 | Release 0.2.0 as a test version | Open |

## Found by the review and fixed

| Class | Finding | Fix |
|---|---|---|
| P1 | A file with the name of a folder was lost, with a success message | It is a conflict; the database refuses it too |
| P1 | Bytes sent while the checksum was computed could damage content shared with others | One action at a time per upload |
| P1 | An approved device code survived a password change | Deleted together with the sessions |
| P2 | One address could lock a name out; counters could be flushed | Refused requests do not count; separate lists; one IPv6 network is one client |
| P2 | `yes`, `1` or `5GB` silently switched protection off | The server does not start |
| P2 | Unfinished uploads could fill the disk | Their size is reserved; at most 200 per person |
| P2 | A temporary error threw a complete upload away | Finishing is repeated; the server gives the same answer again |
| P2 | An old tab acted for whoever signed in last | Each request names its account; a dialog asks to reload |
| P2 | Opening another page hid uploads and their questions | They belong to the app and stay visible |
| P2 | Some database passwords stopped the server | Passed separately, not inside an address |
| P3 | HEAD read the whole file; errors looked like the file; odd characters gave error 500; broken names after restoring; stale address in nginx; containers with more rights than needed; endless audit log | Fixed |

Found by the crash test and fixed: when the database went away in the middle of a change, the whole server process ended and restarted. No data was lost, but everybody was cut off. It now answers `DATABASE_UNAVAILABLE` and goes on by itself.

## Evidence, 23 December 2026, Linux, Node 22, PostgreSQL 17

| Check | Result |
|---|---|
| Build, type check, lint | PASS |
| Unit, security, server, browser, Rust | PASS: 10, 8, 52, 9, 4 tests |
| Real containers: 9 kills of the server, 1 of the database in the middle of 80 saves, removal and new start | PASS, 17 checks. Every stored file compared with its checksum |
| Protections and fixes switched off one by one | A test failed in all 21 cases |

The fixes themselves were checked by these tests, not by the reviewer again.

Open from the review: folder, trash and people lists are not split into pages, and one very large change is one page of the change feed (P3, planned for M03).

## Known limits

- Rate limits and the lock per upload are in the memory of one API process. Run only one.
- Content whose upload was given up after a crash at the last moment stays on disk. The regular check of M03 removes it.
- Finishing reads the whole file again. The web server waits five minutes for it; the client then asks again.
- The address guard, spaces, workspaces and account recovery are not used or not built yet; see the table.
