# Architecture audit, M01-R2

PASS means: designed, consistent, and checked by a reviewer who did not write it. It does not mean built or tested. "Prototype" is code on `milestone/03-own-server`.

## Independence

No part of the proposed server needs Nextcloud. It appears only in history, in the reference analysis and in the list of parts to remove. The prototype's source has no such dependency; one old GitHub script still names it.

## Required parts

| Part | Where designed | Prototype | Milestone | Design |
|---|---|---|---|---|
| Setup and onboarding | FL-ADM-01, ADMIN-SETUP | Yes, code and first administrator | M02 | PASS |
| Identity, sign-in | FL-AUTH-01, ADR-019 | Yes | M02 | PASS |
| Second factor, passkeys | F-AUTH-05 | No | M02 | PASS |
| People and groups | F-ADM-02; workspaces take the role of groups | Partly | M02 | PASS, decision 5 |
| Workspaces | F-AUTH-07, ADR-021 | No | M02 | PASS |
| Roles | F-AUTH-08 | Administrator and member | M02 | PASS |
| Devices | FL-CONN-01, FL-AUTH-04 | Yes | M02 | PASS |
| File storage and metadata | ADR-018 | Yes, per person | M03 | PASS |
| File permissions | ADR-021, F-SHR-01 | Owner only | M03 | PASS |
| File locks | ADR-022, F-DRV-12 | No | M04 | PASS |
| Upload, download, resume | FL-DRV-02, `/uploads` | Yes | M03 | PASS |
| Versions | F-DRV-09 | Kept, not shown | M03 | PASS |
| Trash | F-DRV-08 | Yes | M03 | PASS |
| Public links | F-SHR-02, F-SHR-03 | No | M03 | PASS |
| Change feed | ADR-018, ADR-021 | Yes, per person | M03 | PASS |
| Device sync, conflicts, offline | FL-SYN-01 to 04, FL-MOB | No client exists | M04, M05 | PASS |
| Backup and restore | FL-ADM-03, FL-ADM-04 | No | M03 | PASS |
| Limits | F-DRV-11 | Yes, per person | M02 | PASS |
| Audit log | F-ADM-06 | Partly | M02 | PASS |
| Administration | ADMIN screens | Partly | M02, M10 | PASS |
| Personal and business assistant | F-AI-01 to 09, ADR-015 | Types only | M08 | PASS |
| Integrations | F-SYN-09, F-APP | No | M04, M06, M09 | PASS |
| Deployment, updates | ADR-016, ADR-020, FL-ADM-03 | Compose file; full test open | M02, M10 | PASS |

Who owns which data: table in [SYSTEM-ARCHITECTURE.md](../01-architecture/SYSTEM-ARCHITECTURE.md).

## Storage integrity

| Danger | Design | In the prototype | Test planned |
|---|---|---|---|
| Half-written file | Flush, read back, compare, rename, then commit | Yes | Kill at each step |
| Row without content | Content is in place before the commit | Yes, tested with a failing database | M02, M03 |
| Content without a row | Removed by the worker after a day | **No** | M03 |
| Broken transfer | Continues from the received bytes | Yes, tested | Kept |
| Damaged transfer | Required checksum | **Optional today** | M02 |
| Two writers | The replaced version is named; 409 | File content only, **not rename, move, delete** | M03 |
| Repeated request | Same answer for 7 days | **No, answers 404** | M02 |
| Two devices offline | Both versions stay | Server side only | M04 |
| Silent damage on disk | Every file read again within 30 days | **No**, only size is checked when opening | M03 |
| Database down | Clear error, nothing in memory | Yes | Kept |
| Disk full | Checked before each upload, reserve kept | Yes, tested; parallel uploads can use the same free space | M03 |
| Disk error | Named file, alarm, repair from backup | **No** | M03 |
| Folder and database do not match | Server refuses to start | Yes, tested | Kept |
| Rights of others | Space check in one place; 404 | Yes, per person, tested | Every route |
| Backup during work | Deletion paused, snapshot, list with checksums | **No backup** | M03 |
| Restore | Empty machine, recovery key, access review, new generation | **No** | M03 drill |
| Network folder as data folder | Refused | **No check** | M03 |

Bold entries are known gaps. They are work items, not passed tests. Disaster recovery has **not** been tested.

## Needed before M03

M02 already stores test files, so these belong to M02: required checksum, repeated finish, crash test of the whole stack, database dump and server key copy before each migration, a 5 GB limit until the restore drill passed.

## Recovery targets

Proposed, not measured: at most 24 hours of work lost, 4 hours to return for 2 TB. Decision 9.
