# Design approval

Status: PENDING_USER_APPROVAL

| Field | Value |
|---|---|
| Design revision | M01-R1 |
| Manifest version | 1.0.0 |
| Approved by | |
| Date | |

Only the owner may change the status.

## Decisions needed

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

## How to approve

Reply with "M01-R1 approved", with any exceptions. Implementation starts only with a separate instruction.
