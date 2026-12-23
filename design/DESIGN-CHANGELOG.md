# Design changelog

## M01-R2, 23 December 2026

Waiting for approval. The owner asked for an individual server without any Nextcloud connection, and for the gaps found in an audit of R1 to be closed.

**Changed**
- Architecture, data, security, API and all diagrams describe our own server. Four new decisions, ADR-017 to 020, are proposed.
- Web sign-in uses our own username and password. Apps are approved with a code.
- Roadmap: accounts and setup in M02, storage and backup in M03. M11 is import and growth.
- Each feature says whether it is in approved code, a prototype, or planned.

**Added**
- Business assistant, workspaces, second factor, connect a device, other apps, restore onto an empty server, recovery key, check of a restored copy, passkeys, forgotten password, outgoing mail, file import.
- Mail, Calendar, Contacts, Notes, Tasks, Boards, Documents, Media, Automations and the business assistant on phones and tablets. Calls, workspace and server health on phones. Home on iPad.
- One FigCraft file per diagram, per journey group, per platform design and per platform prototype.
- `TASK-CHANGES.csv`: what happens to each changed task of the brief.

**Corrected after an independent review** (4 blockers, 17 major, 17 minor findings) and its second look (18 more points): see [DESIGN-ISSUES.md](08-design-qa/DESIGN-ISSUES.md).

**Removed**
- WEB-ONBOARD-001, WEB-CONNECT-001, WEB-CONNECT-002, WEB-AUTH-002: they chose or approved another server. Their IDs are not used again.
- `MASTER-DESIGN`, `TABLET-UI`, `DESKTOP-PROTOTYPE` and `MOBILE-PROTOTYPE`, replaced by the canonical file and separate ones. The old files are in Git.

## M01-R1, 23 December 2026

First revision for review. Approved by the owner on 2026-12-23, without changes.

Changes compared with the shipped v0.1.0 interface, all proposals:

- Text, accent, success and warning colours are darker in the light theme; a new border colour for controls.
- Setup steps leave the permanent menu after sign-in; release status moves to Settings.
- Inter is the only text face.
