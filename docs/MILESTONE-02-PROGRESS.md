# Milestone 02 progress

Own server, after the approved design M01-R2. Branch `milestone/02-own-server`, made from the prototype `milestone/03-own-server`. Version 0.2.0, a test version, not pushed and not published. The work before, on top of a Nextcloud server, is on `milestone/02-identity-security`.

| # | Work package | State |
|---:|---|---|
| 1 | Full Docker and crash test | Done, `npm run test:stack` |
| 2 | Independent review of the prototype | Done: 3 P1, 7 P2, 9 P3. See below |
| 3 | Address guard in a neutral package | Done, `packages/safe-http`. Outgoing mail uses it |
| 4 | Storage protection | Done, with a copy of the server key beside each database copy |
| 5 | Files belong to spaces | Done |
| 6 | Workspaces | Done: members, roles, limits, moving between spaces. Guests and rules come later, see below |
| 7 | Server key, second factor, passkeys | Done |
| 8 | Outgoing mail, forgotten password, reset command | Done |
| 9 | People: recover with notice, remove | Done |
| 10 | Setup steps, account switching, connection check, region | Done; the text is in English only, see below |
| 11 | Remove the Nextcloud parts | Done. Code, tests, documents and scripts are on the old branches, unchanged |
| 12 | Release 0.2.0 as a test version | Done: [release notes](RELEASE.md), [installation](INSTALL.md) |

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

## Protecting accounts

| Topic | Behaviour |
|---|---|
| Server key | File `server-key` in the data folder, made at the first start, readable by the server only. Encrypts authenticator secrets and the mail password. Missing, damaged or wrong: the server does not start and makes no new one |
| Second factor | Six digits from an authenticator app, or one of ten recovery codes. Each code works once. Ten wrong codes in an hour lock codes for an hour, then two, four, up to a day, and the person gets a mail. Passkeys still work, and a new password in Settings or from an administrator ends the lock. A link by mail does not (changed in 0.3.0). A new app replaces the old one only at the end |
| Passkeys | Always with fingerprint, face or PIN, so they stand for both factors. They need HTTPS and a server name; a bare IP address is not enough |
| Risky actions | Need a sign-in or confirmation of the last 10 minutes, in a browser: password, second factor, passkeys, mail address, connecting a device, members of workspaces, mail server, people, limits and owners of workspaces |
| Outgoing mail | Only encrypted, only to a checked address. Counts as ready after somebody entered the code from a test message. The stored password goes to no other server. Hosts in the own network must be named in `ALLOWED_PRIVATE_HOSTS` |
| Forgotten password | Same answer for every name. The link works once, for 30 minutes. It ends every session and removes passkeys; the second factor stays. At most one message in 5 minutes and 3 valid links, so strangers cannot get in the way |
| Mail address | Counts after a code was entered; the old address gets a notice |
| New password by an administrator | Removes passkeys and the mail address too, because a stranger may have added them. The old address gets a notice |
| Notices | Password, second factor turned on or off, new passkey, mail address |

The only administrator is locked out. On the server machine:

```
docker compose exec api node apps/api/dist/maintenance.js reset-account <username>
```

