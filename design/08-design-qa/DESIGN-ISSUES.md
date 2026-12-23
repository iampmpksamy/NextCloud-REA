# Design issues

## Open in the design

| ID | Severity | Issue | Plan |
|---|---|---|---|
| DI-01 | Medium | No reference videos, screenshots or APKs exist, so mobile parity rests on protocols and documentation | Owner may supply media |
| DI-02 | Medium | Talk, Mail, Notes and Boards endpoints are unverified upstream | Test against a server with those apps before M06 and M07 |
| DI-03 | Low | HTML prototypes are clickable pictures: no typing, scrolling or hover | Labelled in the files |
| DI-04 | Low | Themes in the HTML prototypes are light only; dark is in the high-fidelity files | Accept |
| DI-05 | Low | Dialog, Toast, Tooltip, Progress, Skeleton and EmptyState exist as components but screens draw them from basic layers | Build the coded components from the library versions |
| DI-07 | Low | In the phone prototypes, every citation opens the same stand-in document | Accept |
| DI-06 | Low | The engine's audit still lists low and medium notes, mostly small spacing off the 4 px grid and unbound values equal to a token | Review with M02 components |

## Found in the existing application

Evidence is in [CODEBASE-AUDIT.md](../00-discovery/CODEBASE-AUDIT.md). None was changed or reported on GitHub, because write access is missing.

| ID | Type | Issue |
|---|---|---|
| APP-01 | Bug, reproduced | Product name clipped at 390 px after sign-in on Linux Chromium |
| APP-02 | Accessibility | Four light colours miss 4.5:1 on common backgrounds; control borders miss 3:1 |
| APP-03 | Security task | No CSRF token, security headers or rate limits |
| APP-04 | Security task | Poll token stored in plain text |
| APP-05 | Test task | End-to-end test tied to Microsoft Edge |
| APP-07 | Security, confirmed in source | Session ID readable by script and stored in plain text |
| APP-08 | Security, confirmed in source | Upstream secret kept after sign-out; no clean-up of expired rows |
| APP-09 | Security, confirmed in source | Ordinary account passwords accepted and stored encrypted |
| APP-10 | Security, confirmed in source | Compose defaults: plain HTTP and private addresses allowed, cookie not Secure; memory store accepted without `DATABASE_URL` |
| APP-06 | Documentation | Schema, package manager and Node version differ from the docs |

## Blocked

| ID | Blocker | Effect |
|---|---|---|
| BLK-01 | The signed-in GitHub account has no write access; the linked project board does not open | Issues and milestones not updated; [TASK-BACKLOG.md](../07-implementation-plan/TASK-BACKLOG.md) replaces them |
| BLK-04 | No Mac, signing accounts or test devices | iOS parts of M05 and M12 cannot be verified |
| BLK-05 | Reference media missing | See DI-01 |

## Fixed during review

Found by our own checks: two undersized-target groups, clickable links under dialogs, a contrast miss (4.45), a cut-off message box on tablets, unbound spacing tokens.

Found by the independent reviewer (25 findings, all accepted):

| Finding | Fix |
|---|---|
| Desktop sign-in and remote revocation did not fit direct sync | ADR-014 rewritten, `/devices/login-flow`, new table fields and sequence |
| Session ID exposure, kept secrets, basic passwords, database failure behaviour and HTTP defaults missing or wrong in the audit | Checked in the source, audit and security pages corrected |
| Phone sign-out could lose unsent edits | Sign-out sheet names them first |
| Conflict flow stopped before the choice; tablets had none | Chosen and result screens on every platform |
| Conflict records without a home | `conflicts` table, device name on screen |
| Shares could not be changed or stopped; link password in an address | PATCH, DELETE and unlock endpoints; remove buttons |
| External consent was one switch | Permission per source |
| Approval lacked paths, expiry, result, undo | Added, with partial failure shown |
| Emptying the trash had no confirmation | Typed confirmation on web and phones |
| Restore could replace the live server unchecked; incomplete backup called good | Check in a copy first; "last good" corrected |
| Server setup could be taken over | Setup code |
| Backup setup, lock choice and recording consent were missing | Seven new screens |
| Missing workspace, memory and history contracts | Endpoints and tables added |
| Wrong expiry time, contradictory sync status and sample data | Corrected |
| Registry fields copied from flows; milestones differed | Written per feature; milestones aligned |

The fixes were checked by the scripts and by viewing the screens. The reviewer did not look at them a second time.
