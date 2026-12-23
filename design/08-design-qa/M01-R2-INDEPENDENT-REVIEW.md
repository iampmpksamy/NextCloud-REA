# Independent review, M01-R2

Three reviewers, each a separate agent that had not built the design. They read the files, the source on both code branches, and the exported pictures. They could not change anything. Classes: P0 critical, P1 major, P2 not critical, P3 small.

| Round | Subject | Found | Result |
|---|---|---|---|
| A1 | First complete R2 | 4 blockers (P0), 17 P1, 17 P2 or P3 | Fixed |
| A2 | The same reviewer checks the fixes | No blocker fully open; 18 points, of them 9 P1 | Fixed |
| B1 | A new reviewer, commit `d6da550` | 0 P0, 8 P1, 14 P2, 6 P3 | Fixed, one point explained |
| B2 | The same reviewer checks the fixes | 0 P0, 1 P1, 5 P2, some P3 | Fixed |
| C1 | A new reviewer, the 270 screens of that time and 7 platforms | 0 P0, 3 P1, 19 P2, P3 list | Fixed, three P3 accepted |
| D | Last check of the B2 and C1 fixes | **0 P0, 0 P1**, 4 P2, 5 P3 | Changed; these last changes were checked by us only |

## Rounds A1 and A2

Restore onto an empty machine, recovery key, reset command for a locked-out administrator, server generation after a restore; the business assistant no longer hints at hidden files; readable secrets protected by a server key; phones show the code to compare; address guard planned earlier; setup in one order; workspaces instead of groups; honest feature states. Then: setup code on the restore page, passkeys removed with a new password, rollback treated as a restore, numbered recovery keys, takeover by an administrator is logged and told.

## Round B1

| ID | Finding | Resolution |
|---|---|---|
| P1-1 | File locks not designed | ADR-022, F-DRV-12, WEB-FILES-016, endpoints, table |
| P1-2 | Workspace files had no owner in the data model | ADR-021: spaces own files, limit and counter |
| P1-3 | How a backup stays consistent was not defined | ADR-018: deletion paused, snapshot, list with checksums; people keep working |
| P1-4 | A restored copy brought back withdrawn rights | Carried over from the live server; review page after a lost machine |
| P1-5 | Administrator password rule could be bypassed | One route only; the prototype's second way is listed for removal |
| P1-6 | A stolen session could change the mail address and take over | Password, confirmation, notice; WEB-SETTINGS-008 |
| P1-7 | Upload diagram in an unsafe order | Corrected; the prototype was right |
| P1-8 | Push cannot work as drawn on a self-hosted server | ADR-023; works without push; relay is the owner's decision |
| P2-1 | No recovery targets | Proposed in SYSTEM-ARCHITECTURE, decision 9 |
| P2-2, 3, 4 | Repeated finish, optional checksum, damaged or orphaned content | ADR-018, listed as prototype gaps |
| P2-5 to 14 | Generation too late, recent sign-in, passkey wording, password page, backup disk, diagram lines, task split, audit screen, space for a restore, iOS uploads | Corrected in the documents, screens and plan |
| P3-2 | iPhone upload bar looks like a notification | It is a Live Activity; now labelled in the picture |
| other P3 | Milestones, names, wording | Corrected |

## Round B2

| Class | Finding | Resolution |
|---|---|---|
| P1 | After a lost machine, a former administrator could sign in first and take over | Nobody can sign in until the browser with setup code and recovery key has finished the review |
| P2 | Endpoints did not name spaces; move to spaces dated differently; broken diagram text; missing owner decisions; first password of a new person | Corrected |
| P3 | Lock holder, folders with locks, restore test interval, matrix wording | Corrected |
| P3 | Deployment board: worker lines share a path | Accepted, said in its subtitle |

## Round C1

| ID | Finding | Resolution |
|---|---|---|
| P1-1 | Tablets had no way to trash, workspace, sign-out and more | TAB-PROFILE-001, IPAD-PROFILE-001 |
| P1-2 | Nobody could receive a call | WEB-TALK-007, AND-TALK-004, IOS-TALK-004; missed calls; notice without push |
| P1-3 | A mailbox could not be connected | WEB-MAIL-003, WEB-MAIL-002, phone pages, folders |
| P2 | Desktop without a link to the web app; uninstall on Linux; Flatpak limit; code on the same phone; Android permission dialog; Android file picker; native parts not named; way back from folders; two pages without a way in; account switcher; notifications in the app; move dialog; roles in examples; boards without Done; contradicting numbers | Corrected |
| P3 | About 15 wording and sample data points | Corrected |
| P3 | Web calendar shows a work week, tablets seven days; status bars always show Wi-Fi; version numbers differ by milestone | Accepted; the last is explained in the README |

## Round D

The reviewer confirmed that all three P1 of round C1 and the P1 of round B2 are fixed, and found no new P0 or P1.

| Class | Finding | Resolution |
|---|---|---|
| P2 | If the browser is lost during a restore, nobody could open the server | New setup code and recovery key let another browser continue |
| P2 | Requests for notifications, microphone and camera not described | Rule in the feature specification; not drawn |
| P2 | The iPhone call page is not what iOS shows for a closed app | Labelled: shown while the app is open |
| P2 | Two desktop controls looked like own functions | Labelled as opening in the web app |
| P3 | Four pictures from before the last build; two texts and one role | Exported again and viewed; corrected |

## Not reviewed by anybody else

The changes of round D, the dark versions of the last 14 new screens, `.figcraft` files opened in the desktop app, and the approved brief itself.