It prints a new password, turns second factor and passkeys off, removes the mail address and shows it, enables the account, signs it out everywhere and writes to the audit log. For a `server-key` that is lost for good there is a second command, see [INSTALL.md](INSTALL.md#when-something-is-wrong).

Different from the design: a mail address and the test message are confirmed with a code to type, not with a link, because mail programs open links by themselves. The password form stays on the account page. The sender has a fixed name. Changing the password, connecting a device and adding members need a recent sign-in as well; the review showed why.

New libraries: `@simplewebauthn/server` and `browser` (MIT), `nodemailer` (MIT-0), `qrcode-generator` (MIT).

## People and first steps

| Topic | Behaviour |
|---|---|
| Password from an administrator | Opens no session. The person chooses an own one first, after the second factor if there is one. The same after the reset command |
| Helping somebody | Only through `POST /admin/users/{id}/recover`: a new password, or the second factor off. Both end every session and remove passkeys, are logged, and told by mail if there is an address. Not for the own account. The general edit route refuses a password |
| Removing somebody | Asks about the personal files. Given away, the personal space becomes the workspace "Files of ..." of the receiver, with versions and trash; nothing is copied. Deleted, the content goes with the next housekeeping, unless others have it too. Workspace files stay |
| Last owner | A person who is the only owner of a workspace cannot be removed before another one is named |
| Audit log | Person, action, target, address and result, with filters and an export. Kept for one year. Keeps the username of removed people. A failed sign-in names the account only if it exists |
| Several accounts in one browser | At most 5. The server knows which belong together; the browser holds one token only, for the account in front. The others wait and cannot be opened with any cookie. Switching gives a new token and loads the page again. Signing out ends all of them; so does a normal sign-in |
| Setup steps | Machine, address, storage, finish. They can be stopped and continued; the home page reminds. A wrong address stops the step and says which setting to change |
| Connection check | Status, sign-in, file list and upload speed, with an export without names, files or secrets |
| Region | Dates and times like the browser, India, United Kingdom or United States |

Different from the design: the backup step only says that it comes later (M03). An account whose session ended disappears from the menu instead of asking to sign in again. The certificate date is not shown, because a browser does not tell it to pages. No QR code on the page "Connect a device", because there is no phone app yet (M05). The dialog after an ended session offers signing out instead of switching to another account, because waiting accounts cannot be opened without the one in front. No profile picture, no switch for less motion (the setting of the device counts). The text of the pages is not translated.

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

## Third review: protecting accounts

Another independent reviewer read packages 7 and 8. No P0. 1 P1, 6 P2, 9 P3, all changed:

| Class | Finding | Fix |
|---|---|---|
| P1 | An intruder who added an own mail address could come back after every rescue with "Forgotten password" | The reset command and a new password by an administrator remove the address; the own password form offers it; the security page shows it |
| P2 | Connecting a device and adding members needed no recent sign-in | They do now |
| P2 | Changing the password did not ask for the second factor | Needs a recent sign-in, and a browser |
| P2 | Administrator actions already running finished after the role was taken away | Checked again in the same transaction |
| P2 | Strangers could block or replace the password link of somebody | Earlier links stay valid; the answer never changes |
| P2 | New recovery codes replaced the old ones before anybody had saved them | Two steps; leaving the page takes a question back |
| P2 | A key given up while the server was running could lock people out later | The server notices and protects nothing with the old key |
| P3 | Endless slow guessing; odd characters gave error 500; link to an old address; a stuck question; lost answers; no way back to a code field; guessing with a stolen session; every read error counted as a lost key; very slow mail servers | Fixed |

The gaps in the tests that the reviewer named are closed. These fixes were checked by tests and by us, not by the reviewer again. Without a test of their own: a late answer in the confirm dialog, and the pages after a lost answer.

## Fourth review: people, first steps, several accounts

Another independent reviewer read packages 9 and 10, and the fixes after the third review. No P0. 1 P1, 3 P2, 11 P3, all changed. The earlier fixes were found right, except that one limit could be avoided by switching accounts:

| Class | Finding | Fix |
|---|---|---|
| P1 | "Add account" with a slow answer: the page still showed one person, but new files went to the other | The old page never acts for the new account; adding waits for running uploads |
| P2 | Removing a person with very many files could block the server for a long time | Missing index added, which had cost 14 seconds for 20,000 files; a test now demands an index for every reference |
| P2 | Signing out during a switch could leave an account signed in | The server ends all accounts of the browser together |
| P2 | When the account in front ended, the token of the others stayed usable in the browser | Waiting accounts have no usable token |
| P3 | New tries by switching accounts; ended accounts took up places; error 500 when an upload met a removal; unclear state after a lost answer; limit of a given space; slow freeing of space; missing notice; gaps in the audit log; a write check that did not write; slow lines in the connection check; unclear sign-out button | Fixed |

Found by our own tests meanwhile: a stop waited about 6 seconds for connections without work. They are closed now; running requests still finish.

These fixes were checked by tests and by us, not by the reviewer again. Without a test of their own: a lost answer when removing somebody, and the connection check on a slow line.

## Acceptance review of 0.2.0

A further independent reviewer compared the whole release with the approved plan. No P0, no P1; 6 P2 and 9 P3. Packages 10 and 12 were not accepted at first. All 15 are changed:

| Class | Finding | Fix |
|---|---|---|
| P2 | The instructions for going back after an update, and for a lost `server-key`, did not work | Rewritten; the container test follows them step by step |
| P2 | Signing in again after an ended session lost what was typed | What was asked for goes on by itself; the page stays as it is |
| P2 | Audit log without address, result, filters and export | Built |
| P2 | No word about disk encryption in the guide and the setup | Added |
| P2 | Evidence without commit and commands | Written by a script, see below |
| P3 | Sign-out during "Add account"; incomplete advice for HTTPS and home network; gaps in the guide; owners not told about a new owner; a refused app was told "expired"; a weak spot in the route test; slow stop during clean-up; mail settings without a recent sign-in; a health check that did not write | Fixed |

These fixes were checked by tests and by us, not by the reviewer again.

The first complete run afterwards (commit `7bb4b99`) failed in three places. Found and fixed: copies put back a second time would have mixed with older files, so the guide now creates new volumes first; a stop could wait for a client that had stopped sending, now 15 seconds at most; two tests depended on the speed of the machine.

## Evidence

[evidence/0.2.0.md](evidence/0.2.0.md) holds commit, date, commands and results of one complete run. Its line for Rust shows the empty last section of that tool; the 4 tests passed before it. Anybody can repeat it: `node scripts/evidence.mjs <file>` in a fresh clone.

Checked by hand once, on 23 December 2026: an installation from nothing after [INSTALL.md](INSTALL.md) in a real browser, with HTTPS through Caddy (setup steps, passkey, Secure cookie, 30 MB file identical after `down` and `up`, limits not avoided by an invented sender address), and without HTTPS on a network address. During development about 80 protections and fixes were switched off one by one; the 20 most important ones are in `tests/protections.mjs`.

Open from the reviews: folder, trash and people lists are not split into pages, and one very large change is one page of the change feed (P3, planned for M03).

## Known limits

- Rate limits and the lock per upload are in the memory of one API process. Run only one.
- Content whose upload was given up after a crash at the last moment stays on disk. The regular check of M03 removes it.
- Finishing reads the whole file again. The web server waits five minutes for it; the client then asks again.
