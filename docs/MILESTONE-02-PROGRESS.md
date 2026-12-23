# Milestone 02 progress

Own server, after the approved design M01-R2. Branch `milestone/02-own-server`, made from the prototype `milestone/03-own-server`. Not released. The work before, on top of a Nextcloud server, is on `milestone/02-identity-security`.

| # | Work package | State |
|---:|---|---|
| 1 | Full Docker and crash test | Done, `npm run test:stack` |
| 2 | Independent review of the prototype | Done: 3 P1, 7 P2, 9 P3. See below |
| 3 | Address guard in a neutral package | Done, `packages/safe-http`. Nothing uses it yet |
| 4 | Storage protection | Done, except the copy of the server key, which comes with package 7 |
| 5 | Files belong to spaces | Done |
| 6 | Workspaces | Done: members, roles, limits, moving between spaces. Guests and rules come later, see below |
| 7 | Server key, second factor, passkeys | Open |
| 8 | Outgoing mail, forgotten password, reset command | Open |
| 9 | People: recover with notice, remove | Open |
| 10 | Setup steps, account switching, connection check | Open; refusing a device is done |
| 11 | Remove the Nextcloud parts | Code done; old documents and scripts open |
| 12 | Release 0.2.0 as a test version | Open |

## Spaces and workspaces

| Topic | Behaviour |
|---|---|
| Access | Only by membership, checked in one place, and again under the lock of the space before a change is saved. The personal space works the same way |
| Roles | Member: work with files. Manager: also add and remove members, delete for good, take files out. Owner: also roles, name, deletion. The last owner stays |
| Leaving or being removed | Access ends at once, unfinished uploads are dropped, files stay |
| Limit | Per space, open uploads included. Members may create 3 workspaces, each starts with 1 GB; administrators set limits |
| Administrators | See names, sizes and owners, not files. They can name an owner, which is written to the audit log and gives that person all files |
| Moving to another space | Versions go along, the item gets a new ID, devices of both spaces learn about it. What lies in the trash stays |
| Devices | `GET /sync/scopes` lists the spaces, `GET /sync/changes?space=` the changes of one |

Decided while building, not in the design: deleting for good and taking files out need a manager, because the others cannot undo it. People are added directly by username; they can leave at any time.

Not built, because the function it would control does not exist yet: rules for public links and guests with a single folder (M03), rules for external AI models (M08). The page shows no switches for them.

API: `GET /spaces`; `POST /workspaces`; `GET`, `PATCH`, `DELETE /workspaces/{id}`; `POST /workspaces/{id}/members`; `PUT`, `DELETE /workspaces/{id}/members/{userId}`; `GET /admin/workspaces`, `PATCH /admin/workspaces/{id}`. File, upload and trash routes take an optional `space`. There is no `POST /workspaces/{id}/activate`: the address of the page says which space is open.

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

## Second review: the fixes and the workspaces

The same reviewer checked the fixes above and the new code. No P0 or P1. No route skips the membership check. 8 P2 and 10 P3, all changed:

| Class | Finding | Fix |
|---|---|---|
| P2 | The question about emptying one trash could empty another after pressing Back | The question belongs to its space and closes |
| P2 | Uploads that were given up kept their space for 7 days | After an hour without bytes only what has arrived counts; going on asks for space again |
| P2 | Revoking one browser left the device codes it had approved | They end with it |
| P2 | Restoring a database copy signed revoked devices in again | Nobody stays signed in |
| P2 | An upgrade that failed again and again deleted the copy from before it | One copy per upgrade, kept until it succeeds |
| P2 | Giving workspaces away avoided the limit | Counted by who created them |
| P2 | Taking files out of a workspace left no trace | Written to the audit log |
| P2 | A race test could not fail | The order is forced |
| P3 | Endless upload retries; IDs in capital letters; disabled owners; log entries after the change; old target in the move dialog; waiting questions after signing out; databases of development versions; no copy with `migrate up`; slow name servers; two tests that relied on luck | Fixed |

These last fixes were checked by tests and by us, not by the reviewer again. Two have no test of their own: the waiting question after signing out, and late answers in the move dialog.

## Evidence, 23 December 2026, Linux, Node 22, PostgreSQL 17

| Check | Result |
|---|---|
| Build, type check, lint | PASS |
| Unit, security, server, browser, Rust | PASS: 12, 8, 69, 10, 4 tests |
| Real containers: 9 kills of the server, 1 of the database in the middle of 80 saves, removal and new start | PASS, 17 checks. Every stored file compared with its checksum |
| Protections and fixes switched off one by one | A test failed in 37 of 38 cases. The other one is covered twice: uploads of a removed member are deleted, and refused as well |

Open from the review: folder, trash and people lists are not split into pages, and one very large change is one page of the change feed (P3, planned for M03).

## Known limits

- Rate limits and the lock per upload are in the memory of one API process. Run only one.
- Content whose upload was given up after a crash at the last moment stays on disk. The regular check of M03 removes it.
- Finishing reads the whole file again. The web server waits five minutes for it; the client then asks again.
- The address guard, spaces, workspaces and account recovery are not used or not built yet; see the table.
