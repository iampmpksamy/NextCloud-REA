# M02: proposal and readiness

**M02 is not authorised.** This is a proposal. Nothing in it has been started.

## Goal

Version 0.2.0: a server that is installed and used without any other cloud server. Two people use it, neither can reach anything of the other, and a revoked device is cut off at once. For test files only.

## Order of all milestones

| Order | Topic | Milestone | Needs |
|---:|---|---|---|
| 1 | Core server, setup | M02 | R2 approved |
| 2 | Identity and permissions, workspaces | M02 | 1 |
| 3 | Database and storage structure | M02 structure, M03 full | 1, 2 |
| 4 | Backup and recovery | M03 | 3 |
| 5 | File operations, sharing, versions, search | M03 | 3; real files only after 4 |
| 6 | Change feed for clients | M03 | 5 |
| 7 | Web app for all of this | M02, M03, with each step | same step |
| 8 | Windows and Linux apps, WebDAV, locks | M04 | 5, 6 |
| 9 | Phones and tablets | M05 | 6, experience from 8 |
| 10 | Work modules, Office, Talk | M06, M07 | 5; 9 for phones |
| 11 | Assistants | M08 | 5, 10 |
| 12 | Apps and automations | M09 | 2, 11 |
| 13 | Guided installation, updates, NAS storage | basic in M02, full in M10 | 4 |
| 14 | Import, larger storage | M11 | 4, 13 |
| 15 | Security test and release | M12 | all |

The milestone numbers are those of the approved brief. What moved is listed in [TASK-CHANGES.csv](TASK-CHANGES.csv).

## Work packages

| # | Work | Uses | Done when |
|---:|---|---|---|
| 1 | New branch from `milestone/03-own-server`; finish the full Docker and crash test | Compose files | Kill during an upload and restart lose nothing; result recorded |
| 2 | Independent review of the prototype against ADR-017 to 021 | [Adoption matrix](M01-R2-IMPLEMENTATION-ADOPTION-MATRIX.md) | Each entry accepted, or a finding with a test |
| 3 | Bring back the address guard in a neutral package; move the security tests | Guard and tests of the M02 branch | Each protection switched off makes a test fail |
| 4 | Storage protection: required checksum, repeated finish, dump and key copy before a migration, 5 GB limit | ADR-018 | A test for each |
| 5 | Spaces: files, limit and counter belong to a space | ADR-021 | Two-account tests on every route |
| 6 | Workspaces: members, roles, rules | WEB-WORK-001, 002 | Last owner stays; a member who leaves loses access at once |
| 7 | Server key; second factor, recovery codes, passkeys; confirming risky actions | WEB-AUTH-005, 008, WEB-SETTINGS-005, 007 | A stolen password alone does not open the account |
| 8 | Outgoing mail, forgotten password, mail address, reset command | ADMIN-MAIL-001, WEB-AUTH-006, 007, WEB-SETTINGS-008, 009 | The only administrator, locked out, gets back in |
| 9 | People: remove, recover with notice; no password in the general edit route | ADMIN-USERS-001, 002 | Every takeover is logged and told |
| 10 | Setup steps, account switching, refusing a device, connection check, language | ADMIN-SETUP-001, WEB-AUTH-004, WEB-LINK-001, WEB-DIAG-001 | All M02 screens in their listed states |
| 11 | Remove the Nextcloud parts from the new branch | Matrix, "remove after approval" | Server runs with no such setting; old branches unchanged |
| 12 | Release 0.2.0 as a test version | All above | Every check below has recorded evidence |

Packages 1 to 3 come first. 5 comes before 6. 7 comes before 8 and 9. The others are independent.

## Checks

Unit, database, security, server and browser tests from a clean `npm ci`; two accounts on every route; content policy without violations; contrast; start on an empty machine; restart; upgrade refused for old databases with a clear message.

## Not in M02

Backup, sharing, versions in the interface, search, desktop and phone apps, work modules, assistants.

## Ready?

| Condition | State |
|---|---|
| R2 approved | Waiting for the owner |
| M02 asked for by the owner | No |
| Prototype to start from | Exists, paused, not approved |
| Test environment | Docker and Node 22 on this machine; tests run in a copy, because `node_modules` in the folder holds Windows files |
| GitHub issues | BLOCKED, no write access; the local backlog is used |
| Work estimate | Not given. The brief's weeks were made for a product without own storage |
