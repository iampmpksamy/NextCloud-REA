# M01-R1 and M01-R2 compared

R1 is the approved commit `da8097b` on `milestone/01-design-foundation`. It is unchanged.

## Architecture

| Topic | M01-R1 | M01-R2 |
|---|---|---|
| What the product is | A layer in front of a Nextcloud server | A complete server of its own |
| Who owns files | The Nextcloud server | 6DAiNAS: content by checksum in a data folder, names and versions in PostgreSQL |
| Who owns accounts | The Nextcloud server | 6DAiNAS: own passwords, second factor, passkeys, roles |
| How apps sign in | Approval on the Nextcloud server, app password | Approval with a code in our web app, own token per device |
| Desktop sync | Directly with the Nextcloud server | With our API and a list of changes per space |
| Teams | Groups of the other server | Workspaces that own their files |
| Locks, versions, trash, shares | Provided by the other server | Own design |
| Backup | M10, of the other server's data | M03, before real files; restore onto an empty machine |
| Own server | A decision gate in M11 | From M02 |
| M11 | Nextcloud migration and storage engine | Neutral import, S3 as main storage |
| Decisions | ADR-011 to 016 | ADR-017 to 023 proposed; 003, 004, 005, 010, 014 would be replaced |

## Numbers

| | R1 | R2 |
|---|---:|---:|
| Features | 81 | 85 |
| Flows | 28 | 30 |
| Screens | 192 | 284 |
| Web and administration | 69 | 90 |
| Windows, Linux | 17, 17 | 18, 18 |
| Android phone, iPhone | 32, 32 | 55, 54 |
| Android tablet, iPad | 13, 12 | 25, 24 |
| Native FigCraft files | 24 | 54 |

New features: F-SYN-09 other apps, F-AI-09 business assistant, F-ADM-08 import, F-DRV-12 locks. New flows: FL-WRK-01, FL-ADM-04. No feature or flow was removed; several have a new meaning. Four web screens were retired: WEB-ONBOARD-001, WEB-CONNECT-001, WEB-CONNECT-002, WEB-AUTH-002.

## Why the screen count moved during R2

| Count | Reason |
|---:|---|
| 255 | First complete registry |
| 257 | The phone contact page showed one person only. It became a list and a detail page: AND-CONTACTS-002 and IOS-CONTACTS-002 |
| 264 | First review: AND-AUTH-004, IOS-AUTH-004, WEB-AUTH-006, WEB-AUTH-007, WEB-SETTINGS-007, ADMIN-RESTORE-001, ADMIN-BACKUP-003; flow FL-ADM-04 |
| 265 | Second look: ADMIN-MAIL-001. This is commit `d6da550` |
| 270 | Second reviewer: WEB-FILES-016, WEB-AUTH-008, WEB-SETTINGS-008, WEB-SETTINGS-009, ADMIN-RESTORE-002; feature F-DRV-12 |
| 284 | Platform reviewer: WEB-MAIL-002, WEB-MAIL-003, WEB-TALK-007; on both phones MAIL-003, TALK-004, PROFILE-003, NOTIF-002; AND-FILES-007; TAB-PROFILE-001, IPAD-PROFILE-001 |

The progress report's 426 changed files was a count in the middle of the work. The final number is in [M01-R2-FINAL-STATUS.md](M01-R2-FINAL-STATUS.md).
