# API contracts

Prefix `/api/v1`. Contracts are Zod schemas in `packages/shared-types`; new ones are added there first. "Prototype" exists on `milestone/03-own-server` and must be reviewed before it is adopted. "Design" does not exist.

## Conventions

| Topic | Rule |
|---|---|
| Error | `{code, message, statusCode, requestId, timestamp, details?}`, as today |
| Sign-in | HttpOnly session cookie on web; device token on native apps (M02) |
| Link passwords | In a request body, never in an address |
| Lists | Cursor paging, at most 200 items |
| Writes to files | Name the version they replace; another version on the server returns 409 with that one. The prototype checks this only for file content |
| Restored server | `GET /server-info` names the server generation. After any 401 a client compares it: a new one means "the server was restored", not "revoked". A request with an old generation returns 410 `GENERATION_CHANGED`; the client then compares all files (designed) |
| Repeats | `Idempotency-Key` on creating folders, sharing, sending and approvals; finishing an upload twice gives the same answer (designed, not in the prototype) |
| Locked file | 423 with holder and end time (designed) |
| Risky action | 403 `CONFIRM_SIGN_IN` until `POST /auth/confirm` (designed) |
| Limits | 429 with `Retry-After` |
| Missing module | 404 with code `MODULE_NOT_AVAILABLE` (proposed) |
| Not yours | 404, the same as a missing item. 403 only for a missing role |

Shared error handling on screens: 401 opens the session dialog, 403 and 404 show the permission state, 409 opens the comparison, 429 and 5xx show retry.

The prototype has more paths that no screen names separately: `GET /account`, `GET` and `DELETE /uploads/{id}`, `POST /files/folders`, `PATCH` and `DELETE /files/{id}`, `DELETE /trash`.

## Endpoints

<!-- endpoints:start -->
### Built and tested as a prototype (31)

| Method and path | Milestone | Permission | Request | Response | Kept in | State |
|---|---|---|---|---|---|---|
| `PUT /account/preferences` | M01 | session | theme, density; language follows in M02 | saved preferences | preferences | prototype |
| `GET /auth/session` | M01 | session | none | person, CSRF token, preferences | sessions | prototype |
| `GET /roadmap` | M01 | none | none | released and planned parts | code | prototype |
| `POST /account/password` | M02 | session and password | old and new password | none; other sessions end. Removing passkeys and app passwords is designed | users, sessions | prototype |
| `GET /admin/audit` | M02 | admin | cursor | time, person, action, target. Filters, address, result and export are designed | audit_events | prototype |
| `GET /admin/users` | M02 | admin, recent sign-in for roles | account, role, limit; a first password only when creating, to be changed at the first sign-in. The prototype also takes a password when editing; that part moves to /recover | accounts | users | prototype |
| `POST /admin/users` | M02 | admin, recent sign-in for roles | account, role, limit; a first password only when creating, to be changed at the first sign-in. The prototype also takes a password when editing; that part moves to /recover | accounts | users | prototype |
| `PATCH /admin/users/{id}` | M02 | admin, recent sign-in for roles | account, role, limit; a first password only when creating, to be changed at the first sign-in. The prototype also takes a password when editing; that part moves to /recover | accounts | users | prototype |
| `POST /auth/login` | M02 | none, rate limited | username, password | session cookie, or second factor needed | users, sessions | prototype |
| `POST /auth/logout` | M02 | session | none | none | sessions | prototype |
| `GET /devices` | M02 | session | device id | browsers and devices of this person | sessions | prototype |
| `POST /devices/login` | M02 | none, rate limited | system, device name | code, poll token, address to approve | device_logins | prototype |
| `POST /devices/login/poll` | M02 | poll token | poll token | state; device token, once | sessions | prototype |
| `GET /devices/login/{code}` | M02 | session | none | name and system of the device; or refused | device_logins | prototype |
| `POST /devices/login/{code}/approve` | M02 | session in a browser | none | none | device_logins | prototype |
| `POST /devices/revoke-others` | M02 | session | device id | browsers and devices of this person | sessions | prototype |
| `DELETE /devices/{id}` | M02 | session | device id | browsers and devices of this person | sessions | prototype |
| `GET /health` | M02 | none | none | state of database and storage | live | prototype |
| `GET /setup` | M02 | code from the server log | code, name, username, password | whether setup is open; signed-in administrator | users | prototype |
| `POST /setup` | M02 | code from the server log | code, name, username, password | whether setup is open; signed-in administrator | users | prototype |
| `GET /files` | M03 | file.read | folder id; the space or share is designed | path and items | nodes | prototype |
| `GET /files/{id}` | M03 | file.read | item id | item with version and checksum | nodes | prototype |
| `GET /files/{id}/content` | M03 | file.read | Range | bytes, always as a download | data folder | prototype |
| `GET /sync/changes` | M03 | file.read | last known number; the space or share is designed | changes after it, with markers for deleted items | nodes | prototype |
| `GET /trash` | M03 | file.write | item id | items; restored item; number deleted | nodes | prototype |
| `DELETE /trash/{id}` | M03 | file.write | item id | items; restored item; number deleted | nodes | prototype |
| `POST /trash/{id}/restore` | M03 | file.write | item id | items; restored item; number deleted | nodes | prototype |
| `POST /uploads` | M03 | file.write | folder, name, size, and space (designed); then bytes from a position | received bytes | uploads, data folder | prototype |
| `PUT /uploads/{id}` | M03 | file.write | folder, name, size, and space (designed); then bytes from a position | received bytes | uploads, data folder | prototype |
| `POST /uploads/{id}/complete` | M03 | file.write | checksum (optional in the prototype, will be required), new name or replaced version | item, or 409 with the existing one. A repeated call gets 404 in the prototype and will get the same item | versions, data folder | prototype |
| `GET /admin/status` | M10 | admin | none | version, people, stored and free bytes | live | prototype |

