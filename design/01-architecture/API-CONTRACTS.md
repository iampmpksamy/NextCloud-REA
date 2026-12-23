# API contracts

Prefix `/api/v1`. The current contracts are Zod schemas in `packages/shared-types`; new ones are added there first. Paths marked proposed do not exist.

## Conventions

| Topic | Rule |
|---|---|
| Error | `{code, message, statusCode, requestId, timestamp, details?}`, as today |
| Sign-in | HttpOnly session cookie on web; device token on native apps (M02) |
| Link passwords | In a request body, never in an address |
| Lists | Cursor paging, at most 200 items |
| Writes to files | `If-Match` with the ETag; a mismatch returns 409 and both versions |
| Repeats | `Idempotency-Key` on uploads, sharing, sending and approvals |
| Limits | 429 with `Retry-After` (proposed, M02) |
| Missing module | 404 with code `MODULE_NOT_AVAILABLE` (proposed) |
| Forbidden | 403 without saying whether the item exists |

Shared error handling on screens: 401 opens the session dialog, 403 and 404 show the permission state, 409 opens the comparison, 429 and 5xx show retry.

`GET /config/public` also exists; no screen calls it directly.

## Endpoints

<!-- endpoints:start -->
### Implemented and used by a screen (14)

| Method and path | Milestone | Permission | Request | Response | Upstream or store | Evidence |
|---|---|---|---|---|---|---|
| `POST /auth/credentials` | M01 | none | server URL, username, app password | session cookie | OCS user, WebDAV probe | implemented |
| `POST /auth/login-flow/poll` | M01 | none | server URL, or flow id | login URL, then session cookie | Login Flow v2 | implemented |
| `POST /auth/login-flow/start` | M01 | none | server URL, or flow id | login URL, then session cookie | Login Flow v2 | implemented |
| `POST /auth/logout` | M01 | session | none | whether the upstream password was revoked | DELETE core/apppassword | implemented |
| `GET /auth/session` | M01 | session | none | user, server, quota, expiry | cloud_sessions | implemented |
| `GET /diagnostics` | M01 | none; events need a session | none | security flags; this person's recent checks, secrets removed | diagnostic_events | implemented |
| `GET /files` | M01 | file.read | path, filter, cursor | items with ETag and permissions | WebDAV PROPFIND | implemented for path |
| `GET /files/details` | M01 | file.read | path, filter, cursor | items with ETag and permissions | WebDAV PROPFIND | implemented for path |
| `GET /health` | M01 | none | none | status of API and store | local | implemented |
| `GET /preferences` | M01 | session | theme, density, later language | saved preferences | user_preferences | implemented |
| `PUT /preferences` | M01 | session | theme, density, later language | saved preferences | user_preferences | implemented |
| `GET /roadmap` | M01 | none | none | milestones | local | implemented |
| `POST /servers/discover` | M01 | none | url, allowPrivateLan | origin, product, version, maintenance, modules, latency | status.php, OCS capabilities | implemented |
| `GET /ai/capabilities` | M08 | none | none | enabled: false until M08 | local | implemented |

### Proposed (96)

