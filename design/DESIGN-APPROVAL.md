# Design approval

Status: APPROVED

| Field | Value |
|---|---|
| Design revision | M01-R2 |
| Design commit | `958575583e12` on `milestone/01-design-r2` |
| Manifest | `DESIGN-MANIFEST.json`, version 1.0.0, revision M01-R2 |
| Approved by | Repository owner, in the working session: "Yes" to the question whether M01-R2, design commit `958575583e12`, is approved including the ten recommendations below |
| Date | 2026-12-23 |

Only the owner may change the status.

## Decisions for M01-R2

Approved without exceptions, so all ten recommendations are accepted. This is not permission to push, and it does not start M02.

| # | Question | Recommendation |
|---|---|---|
| 1 | Accept ADR-017: own server, no Nextcloud connection? It replaces ADR-003, 004, 005, 010 and 014 | Yes, this is the owner's request |
| 2 | Accept ADR-018 to 022: storage by checksum, apps approved with a code, open standards and one worker, spaces that own files, file locks? | Yes |
| 3 | Adopt the paused prototype on `milestone/03-own-server` as the base, after a review? | Yes; starting again would cost the tests that already pass |
| 4 | Move backup and restore from M10 to M03, and store no real files before the restore drill passed? | Yes |
| 5 | Workspaces instead of separate user groups? | Yes; one idea less to learn |
| 6 | On desktop, open Mail, Calendar and the other work modules in the web app? | Yes; otherwise each is built twice |
| 7 | Remove four screens that chose or approved another server, and add those listed in the changelog? | Yes |
| 8 | Accept that files are not encrypted by us, and that whoever controls the machine can read them? | Yes for 1.0, stated in the setup guide |
| 9 | Recovery targets: at most 24 hours of work lost, 4 hours to return for 2 TB, 7 daily, 4 weekly and 12 monthly backups? | Yes as targets; they must be measured in M03 |
| 10 | Push messages (ADR-023): build without them, and decide before M05 whether you run an optional relay? | Yes; without a relay a closed phone app does not ring for calls |

Still open from before, not needed for this approval:

| # | Topic |
|---|---|
| 11 | Permission to push to the public repository. Nothing has been pushed |
| 12 | Write access to GitHub for issues and milestones |
| 13 | A Mac, signing accounts and test devices before M05 |

## What happens next

Work stops here until the owner asks for a milestone by name. The recommended one is M02.

## History

**M01-R1**: approved by the repository owner on 2026-12-23, in the working session: "M01-R1 approved", no exceptions. Its decisions, all accepted as recommended:

| # | Question | Recommendation |
|---|---|---|
| 1 | Accept the four darker light-theme colours and the new control border? | Yes: shipped values miss WCAG AA |
| 2 | Move setup steps out of the menu and release status into Settings? | Yes |
| 3 | Inter everywhere, or Plus Jakarta Sans as the TypeScript tokens say? | Inter: already what people see |
| 4 | Accept proposed decisions ADR-011 to ADR-016? | Yes; ADR-014 matters most |
| 5 | Start M02 with the session fixes APP-07 to APP-10? | Yes, before anyone outside uses it |
| 6 | Add password recovery hand-off (F-AUTH-06), not in the brief? | Yes, it is one link |
| 7 | Remove the production address as the default suggested server? | Yes: the code is public |
| 8 | May this package be pushed to the public repository? | Fix APP-07 to APP-10 first: the audit describes open weaknesses. Nothing has been pushed |
| 9 | Restore write access to GitHub for issues and milestones? | Needed before M02; until then the local backlog applies |
| 10 | Provide a Mac, signing accounts and test devices before M05? | Needed only from M05 |

Decisions 4 and 6 of R1 are changed by R2: ADR-014 is replaced, and the password is now ours.
