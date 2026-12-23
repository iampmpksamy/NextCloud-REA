# Database design

## Today

Five tables in `infrastructure/docker/postgres/init.sql`, no foreign keys, two indexes.

| Table | Holds | Note |
|---|---|---|
| `server_connections` | Checked servers | |
| `pending_login_flows` | Sign-ins in progress | `poll_token` is plain text |
| `cloud_sessions` | Sessions and encrypted upstream secret | ID is plain text; the secret stays after sign-out; expired rows remain |
| `user_preferences` | Theme, density | |
| `diagnostic_events` | Redacted check results | Scoped by person |

[Current diagram](../02-flowcharts/mermaid/erd-current.mmd)

## Proposed

[Proposed diagram](../02-flowcharts/mermaid/erd-proposed.mmd). The existing tables remain.

| Table | Milestone | Purpose | Kept for |
|---|---|---|---|
| `accounts` | M02 | One row per person and server | Until removed |
| `devices` | M02 | Signed-in devices; token as a hash, the device's app password encrypted | Secret erased at revocation, row 90 days later |
| `workspaces`, `memberships` | M02 | Personal and business spaces, roles | Until removed |
| `audit_events` | M02 | Who did what; append-only | 1 year, adjustable |
| `conflicts` | M04 | Path, device, both ETags, decision | 90 days after the decision |
| `ai_sources` | M08 | Folders the person allowed, and separately whether external models may see them | Until withdrawn |
| `ai_chunks` | M08 | Passages and vectors | Deleted with the source |
| `action_proposals` | M08 | Exact changes, decision, time | 1 year |
| `ai_conversations`, `ai_memories` | M08 | Chat history; remembered items | 90 days; until deleted |
| `automations`, `automation_runs` | M09 | Definitions and results | Runs for 90 days |

Retention periods are proposals.

## Rules

- Every query on personal data filters by account. A test runs each route as a second account.
- `ai_chunks` holds copies of file text. This is the one departure from "no content in our database". It needs consent, is removed when consent ends, and access is checked again upstream at question time.
- `audit_events` never holds secrets or file content; the API role may insert but not update or delete.
- Indexes to add: `devices(account_id)`, `audit_events(account_id, at desc)`, `ai_chunks` by source plus a vector index, `automation_runs(automation_id, started_at desc)`.

## Migrations

Today the schema is created twice, in `init.sql` and in `metadata-store.service.ts`. M02 should move to numbered migrations with one source. Each migration needs a tested way back and a backup first. The first migration changes `cloud_sessions` to a hashed ID and erases old secrets; people sign in again.
