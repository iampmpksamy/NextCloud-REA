# Design issues

What reviewers found and how it was solved is in [M01-R2-INDEPENDENT-REVIEW.md](M01-R2-INDEPENDENT-REVIEW.md). No P0 or P1 is open. This page lists what remains.

## Open in the design

| ID | Class | Issue | Plan |
|---|---|---|---|
| DI-01 | P2 | No reference videos, screenshots or APKs exist, so mobile parity rests on documentation | Owner may supply media |
| DI-08 | P2 | Week ranges come from a brief for a product without own storage; probably too short | Estimate again after M02 |
| DI-09 | P2 | Loading, empty, error and offline states are drawn for Files on web and phone only. Other modules name theirs in the specification | Draw or decide them when each module is built |
| DI-10 | P2 | Statements about iOS, Android and Windows interfaces come from general knowledge, not from a test build | Small test builds at the start of M04 and M05 |
| DI-12 | P2 | Permission requests for notifications, microphone and camera are described, not drawn | Draw them in M05 and M07 |
| DI-03 | P3 | HTML prototypes are clickable pictures: no typing, scrolling or hover | Labelled in the files |
| DI-04 | P3 | HTML prototypes are light only; dark is in the high-fidelity files | Accept |
| DI-05 | P3 | Six components exist but screens draw them from basic layers | Build the coded components from the library versions |
| DI-06 | P3 | The engine's audit lists low and medium notes, mostly spacing off the 4 px grid | Review with M02 components |
| DI-07 | P3 | In the phone prototypes, every citation opens the same stand-in document | Accept |
| DI-11 | P3 | Deployment board: worker lines share a path; web calendar shows a work week; status bars always show Wi-Fi | Accept |

## Found in the existing application

| ID | Issue | State |
|---|---|---|
| APP-01 | Product name clipped at 390 px on Linux Chromium | Font not shipped yet; open for M02 |
| APP-02 | Light colours below 4.5:1 | Changed on `milestone/02-identity-security` |
| APP-03, 04, 07 to 10 | Security weaknesses of v0.1.0 | Fixed with tests on `milestone/02-identity-security`; v0.1.0 itself still has them |
| APP-05 | End-to-end test tied to Microsoft Edge | Runs in Chromium on that branch |
| APP-06 | Documentation differs from code | Not checked again |
| APP-11 | Prototype: rename, move and delete do not check the version | Open, M03 |
| APP-12 | Prototype: address guard, account switching and connection check were dropped | Open, M02 |
| APP-13 | Prototype: full Docker stack and crash test not finished | Open, M02 |
| APP-14 | Prototype: checksum optional; repeated finish answers 404 | Open, M02 |
| APP-15 | Prototype: content whose commit failed stays on disk; no regular check of stored files | Open, M03 |
| APP-16 | Prototype: an administrator can set a password in the general edit route without a notice | Open, M02 |

None was reported on GitHub, because write access is missing.

## Blocked

| ID | Blocker | Effect |
|---|---|---|
| BLK-01 | No write access to GitHub; the linked project board does not open | Issues and milestones not updated; [TASK-BACKLOG.md](../07-implementation-plan/TASK-BACKLOG.md) replaces them |
| BLK-04 | No Mac, signing accounts or test devices | iOS parts of M05 and M12 cannot be verified |
| BLK-05 | Reference media missing | See DI-01 |
