# Design issues

## Open in the design

| ID | Severity | Issue | Plan |
|---|---|---|---|
| DI-01 | Medium | No reference videos, screenshots or APKs exist, so mobile parity rests on documentation | Owner may supply media |
| DI-03 | Low | HTML prototypes are clickable pictures: no typing, scrolling or hover | Labelled in the files |
| DI-04 | Low | Themes in the HTML prototypes are light only; dark is in the high-fidelity files | Accept |
| DI-05 | Low | Dialog, Toast, Tooltip, Progress, Skeleton and EmptyState exist as components but screens draw them from basic layers | Build the coded components from the library versions |
| DI-06 | Low | The engine's audit still lists low and medium notes, mostly small spacing off the 4 px grid | Review with M02 components |
| DI-07 | Low | In the phone prototypes, every citation opens the same stand-in document | Accept |
| DI-08 | Medium | Week ranges come from a brief for a product without own storage; they are probably too short now | Estimate again after M02 |

DI-02 (unverified Nextcloud endpoints) is closed: they are no longer used.

## Found in the existing application

| ID | Type | State |
|---|---|---|
| APP-01 | Product name clipped at 390 px on Linux Chromium | Font not shipped yet; open for M02 |
| APP-02 | Light colours below 4.5:1 | Changed on `milestone/02-identity-security` |
| APP-03, 04, 07, 08, 09, 10 | Security weaknesses of v0.1.0 | Fixed with tests on `milestone/02-identity-security`; v0.1.0 itself still has them |
| APP-05 | End-to-end test tied to Microsoft Edge | Runs in Chromium on that branch |
| APP-06 | Documentation differs from code | Not checked again |
| APP-11 | Prototype: rename, move and delete do not check the version | Open, first task of M03 |
| APP-12 | Prototype: address guard, account switching and connection check were dropped | Open, M02 |
| APP-13 | Prototype: full Docker stack and crash test not finished | Open, first task of M02 |

None was reported on GitHub, because write access is missing.

## Blocked

| ID | Blocker | Effect |
|---|---|---|
| BLK-01 | The signed-in GitHub account has no write access; the linked project board does not open | Issues and milestones not updated; [TASK-BACKLOG.md](../07-implementation-plan/TASK-BACKLOG.md) replaces them |
| BLK-04 | No Mac, signing accounts or test devices | iOS parts of M05 and M12 cannot be verified |
| BLK-05 | Reference media missing | See DI-01 |

## Fixed during the review of M01-R2

| Finding | Fix |
|---|---|
| **Blocker:** no way to restore when the machine is lost | FL-ADM-04, ADMIN-RESTORE-001, restore from the setup page |
| **Blocker:** backup key never shown or asked for | Recovery key in ADMIN-BACKUP-003; no backup before it is saved |
| **Blocker:** a sole administrator could be locked out for good | Reset command on the server machine, planned in M02 |
| **Blocker:** a restore would break sync and revive revoked devices | Server generation; all sessions and links end; clients compare and delete nothing |
| Business assistant hinted at files a person cannot open | Removed from screens, rules and acceptance |
| Readable secrets had no protection in the plan | Server key from M02, outside the database |
| "Trust this browser" had no design | Removed |
| Password mail, passkeys and refusing a device had no endpoints | Endpoints, tables, three screens |
| Phones never showed the code to compare | AND-AUTH-004, IOS-AUTH-004; QR code fills in only the address |
| Shared files missing from the change feed | Part of ADR-018 and first task of M03 |
| Prototype gaps not named; six feature states wrong | Audit, plan and registry corrected |
| Update accepted an incomplete backup; rollback hid data loss | Fresh complete backup required; warning added |
| Import dropped equal files in different places | Skips only the same content in the same place |
| Address guard planned too late; milestone dependencies missing | M02; dependencies corrected |
| Host agent had too many duties | Updates only; the worker does the rest |
| Setup steps in three different orders | Administrator first, then the steps |
| Groups undefined, server and workspace roles mixed | Workspaces replace groups; roles separated |
| Release page showed the old plan | Filled from the registry |
| Account switching and diagnostics page missing in the plan | Two rows added |
| 17 minor points in diagrams, sample data and tables | Corrected |

The reviewer then checked the fixes: no blocker fully open, 8 findings only partly fixed, 10 new points. All 18 were changed:

| Finding | Fix |
|---|---|
| Restore page did not ask for the setup code | Field added |
| Accounts disabled after the backup would return silently | Kept disabled, or a clear request to check |
| Passkeys survived every recovery | Removed with a new password |
| Passkey sign-in and mail server had no contract | Endpoints, ADMIN-MAIL-001, mail address |
| Manual rollback ignored the restore rules | It is a restore |
| Devices would misread a restored server | Own message and code, full comparison |
| Recovery key could be replaced without warning | Key numbers on every backup |
| Administrator could take over an account unseen | Recent sign-in, audit entry, notice; stated openly |
| Source list showed hidden sources to members | Members see only what they can open |
| 9 smaller points | Corrected |

Nobody but the author has checked these last 18 changes.

The R1 review (25 findings) is in the Git history of this file.
