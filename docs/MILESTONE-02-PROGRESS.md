# Milestone 02 progress

Based on the approved design M01-R1. Branch `milestone/02-identity-security`. Not released.

| Step of the plan | State |
|---|---|
| 1. Numbered migrations | Done, three so far |
| 2. Session token hidden and hashed, secrets erased, app passwords only, safe Compose defaults | Done |
| 3. CSRF, headers, rate limits, encrypted poll token | Done |
| 4. Approved colours | Done |
| 5. Navigation; release status in Settings | Done. Old addresses redirect |
| 6. Accounts, device sign-in and revocation, session dialog | Done for web. Device sign-in exists as API only; the apps come in M04 and M05 |
| 7. Workspaces, roles, audit page | Open |

## Evidence, 23 December 2026, Linux, Node 22

| Check | Result |
|---|---|
| Build, type check, lint | PASS |
| Unit, security, integration | PASS |
| Migrations on PostgreSQL 17 (`npm run test:database`) | PASS, 5 tests: upgrade from v0.1.0, down and up, failed migration, parallel starts, session life cycle |
| Accounts and devices (`tests/security/accounts-devices.test.ts`) | PASS, 8 tests |
| End to end in Chromium under the nginx Content Security Policy | PASS, 3 tests, including account switching, revoking and an ended session |
| Live, real Nextcloud 30.0 and the full Compose stack | PASS, 6 tests. A revoked session's app password gets 401 from Nextcloud itself |
| Each protection switched off in turn | A test failed in all 13 cases |

## Different from the approved design

- The design expected everybody to sign in again after the first migration. Tokens are hashed in place instead, because dropping the sessions would have left their app passwords valid on the server.
- Expired sessions are now also revoked on the server. Before, their app passwords stayed valid there.

- There is no separate `devices` table. A signed-in browser and a signed-in device are the same record in `cloud_sessions`: one token hash, one app password. Two tables would have needed two copies of the revocation logic.
- `accounts` and `audit_events` come with step 7, which is the first to use them.

## API added

| Path | Use |
|---|---|
| `GET /accounts`, `POST /accounts/{id}/activate` | Accounts of this browser; switching gives a new session token |
| `POST /devices/login-flow/start`, `/poll` | Sign-in for apps. The device token is returned once; desktops also get their app password once |
| `GET /devices`, `DELETE /devices/{id}`, `POST /devices/revoke-others` | Only for the caller's own account |

Apps send `Authorization: Bearer`. A device token does not work as a cookie, nor a cookie as a bearer token. A device is signed out after 90 days without use.

## Known limits

- Rate limits are kept in memory of one API process.
- Existing test staging stacks need two settings in `.env`; see the changelog.
- Inter is named but not shipped with the app.