### Designed, not built (124)

| Method and path | Milestone | Permission | Request | Response | Kept in | State |
|---|---|---|---|---|---|---|
| `PATCH /account` | M02 | session | name, picture | saved account | users | design; reading exists as prototype |
| `POST /account/email` | M02 | session and password | new address | a message to the new address | users | design |
| `POST /account/email/confirm` | M02 | one-time token from the mail | token | saved address; notice to the old one | users | design |
| `GET /account/passkeys` | M02 | session and password | passkey registration, name | passkeys | passkeys | design |
| `POST /account/passkeys` | M02 | session and password | passkey registration, name | passkeys | passkeys | design |
| `DELETE /account/passkeys/{id}` | M02 | session and password | passkey registration, name | passkeys | passkeys | design |
| `POST /account/second-factor` | M02 | session and password | secret, code | recovery codes, once | users | design |
| `GET /accounts` | M02 | session | account id | accounts used in this browser; new session token | sessions | design |
| `POST /accounts/{id}/activate` | M02 | session | account id | accounts used in this browser; new session token | sessions | design |
| `GET /admin/mail` | M02 | admin, recent sign-in | server, sender, password; test address | settings without the password; test result | settings, stored_secrets | design |
| `PUT /admin/mail` | M02 | admin, recent sign-in | server, sender, password; test address | settings without the password; test result | settings, stored_secrets | design |
| `POST /admin/mail/test` | M02 | admin, recent sign-in | server, sender, password; test address | settings without the password; test result | settings, stored_secrets | design |
| `DELETE /admin/users/{id}` | M02 | admin, recent sign-in for roles | account, role, limit; a first password only when creating, to be changed at the first sign-in. The prototype also takes a password when editing; that part moves to /recover | accounts | users | design |
| `POST /admin/users/{id}/recover` | M02 | admin, recent sign-in | new password, or second factor off | none; sessions end, audit entry, notice to the person | users, stored_secrets | design |
| `POST /auth/confirm` | M02 | session | password and code, or a passkey | session marked as recently confirmed for 10 minutes | sessions | design |
| `POST /auth/passkey/finish` | M02 | none, rate limited | nothing; then the signed answer | one-time challenge; then a session cookie | passkeys, sessions | design |
| `POST /auth/passkey/start` | M02 | none, rate limited | nothing; then the signed answer | one-time challenge; then a session cookie | passkeys, sessions | design |
| `POST /auth/password-reset` | M02 | none, rate limited | username or mail address | always the same answer | password_resets | design |
| `POST /auth/password-reset/complete` | M02 | one-time token from the mail | token, new password | none; all sessions end | password_resets, users | design |
| `POST /auth/second-factor` | M02 | first step done | code or recovery code | session cookie | users | design |
| `DELETE /devices/login/{code}` | M02 | session | none | name and system of the device; or refused | device_logins | design |
| `GET /setup/checks` | M02 | admin | none | address, certificate, storage, backup target | live | design |
| `PUT /setup/steps/{step}` | M02 | admin | step values | check result | settings | design |
| `GET /workspaces` | M02 | member; owner for changes | name, kind, rules, members and roles | workspace | workspaces, memberships | design |
| `POST /workspaces` | M02 | member; owner for changes | name, kind, rules, members and roles | workspace | workspaces, memberships | design |
| `PATCH /workspaces/{id}` | M02 | member; owner for changes | name, kind, rules, members and roles | workspace | workspaces, memberships | design |
| `GET /workspaces/{id}` | M02 | member; owner for changes | name, kind, rules, members and roles | workspace | workspaces, memberships | design |
| `POST /workspaces/{id}/activate` | M02 | member; owner for changes | name, kind, rules, members and roles | workspace | workspaces, memberships | design |
| `PUT /workspaces/{id}/members` | M02 | member; owner for changes | name, kind, rules, members and roles | workspace | workspaces, memberships | design |
| `GET /admin/backups` | M03 | admin | target, schedule | backups with their check | backups, worker | design |
| `POST /admin/backups` | M03 | admin | target, schedule | backups with their check | backups, worker | design |
| `POST /admin/backups/recovery-key` | M03 | admin and password | part of the saved key | new key with its number, once; or confirmed | server key | design |
| `GET /admin/backups/settings` | M03 | admin, recent sign-in | target, schedule | settings without secrets | settings | design |
| `PUT /admin/backups/settings` | M03 | admin, recent sign-in | target, schedule | settings without secrets | settings | design |
| `POST /admin/restores` | M03 | admin, recent sign-in | backup id; server name to confirm | copy, its check, result | backups, worker | design |
| `GET /admin/restores/{id}` | M03 | admin, recent sign-in | backup id; server name to confirm | copy, its check, result | backups, worker | design |
| `POST /admin/restores/{id}/promote` | M03 | admin, recent sign-in | backup id; server name to confirm | copy, its check, result | backups, worker | design |
| `POST /files/batch` | M03 | file.write | operation, ids, rule for taken names | result per item | nodes | design; single items exist |
| `GET /files/{id}/preview` | M03 | file.read | size | image | worker | design |
| `PUT /files/{id}/tags` | M03 | file.write | tag ids | tags | tags (new table) | design |
| `GET /files/{id}/versions` | M03 | file.read or file.write | version id | versions; restored version | versions | design, versions are already kept |
| `POST /files/{id}/versions/{v}/restore` | M03 | file.read or file.write | version id | versions; restored version | versions | design, versions are already kept |
| `GET /files?filter=favourites` | M03 | file.read | folder id; the space or share is designed | path and items | nodes | design |
| `GET /notifications` | M03 | session | id | notifications | notifications (new table) | design |
| `DELETE /notifications/{id}` | M03 | session | id | notifications | notifications (new table) | design |
| `GET /public/{token}` | M03 | link token | none | item name, size, rights, whether a password is needed | shares | design |
| `POST /public/{token}/unlock` | M03 | link token | password in the body | short-lived cookie for this link | shares | design |
| `GET /search` | M03 | session | words, type, owner, date, folder | items the person can open | search index (M03) | design |
| `GET /server-info` | M03 | none | none | product, version, server generation, enabled modules | settings | design |
| `POST /setup/restore` | M03 | code from the server log, until the server is opened | backup location, recovery key | progress, check result | worker | design |
| `GET /setup/restore` | M03 | code from the server log, until the server is opened | backup location, recovery key | progress, check result | worker | design |
| `GET /setup/restore/access` | M03 | only the browser that last entered setup code and recovery key | none | administrators, members, workspaces, shares, disabled accounts | users, memberships, shares | design |
| `POST /setup/restore/open` | M03 | only the browser that last entered setup code and recovery key | reviewed list, new password of one administrator | server opens for everybody | users, sessions | design |
| `GET /sharees` | M03 | session | words | people and workspaces | users, workspaces | design |
| `GET /shares` | M03 | share.manage | item, person or link, rights, end date, password | share | shares | design |
| `POST /shares` | M03 | share.manage | item, person or link, rights, end date, password | share | shares | design |
| `PATCH /shares/{id}` | M03 | share.manage | item, person or link, rights, end date, password | share | shares | design |
| `DELETE /shares/{id}` | M03 | share.manage | item, person or link, rights, end date, password | share | shares | design |
| `GET /sync/scopes` | M03 | session | none | spaces and shares this person may see, each with its number | spaces, shares | design |
| `GET /account/app-passwords` | M04 | session | name, scope | password, once; list without passwords | app_passwords | design |
| `POST /account/app-passwords` | M04 | session | name, scope | password, once; list without passwords | app_passwords | design |
| `DELETE /account/app-passwords/{id}` | M04 | session | name, scope | password, once; list without passwords | app_passwords | design |
| `GET /conflicts/{id}` | M04 | file.write | decision | both versions with device name; result | conflicts | design |
| `POST /conflicts/{id}/resolve` | M04 | file.write | decision | both versions with device name; result | conflicts | design |
| `PUT /files/{id}/lock` | M04 | file.write; breaking: holder, manager or owner | minutes, or reason for breaking | lock with holder and end; 423 if held by somebody else | locks | design |
| `DELETE /files/{id}/lock` | M04 | file.write; breaking: holder, manager or owner | minutes, or reason for breaking | lock with holder and end; 423 if held by somebody else | locks | design |
| `GET /activity` | M06 | session | cursor | events of items the person can open | audit_events, nodes | design |
| `GET /boards/{id}` | M06 | session | board id | lists and cards | boards (new tables) | design |
| `GET /calendars` | M06 | session | none | calendars | calendar store, also served by CalDAV | design |
| `PATCH /cards/{id}` | M06 | board.write | list, position, fields | card | boards (new tables) | design |
| `GET /contacts` | M06 | session | contact | contacts | contact store, also served by CardDAV | design |
| `PUT /contacts/{id}` | M06 | session | contact | contacts | contact store, also served by CardDAV | design |
| `GET /events` | M06 | calendar.write | range or event | events | calendar store | design |
| `PUT /events/{id}` | M06 | calendar.write | range or event | events | calendar store | design |
| `POST /mail/accounts` | M06 | session | IMAP and SMTP server, name, password | test result, mailbox without the password | stored_secrets | design |
| `DELETE /mail/accounts/{id}` | M06 | session | IMAP and SMTP server, name, password | test result, mailbox without the password | stored_secrets | design |
| `POST /mail/drafts` | M06 | session | draft | saved draft | drafts folder of the mailbox | design |
| `GET /mail/messages` | M06 | session | folder, message | messages; send receipt | the person's mailbox by IMAP and SMTP | design |
| `POST /mail/send` | M06 | session | folder, message | messages; send receipt | the person's mailbox by IMAP and SMTP | design |
| `GET /modules` | M06 | session | none | modules this person can use | settings | design |
| `GET /notes` | M06 | session | note | notes | Markdown files in the drive | design |
| `PUT /notes/{id}` | M06 | session | note | notes | Markdown files in the drive | design |
| `POST /office/session` | M06 | file.write | file id | editor address, short-lived token | office service by WOPI | design |
| `GET /photos/timeline` | M06 | file.read | cursor | photos by day | nodes, worker | design |
| `GET /tasks` | M06 | session | task | tasks | calendar store | design |
| `PUT /tasks/{id}` | M06 | session | task | tasks | calendar store | design |
| `POST /talk/meetings` | M07 | room member | room, message, call action | messages, call tickets, signals | talk tables, TURN | design |
| `GET /talk/rooms` | M07 | room member | room, message, call action | messages, call tickets, signals | talk tables, TURN | design |
| `POST /talk/rooms/{id}/call` | M07 | room member | room, message, call action | messages, call tickets, signals | talk tables, TURN | design |
| `GET /talk/rooms/{id}/messages` | M07 | room member | room, message, call action | messages, call tickets, signals | talk tables, TURN | design |
| `POST /talk/rooms/{id}/messages` | M07 | room member | room, message, call action | messages, call tickets, signals | talk tables, TURN | design |
| `WS /talk/signaling` | M07 | room member | room, message, call action | messages, call tickets, signals | talk tables, TURN | design |
| `POST /ai/chat` | M08 | ai.use | question, workspace or own, source ids | streamed answer with citation ids | assistant | design |
| `GET /ai/citations/{id}` | M08 | ai.use | id, decision or document | citation, proposal, report or fields | assistant | design |
| `GET /ai/conversations` | M08 | ai.use | conversation id | own conversations, kept 90 days | assistant | design |
| `DELETE /ai/conversations/{id}` | M08 | ai.use | conversation id | own conversations, kept 90 days | assistant | design |
| `POST /ai/extractions` | M08 | ai.use | id, decision or document | citation, proposal, report or fields | assistant | design |
| `GET /ai/memories` | M08 | ai.use | item id | own remembered items | assistant | design |
| `DELETE /ai/memories/{id}` | M08 | ai.use | item id | own remembered items | assistant | design |
| `GET /ai/proposals/{id}` | M08 | ai.use | id, decision or document | citation, proposal, report or fields | assistant | design |
| `POST /ai/proposals/{id}/decision` | M08 | ai.use | id, decision or document | citation, proposal, report or fields | assistant | design |
| `POST /ai/proposals/{id}/undo` | M08 | ai.use | id, decision or document | citation, proposal, report or fields | assistant | design |
| `PUT /ai/providers` | M08 | admin | kind, model, limits, secret | provider without the secret | settings | design |
| `POST /ai/reports` | M08 | ai.use | id, decision or document | citation, proposal, report or fields | assistant | design |
| `GET /ai/sources` | M08 | ai.use; owner for a workspace | folders, consent | sources and their state | ai_sources | design |
| `PUT /ai/sources` | M08 | ai.use; owner for a workspace | folders, consent | sources and their state | ai_sources | design |
| `GET /ai/usage` | M08 | admin | range | tokens and cost | assistant | design |
| `GET /talk/meetings/{id}/summary` | M08 | room member | room, message, call action | messages, call tickets, signals | talk tables, TURN | design |
| `POST /talk/rooms/{id}/recording` | M08 | room member | room, message, call action | messages, call tickets, signals | talk tables, TURN | design |
| `DELETE /talk/rooms/{id}/recording` | M08 | room member | room, message, call action | messages, call tickets, signals | talk tables, TURN | design |
| `GET /apps` | M09 | admin | app id, accepted permissions | apps, state, compatibility | app registry | design |
| `POST /apps/{id}/enable` | M09 | admin | app id, accepted permissions | apps, state, compatibility | app registry | design |
| `GET /automations` | M09 | automation.manage | definition | automation, test result | automations | design |
| `PUT /automations/{id}` | M09 | automation.manage | definition | automation, test result | automations | design |
| `POST /automations/{id}/test` | M09 | automation.manage | definition | automation, test result | automations | design |
| `GET /admin/health` | M10 | admin | action parameters | state and job id | api and worker | design |
| `POST /admin/jobs/{name}/restart` | M10 | admin | action parameters | state and job id | api and worker | design |
| `POST /admin/mounts/test` | M10 | admin | action parameters | state and job id | api and worker | design |
| `POST /admin/rollback` | M10 | admin, recent sign-in | version, server name to confirm | changes that would be lost; state | host agent | design |
| `GET /admin/storage` | M10 | admin | action parameters | state and job id | api and worker | design |
| `GET /admin/updates` | M10 | admin, recent sign-in | version | state and job id | host agent | design |
| `POST /admin/updates` | M10 | admin, recent sign-in | version | state and job id | host agent | design |
| `POST /admin/imports` | M11 | admin | folder, person, trial or real | counts, list of problems | imports (new table) | design |
| `GET /admin/imports/{id}` | M11 | admin | folder, person, trial or real | counts, list of problems | imports (new table) | design |
<!-- endpoints:end -->

Which screen uses which endpoint: [SCREEN-API-MAPPING.csv](../07-implementation-plan/SCREEN-API-MAPPING.csv).
