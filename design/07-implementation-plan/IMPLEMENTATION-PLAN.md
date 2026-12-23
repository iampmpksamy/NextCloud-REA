# Implementation plan

Implementation starts only after the owner approves this revision and asks for a milestone. Order and tests per milestone are in [MASTER-ROADMAP.md](MASTER-ROADMAP.md); screens in [SCREEN-SPECIFICATIONS.md](SCREEN-SPECIFICATIONS.md).

## How each feature is built

1. Zod schema in `packages/shared-types`, with failing-case tests.
2. Provider method, tested against a throwaway Nextcloud.
3. API route with permission, account filter, audit entry and error codes.
4. SDK method.
5. Screen from its Screen ID, with every listed state.
6. End-to-end test of the flow, including its failure path.

## Recommended next: M02

| Step | Work | Finished when |
|---|---|---|
| 1 | Numbered migrations; `accounts`, `devices`, `audit_events` | Up and down tested on a copy |
| 2 | Session ID out of responses and hashed; secrets erased at sign-out; app passwords only; safe Compose defaults | Each has a test that fails without it |
| 3 | CSRF, headers, rate limits, encrypted poll token | Each has a test that fails without it |
| 4 | Apply the approved token changes | Contrast script passes on the shipped CSS |
| 5 | Navigation change; release status in Settings | Old links redirect |
| 6 | Accounts, device sign-in and revocation, session dialog | WEB-AUTH-003, WEB-AUTH-004, WEB-SETTINGS-003 pass |
| 7 | Workspaces, roles, audit page | Two-account tests on every route |

## Backend work by module

| Module | Milestone | Permission check | Main failure to handle | Record kept |
|---|---|---|---|---|
| Accounts and devices | M02 | Own account; admin for others | Upstream revocation fails: queued | Sign-in, revoke |
| Files and uploads | M03 | Upstream permission, repeated at write | ETag mismatch, no space, lost chunk | Move, delete, restore |
| Sharing | M03 | Upstream reshare right | Server policy refuses | Create, change, revoke |
| Sync records | M04 | Own device | Two versions | Decision taken |
| Work modules | M06 | Upstream | App not installed | Send, delete |
| Talk | M07 | Room member | Signaling or TURN down | Call start, recording |
| AI gateway | M08 | Source consent plus file access | Model down, no passage found | Model, sources, decision |
| Apps and automations | M09 | Granted scopes | Repeated failure pauses the automation | Every run |
| Administration | M10 | Administrator, recent sign-in | Backup or update fails | Every action |

## Release and rollback

Each module has a server-side flag, off by default until its completion test passes. A release needs a database backup and a tested way back. Files are never migrated by us before M11.

## Definition of done

Code reviewed, tests with recorded output, states built, keyboard and screen reader checked, documents updated, evidence linked on the task.
