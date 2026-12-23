# Database design

## Current implementation

The approved code (`milestone/02-identity-security`) stores connections, sessions, preferences and check results. It has no table for files, because files stay on another server. Three numbered migrations.

The prototype (`milestone/03-own-server`) replaces this with one new first migration:

| Table | Holds |
|---|---|
| `settings` | Server ID and state of the setup |
| `users` | Name, role, password hash, storage limit, change counter |
| `sessions` | Browsers and devices; token only as a hash |
| `device_logins` | Codes waiting for approval, 10 minutes |
| `preferences` | Theme, density |
| `audit_events` | Who did what |
| `blobs` | One row per different content |
| `nodes` | Files and folders, also markers for deleted ones |
| `versions` | Every saved version of a file |
| `uploads` | Uploads in progress, 7 days |

[Diagram](../02-flowcharts/mermaid/erd-core.mmd)

## Proposed

The prototype tables become the base. [Later tables](../02-flowcharts/mermaid/erd-later.mmd):

| Table | Milestone | Purpose | Kept for |
|---|---|---|---|
| `users.email`, `stored_secrets`, `passkeys`, recovery codes | M02 | Second factor, passkeys, password mail | Until turned off |
| `password_resets` | M02 | One-time links, only as hashes | 30 minutes |
| `settings.generation` | M03 | Changes at every restore | Always |
| `spaces`, `memberships` | M02 | Personal and shared spaces, limits, counters, roles, rules (ADR-021) | Until removed |
| `shares`, `share_exits` | M03 | Shares with people, workspaces and links; items that left a share; link and password as hashes | 90 days after the end |
| `backups` | M03 | Each backup, the number of its key and the result of its check | As long as the backup |
| `locks` | M04 | Who is changing a file (ADR-022) | 30 minutes, renewed |
| `app_passwords`, `conflicts` | M04 | Other apps; decisions about two versions | Until removed; 90 days |
| Calendars, contacts, tasks, boards | M06 | Own storage of the work modules | Until deleted |
| `ai_sources`, `ai_chunks` | M08 | Allowed folders; passages and vectors | Until consent ends |
| `action_proposals` | M08 | Exact changes, decision | 1 year |
| `ai_conversations`, `ai_memories` | M08 | Chat history; remembered items | 90 days; until deleted |
| `automations`, `automation_runs` | M09 | Definitions and results | Runs for 90 days |

Retention periods are proposals. Limit, counter and files belong to a person in the prototype. They move to `spaces` (ADR-021) in M02, before any release. There are no separate groups; a workspace takes that role.

## Rules

- Every query on personal data filters by person or membership. A test runs each route as a second account.
- File content is only in the data folder. `ai_chunks` holds copies of text; it needs consent and is deleted with it.
- `audit_events` never holds secrets or file content.
- A released migration is never edited. Each has a tested way back and needs a backup first. Until the backup of M03 exists, the server itself writes a database dump and a copy of the server key before each migration.

## From the old schema to the new

There is no automatic migration. The old database holds only sessions and preferences for another server, and no files. The new server starts with an empty database and an empty data folder under new volume names, so the old volumes stay untouched.