| Method and path | Milestone | Permission | Request | Response | Upstream or store | Evidence |
|---|---|---|---|---|---|---|
| `GET /accounts` | M02 | session | account id | accounts of this person; new session scope | accounts (new table) | own design |
| `POST /accounts/{id}/activate` | M02 | session | account id | accounts of this person; new session scope | accounts (new table) | own design |
| `GET /admin/audit` | M02 | admin | filters, cursor | audit events | audit_events (new table) | own design |
| `GET /devices` | M02 | session | device id | devices; revoked or pending | devices (new table); DELETE core/apppassword, signed in with that device's password | OBSERVED |
| `DELETE /devices/{id}` | M02 | session | device id | devices; revoked or pending | devices (new table); DELETE core/apppassword, signed in with that device's password | OBSERVED |
| `GET /workspaces` | M02 | member; admin to change members | workspace id, members and roles | workspaces; new scope | workspaces, memberships (new tables) | own design |
| `POST /workspaces/{id}/activate` | M02 | member; admin to change members | workspace id, members and roles | workspaces; new scope | workspaces, memberships (new tables) | own design |
| `POST /files/batch` | M03 | file.write | operation, paths, conflict rule | result per item | WebDAV MOVE, COPY, DELETE, MKCOL | OBSERVED |
| `GET /files/content` | M03 | file.read | path, Range | stream | WebDAV GET | OBSERVED |
| `GET /files/preview` | M03 | file.read | path, size | image | core/preview | OBSERVED |
| `PUT /files/{id}/tags` | M03 | file.write | tag ids | tags | systemtags DAV | OBSERVED |
| `GET /files/{id}/versions` | M03 | file.read or file.write | version id | versions; restored version | versions DAV | OBSERVED |
| `POST /files/{id}/versions/{v}/restore` | M03 | file.read or file.write | version id | versions; restored version | versions DAV | OBSERVED |
| `GET /files?filter=favourites` | M03 | file.read | path, filter, cursor | items with ETag and permissions | WebDAV PROPFIND | implemented for path |
| `GET /notifications` | M03 | session | id | notifications | notifications OCS | OBSERVED |
| `DELETE /notifications/{id}` | M03 | session | id | notifications | notifications OCS | OBSERVED |
| `GET /public/{token}` | M03 | link token | token | item name, size, rights, whether a password is needed | public share | DOCUMENTED |
| `POST /public/{token}/unlock` | M03 | link token | password in the body | short-lived cookie for this link | public share | DOCUMENTED |
| `GET /search` | M03 | session | query, type, owner, date, folder | results the person can open | unified search | DOCUMENTED |
| `GET /sharees` | M03 | session | query | people and groups | sharees API | OBSERVED |
| `GET /shares` | M03 | share.manage | path, target, rights, expiry, password; share id to change or stop | share | files_sharing OCS | DOCUMENTED |
| `POST /shares` | M03 | share.manage | path, target, rights, expiry, password; share id to change or stop | share | files_sharing OCS | DOCUMENTED |
| `PATCH /shares/{id}` | M03 | share.manage | path, target, rights, expiry, password; share id to change or stop | share | files_sharing OCS | DOCUMENTED |
| `DELETE /shares/{id}` | M03 | share.manage | path, target, rights, expiry, password; share id to change or stop | share | files_sharing OCS | DOCUMENTED |
| `GET /trash` | M03 | file.write | item id | items; restored path | trashbin DAV | OBSERVED |
| `DELETE /trash/{id}` | M03 | file.write | item id | items; restored path | trashbin DAV | OBSERVED |
| `POST /trash/{id}/restore` | M03 | file.write | item id | items; restored path | trashbin DAV | OBSERVED |
| `POST /uploads` | M03 | file.write | path, size, checksum, chunk | upload id, received chunks, final ETag | uploads DAV | OBSERVED |
| `PUT /uploads/{id}/chunks/{n}` | M03 | file.write | path, size, checksum, chunk | upload id, received chunks, final ETag | uploads DAV | OBSERVED |
| `POST /uploads/{id}/complete` | M03 | file.write | path, size, checksum, chunk | upload id, received chunks, final ETag | uploads DAV | OBSERVED |
| `GET /conflicts/{id}` | M04 | file.write | decision | both versions with device name; result | conflicts (new table), reported by the device | own design |
| `POST /conflicts/{id}/resolve` | M04 | file.write | decision | both versions with device name; result | conflicts (new table), reported by the device | own design |
| `POST /devices/login-flow/poll` | M04 | none | server URL and device name, or flow id | login URL; then device token, and for desktop its own app password once | Login Flow v2, devices (new table) | OBSERVED |
| `POST /devices/login-flow/start` | M04 | none | server URL and device name, or flow id | login URL; then device token, and for desktop its own app password once | Login Flow v2, devices (new table) | OBSERVED |
| `GET /activity` | M06 | session | cursor | events | activity API v2 | OBSERVED |
| `GET /boards/{id}` | M06 | session | board id | lists and cards | Deck app API | UNVERIFIED |
| `GET /calendars` | M06 | session | none | calendars | CalDAV | DOCUMENTED |
| `PATCH /cards/{id}` | M06 | board.write | list, position, fields | card | Deck app API | UNVERIFIED |
| `GET /contacts` | M06 | session | contact | contacts with ETag | CardDAV | DOCUMENTED |
| `PUT /contacts/{id}` | M06 | session | contact | contacts with ETag | CardDAV | DOCUMENTED |
| `GET /events` | M06 | calendar.write | range or event | events with ETag | CalDAV | DOCUMENTED |
| `PUT /events/{id}` | M06 | calendar.write | range or event | events with ETag | CalDAV | DOCUMENTED |
| `GET /mail/messages` | M06 | session | folder, message | messages; send receipt | Mail app or IMAP and SMTP | UNVERIFIED |
| `POST /mail/send` | M06 | session | folder, message | messages; send receipt | Mail app or IMAP and SMTP | UNVERIFIED |
| `GET /notes` | M06 | session | note | notes with ETag | Notes app API | UNVERIFIED |
| `PUT /notes/{id}` | M06 | session | note | notes with ETag | Notes app API | UNVERIFIED |
| `POST /office/session` | M06 | file.write | file id | editor URL, short-lived token | WOPI or ONLYOFFICE | DOCUMENTED |
| `GET /photos/timeline` | M06 | file.read | cursor | photos by day | WebDAV search, core/preview | DOCUMENTED |
| `GET /tasks` | M06 | session | task | tasks | CalDAV VTODO | DOCUMENTED |
| `PUT /tasks/{id}` | M06 | session | task | tasks | CalDAV VTODO | DOCUMENTED |
| `POST /talk/meetings` | M07 | room member | room, message, call action | messages, call tickets, signals | Talk app API and signaling | UNVERIFIED |
| `GET /talk/rooms` | M07 | room member | room, message, call action | messages, call tickets, signals | Talk app API and signaling | UNVERIFIED |
| `POST /talk/rooms/{id}/call` | M07 | room member | room, message, call action | messages, call tickets, signals | Talk app API and signaling | UNVERIFIED |
| `GET /talk/rooms/{id}/messages` | M07 | room member | room, message, call action | messages, call tickets, signals | Talk app API and signaling | UNVERIFIED |
| `POST /talk/rooms/{id}/messages` | M07 | room member | room, message, call action | messages, call tickets, signals | Talk app API and signaling | UNVERIFIED |
| `WS /talk/signaling` | M07 | room member | room, message, call action | messages, call tickets, signals | Talk app API and signaling | UNVERIFIED |
| `POST /ai/chat` | M08 | ai.use | question, source ids | streamed answer with citation ids | AI gateway | own design |
| `GET /ai/citations/{id}` | M08 | ai.use | id, decision or document | citation, proposal or fields | AI gateway | own design |
| `GET /ai/conversations` | M08 | ai.use | conversation id | own conversations; kept 90 days | ai_conversations (new table) | own design |
| `DELETE /ai/conversations/{id}` | M08 | ai.use | conversation id | own conversations; kept 90 days | ai_conversations (new table) | own design |
| `POST /ai/extractions` | M08 | ai.use | id, decision or document | citation, proposal or fields | AI gateway | own design |
| `GET /ai/memories` | M08 | ai.use | item id | own remembered items | ai_memories (new table) | own design |
| `DELETE /ai/memories/{id}` | M08 | ai.use | item id | own remembered items | ai_memories (new table) | own design |
| `GET /ai/proposals/{id}` | M08 | ai.use | id, decision or document | citation, proposal or fields | AI gateway | own design |
| `POST /ai/proposals/{id}/decision` | M08 | ai.use | id, decision or document | citation, proposal or fields | AI gateway | own design |
| `POST /ai/proposals/{id}/undo` | M08 | ai.use | id, decision or document | citation, proposal or fields | AI gateway | own design |
| `PUT /ai/providers` | M08 | admin | kind, model, limits, secret | provider without the secret | AI gateway | own design |
| `GET /ai/sources` | M08 | ai.use | paths, consent | sources and index state | ai_sources (new table) | own design |
| `PUT /ai/sources` | M08 | ai.use | paths, consent | sources and index state | ai_sources (new table) | own design |
| `GET /ai/usage` | M08 | admin | range | tokens and cost | AI gateway | own design |
| `GET /talk/meetings/{id}/summary` | M08 | room member | room, message, call action | messages, call tickets, signals | Talk app API and signaling | UNVERIFIED |
| `POST /talk/rooms/{id}/recording` | M08 | room member | room, message, call action | messages, call tickets, signals | Talk app API and signaling | UNVERIFIED |
| `DELETE /talk/rooms/{id}/recording` | M08 | room member | room, message, call action | messages, call tickets, signals | Talk app API and signaling | UNVERIFIED |
| `GET /apps` | M09 | admin | app id, accepted permissions | apps, state, compatibility | app registry | own design |
| `POST /apps/{id}/enable` | M09 | admin | app id, accepted permissions | apps, state, compatibility | app registry | own design |
| `GET /automations` | M09 | automation.manage | definition | automation, test result | automations (new table) | own design |
| `PUT /automations/{id}` | M09 | automation.manage | definition | automation, test result | automations (new table) | own design |
| `POST /automations/{id}/test` | M09 | automation.manage | definition | automation, test result | automations (new table) | own design |
| `GET /admin/backups` | M10 | admin | action parameters | state and job id | host agent, worker | own design |
| `POST /admin/backups` | M10 | admin | action parameters | state and job id | host agent, worker | own design |
| `GET /admin/health` | M10 | admin | action parameters | state and job id | host agent, worker | own design |
| `GET /admin/metrics` | M10 | admin | none | CPU, memory, disk | serverinfo | OBSERVED |
| `POST /admin/mounts/test` | M10 | admin | action parameters | state and job id | host agent, worker | own design |
| `POST /admin/restores` | M10 | admin | action parameters | state and job id | host agent, worker | own design |
| `GET /admin/roles` | M10 | admin | action parameters | state and job id | host agent, worker | own design |
| `POST /admin/rollback` | M10 | admin | action parameters | state and job id | host agent, worker | own design |
| `GET /admin/storage` | M10 | admin | action parameters | state and job id | host agent, worker | own design |
| `GET /admin/updates` | M10 | admin | action parameters | state and job id | host agent, worker | own design |
| `POST /admin/updates` | M10 | admin | action parameters | state and job id | host agent, worker | own design |
| `GET /admin/users` | M10 | admin | account, groups, quota | accounts | provisioning_api | OBSERVED |
| `POST /admin/users` | M10 | admin | account, groups, quota | accounts | provisioning_api | OBSERVED |
| `PUT /admin/users/{id}` | M10 | admin | account, groups, quota | accounts | provisioning_api | OBSERVED |
| `GET /setup/checks` | M10 | one-time setup token | step values | check results | host agent | own design |
| `POST /setup/code` | M10 | none, rate limited | setup code | one-time setup token | host agent | own design |
| `POST /setup/{step}` | M10 | one-time setup token | step values | check results | host agent | own design |
| `PUT /workspaces/{id}/members` | M10 | member; admin to change members | workspace id, members and roles | workspaces; new scope | workspaces, memberships (new tables) | own design |
<!-- endpoints:end -->

Which screen uses which endpoint: [SCREEN-API-MAPPING.csv](../07-implementation-plan/SCREEN-API-MAPPING.csv).
