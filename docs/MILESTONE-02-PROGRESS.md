# Milestone 02 progress

Based on the approved design M01-R1. Branch `milestone/02-identity-security`. Not released.

| Step of the plan | State |
|---|---|
| 1. Numbered migrations | Done. `accounts`, `devices` and `audit_events` come with the features that use them |
| 2. Session token hidden and hashed, secrets erased, app passwords only, safe Compose defaults | Done |
| 3. CSRF, headers, rate limits, encrypted poll token | Done |
| 4. Approved colours | Done |
| 5. Navigation; release status in Settings | Open |
| 6. Accounts, device sign-in and revocation, session dialog | Open |
| 7. Workspaces, roles, audit page | Open |

## Evidence, 23 December 2026, Linux, Node 22

| Check | Result |
|---|---|
| Build, type check, lint | PASS |
| Unit, security, integration | PASS |
| Migrations on PostgreSQL 17 (`npm run test:database`) | PASS, 5 tests: upgrade from v0.1.0, down and up, failed migration, parallel starts, session life cycle |
| End to end in Chromium under the nginx Content Security Policy | PASS, 2 tests |
| Live, real Nextcloud 30.0 and the full Compose stack | PASS, 5 tests |
| Each protection switched off in turn | A test failed in all 7 cases |

## Different from the approved design

- The design expected everybody to sign in again after the first migration. Tokens are hashed in place instead, because dropping the sessions would have left their app passwords valid on the server.
- Expired sessions are now also revoked on the server. Before, their app passwords stayed valid there.

## Known limits

- Rate limits are kept in memory of one API process.
- Existing test staging stacks need two settings in `.env`; see the changelog.
- Inter is named but not shipped with the app.
