# Requirements

Every feature with its role, permissions, inputs, outputs, rules, errors and acceptance criteria is in [FEATURE-REGISTRY.json](../07-implementation-plan/FEATURE-REGISTRY.json). This page holds what applies across features.

## Set by the owner on 23 December 2026

1. 6DAiNAS Cloud is an individual server product. No connection to Nextcloud.
2. Several clients connect to it and sync.
3. Completed development and history are preserved. The existing Nextcloud server stays untouched.

## Approved requirements

The 155 tasks in the approved brief (M01.01 to M12.14). Those that assumed another server are changed one by one in [TASK-CHANGES.csv](../07-implementation-plan/TASK-CHANGES.csv). Tasks and features are linked in [TRACEABILITY-MATRIX.csv](../07-implementation-plan/TRACEABILITY-MATRIX.csv).

## Proposed by this design, not yet approved

| ID | Proposal | Why |
|---|---|---|
| F-AUTH-05 | Own second factor and passkeys | No other server does it for us now |
| F-AUTH-06 | Forgotten password: by administrator, by mail, or by a command on the machine | We own the password now |
| F-SYN-09 | WebDAV for other apps | Explorer and Finder without our app |
| F-ADM-08 | Bring files in from a folder or export | Replaces the Nextcloud migration |
| F-ADM-04 in M03 | Backup seven milestones earlier | We now hold the only copy |

Features without a task of their own in the brief: F-CONN-02, F-CONN-05, F-AUTH-06, F-HOME-01, F-SET-02, F-RDM-01.

## Qualities

| Area | Requirement | Checked by |
|---|---|---|
| Integrity | Checksum matches after every transfer; no silent overwrite | M03 and M04 fault tests |
| Durability | Restore onto an empty machine gives back every file. Proposed: at most 24 hours of work lost, 4 hours to return for 2 TB | M03 restore drill, before real files |
| Isolation | No account can read another's files, preferences or devices | Two-account tests on every route |
| Accessibility | WCAG 2.2 AA; targets at least 24 px on web, 44 pt on iOS, 48 dp on Android | Validator now, assistive technology in M12 |
| Privacy | No content sent to an external model without consent per source | M08 tests |
| Performance | Proposed budgets: folder of 1,000 items usable in 2 s on a LAN; interaction response under 200 ms | Not measured yet |
| Offline | Mobile and desktop open files marked offline without a network | M04, M05 device tests |
| Language | All text external to code; dates and numbers by locale | M02 onward |

## Assumptions

1. One household or office per server: tens of people, one machine. Not measured beyond that.
2. Office editing and calls need optional extra services.
3. Mail uses a mailbox the person already has. We do not run a mail server.
4. One developer works with AI assistance; the brief's week ranges are estimates and were made for a product without own storage.
5. Local AI hardware varies, so model size is an administrator's choice.

## Decisions waiting for the owner

Listed once, in [DESIGN-APPROVAL.md](../DESIGN-APPROVAL.md).
