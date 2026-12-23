# Implementation plan

Nothing here starts before the owner approves M01-R2 and asks for a milestone. Order and tests per milestone are in [MASTER-ROADMAP.md](MASTER-ROADMAP.md); screens in [SCREEN-SPECIFICATIONS.md](SCREEN-SPECIFICATIONS.md); changed brief tasks in [TASK-CHANGES.csv](TASK-CHANGES.csv).

## Existing work and what happens to it

| Existing part | Where | State | In the new plan |
|---|---|---|---|
| Angular app shell, menu, themes, settings, session dialog | M02 branch | Built | **Keep** |
| Design tokens, components, icons | M02 branch | Built | **Keep**, add components as screens need them |
| Session hashing, CSRF, rate limits, headers, CSP | M02 branch | Built | **Keep** |
| Migration runner, Compose hardening, CI | M02 branch | Built | **Keep**, new first migration |
| Devices page, sign-out of others | M02 branch | Built | **Keep**, new source of data |
| Rust `sync-contracts` | M01 | Contract only | **Keep** for M04 |
| AI data types | M01 | Contract only | **Keep** for M08 |
| Safe HTTP client and address guard | `nextcloud-provider` | Built | **Move** to a neutral package before the provider goes; used from M03 |
| Account switching in one browser | M02 branch | Built, dropped in the prototype | **Bring back** in M02 with own accounts (F-CONN-04) |
| Diagnostics page | M02 branch | Built, dropped in the prototype | **Rebuild** in M02 as Connection check (F-CONN-05) |
| Setup, own accounts, people, limits, audit log | Own-server branch | Prototype | **Review and adopt** in M02 |
| Sign-in of apps by code | Own-server branch | Prototype | **Review and adopt** in M02 |
| File storage, uploads, trash, change feed, file pages | Own-server branch | Prototype | **Review and adopt** in M03 |
| Nextcloud provider, server discovery, Login Flow, app password sign-in, their tests | M01 and M02 | Built | **Remove from the product**; branches and history stay |
| Live staging stack with Nextcloud | M01 | Built | **Not used** by the new product; left untouched |

The prototype deleted the address guard with the provider. Adopting it must first restore that code from `milestone/02-identity-security`.

File by file: [adoption matrix](M01-R2-IMPLEMENTATION-ADOPTION-MATRIX.md). Work packages of M02: [readiness](M02-IMPLEMENTATION-READINESS.md).

Existing screens are listed in the `in_code` column of [SCREEN-INVENTORY.csv](SCREEN-INVENTORY.csv).

## Recommended next: finish M02

New branch from `milestone/03-own-server`, so all history stays connected.

| Step | Work | Finished when |
|---|---|---|
| 1 | Finish the open Docker stack and crash test of the prototype | Kill during upload and restart lose nothing |
| 2 | Independent review of the prototype against ADR-017 to 019 | Findings fixed with tests |
| 3 | Restore the address guard in a neutral package | Its tests pass again |
| 4 | Server key; second factor, passkeys, forgotten password, outgoing mail, reset command on the machine | WEB-AUTH-005 to 007 and WEB-SETTINGS-005 and 007 pass; a locked-out only administrator gets back in |
| 5 | Spaces, workspaces, members, rules (ADR-021); file rows move from person to space | Two-account tests on every route |
| 6 | Setup steps, account switching, connection check, refusing a device, remaining M02 screens | Every M02 screen in all listed states |
| 7 | Release v0.2.0 as a test version | Says "test files only" and refuses more than 5 GB in total until the M03 restore drill passed |

**Storage protection that cannot wait for M03**, because M02 already stores files: required checksum, repeated finish, crash test, matching IDs of folder and database, database dump and server key copy before each migration, and the 5 GB limit.

## Then M03

1. Change feed per space with shares; server generation with `/server-info`; version check on rename, move and delete; regular check of stored files; a scripted sync client for tests. 2. Backup, recovery key, restore, export script. 3. Restore drill onto an empty machine, with an outdated client connected afterwards. 4. Workspace files and sharing. 5. Versions, search, previews.

## How each feature is built

1. Zod schema in `packages/shared-types`, with failing-case tests.
2. Service method with permission and person filter, tested against a real PostgreSQL.
3. API route with error codes and audit entry.
4. SDK method.
5. Screen from its Screen ID, with every listed state.
6. End-to-end test of the flow, including its failure path.

## Backend work by module

| Module | Milestone | Permission check | Main failure to handle | Record kept |
|---|---|---|---|---|
| Accounts, devices, workspaces | M02 | Own account; owner; administrator | Last administrator or owner | Sign-in, revoke, role change |
| Files and uploads | M03 | Owner or share, checked at write | Other version, no space, broken line | Delete, restore |
| Backup | M03 | Administrator | Target full, check failed | Every run |
| Sharing | M03 | Owner or manager, workspace rule | Rule refuses | Create, change, revoke |
| Sync and WebDAV | M04 | Own device or app password | Two versions | Decision taken |
| Work modules | M06 | Owner or membership | Optional service missing | Send, delete |
| Talk | M07 | Room member | TURN down | Call start, recording |
| AI gateway | M08 | Source consent plus file access | Model down, no passage found | Model, sources, decision |
| Apps and automations | M09 | Granted scopes | Repeated failure pauses the automation | Every run |
| Updates, storage | M10 | Administrator, recent sign-in | Update fails | Every action |

## Release and rollback

Each module has a server-side switch, off until its completion test passes. A release needs a backup of database and data folder together, and a tested way back.

## Definition of done

Code reviewed, tests with recorded output, states built, keyboard and screen reader checked, documents updated, evidence linked on the task.
