# Codebase audit

## State for M01-R2

Read on 23 December 2026. Nothing in the application was changed for this revision. Test results are from the sessions that built each branch; they were not repeated for R2.

| | `milestone/02-identity-security` (f44a2ff) | `milestone/03-own-server` (f6412de) |
|---|---|---|
| Purpose | M02, steps 1 to 6 of the R1 plan | Prototype of the own server |
| Files | Read-only from a Nextcloud server | Own storage: upload, download, folders, rename, move, trash, change feed; old versions are kept, but no route shows them |
| Accounts | From the other server | Own accounts, roles, setup, limits |
| Checks | Unit, database, integration, security, browser and live tests PASS | Build checks, 35 server and 6 browser tests PASS |
| Not finished | Workspaces, roles, audit page | Full Docker stack and crash test: NOT finished |
| Approved | Built on approved M01-R1 | No, paused |

Known gaps of the prototype: rename, move and delete do not check the version; no copy; restore from trash goes to the top folder when the old one is gone, without asking; name and picture cannot be changed; people can be disabled, not removed; account switching, the diagnostics page and the address guard of the M02 branch were dropped. Language cannot be chosen in either branch.

Missing in both: sharing, versions in the interface, search, previews, backup, workspaces, second factor, desktop and phone apps, work modules, AI.

What stays and what is replaced: [reuse map](../02-flowcharts/mermaid/arch-reuse.mmd) and the [implementation plan](../07-implementation-plan/IMPLEMENTATION-PLAN.md).

---

## Original audit for M01-R1

Commit `1163b70`, read on 23 December 2026. About 8,900 lines. Nothing in the application was changed.

## Inventory

| Path | Contents | State |
|---|---|---|
| `apps/web` | Angular 22 PWA | Implemented for M01 |
| `apps/api` | NestJS: auth, discovery, files, preferences, system | Implemented for M01 |
| `packages/nextcloud-provider` | WebDAV and OCS client, safe HTTP, SSRF guard | Implemented, read-only |
| `packages/shared-types` | Zod schemas; AI contracts | Implemented; AI is contract only |
| `packages/design-tokens`, `ui`, `cloud-sdk` | Tokens, components, API client | Implemented |
| `crates/sync-contracts` | Path rules, conflict names, journal types | Contract only, no sync engine |
| `infrastructure/docker` | PostgreSQL schema, nginx | Implemented |
| `tests` | Unit, security, integration, end to end, live | 39 cases |

## Workflows traced

| Workflow | Path through the code | Finding |
|---|---|---|
| Connect | `/connect` → `POST /servers/discover` → SSRF guard → `status.php`, OCS | Complete |
| Browser sign-in | `/auth` → `login-flow/start`, `poll` → `pending_login_flows` → `cloud_sessions` | Complete; poll token stored in plain text |
| App password | `/auth` → `POST /auth/credentials` → OCS user check → encrypted secret | Complete; also accepts an ordinary account password (`basic`), which cannot be revoked upstream |
| Browse | `/files` → `GET /files` → WebDAV PROPFIND | Complete, read-only |
| Sign out | `POST /auth/logout` → local revoke and upstream `DELETE core/apppassword` | Works, but the encrypted secret stays in the row |
| Preferences | `/settings/appearance` → `PUT /preferences` → `user_preferences` | Complete |

## Implemented, partial, missing

- Implemented: 11 web routes and the API routes listed in [API-CONTRACTS.md](../01-architecture/API-CONTRACTS.md).
- Partial: sessions (no device list), preview and quota (details only), account page.
- Contract only: sync, AI.
- Missing: every write to files, sharing, search, desktop and mobile apps, work modules, administration.
- Mocked: none found. If a configured PostgreSQL is unreachable, the API keeps running and answers requests with an error; it does not fall back to memory. If no `DATABASE_URL` is set, it uses memory and reports the store as connected.

## Checks run on this commit

Run on Linux, Node 22, in a separate copy of the commit made with `git archive`. The live test suite was not run.

| Check | Result |
|---|---|
| `npm run typecheck`, `npm run lint` (in the repository) | PASS |
| `npm ci`, `npm run build` | PASS |
| Unit, security, integration tests | PASS: 7, 8 and 5 tests |
| `cargo test`, sync contracts | PASS: 4 tests |
| End-to-end test as committed | FAIL here: it asks for Microsoft Edge, which is not installed |
| End-to-end test with Chromium, changed only in the copy | 1 of 2 cases PASS. The other stops at one check: the signed-in header at 390 px clips the product name. With only that check relaxed, the whole workflow passes |
| Vitest inside the repository folder | BLOCKED: `node_modules` there holds Windows binaries |
| Docker staging stack, live tests | NOT TESTED in this milestone |

## Observations

| # | Observation | Where | Handled in |
|---|---|---|---|
| 1 | No CSP or other security headers, CSRF token or rate limiting | `apps/api/src`, `nginx.conf` | M02, ADR-012 |
| 2 | `poll_token` stored unencrypted | `infrastructure/docker/postgres/init.sql` | M02 |
| 3 | The session ID, which is the cookie value, is returned in JSON, so script can read it despite HttpOnly | `auth.module.ts:30`, `schemas.ts:82` | M02, first |
| 4 | Session IDs are stored in plain text as the primary key | `init.sql`, `cloud_sessions` | M02, first |
| 5 | Sign-out sets only `revoked_at`; the encrypted upstream secret remains and expired rows are never removed | `metadata-store.service.ts:455` | M02, first |
| 6 | Compose defaults allow private addresses and plain HTTP, with a cookie that is not Secure | `docker-compose.yml:62-64` | M02: safe defaults, visible warning |
| 7 | A missing `DATABASE_URL` is not refused in production-like settings | `metadata-store.service.ts:274` | M02 |
| 8 | Encryption key is one SHA-256 of the setting, not a slow derivation | `common/crypto.util.ts` | M02: require a random 32-byte key |
| 9 | Fonts differ: tokens name Plus Jakarta Sans, the CSS uses Inter | `packages/design-tokens/src` | Decision 3 |
| 10 | `docs/BACKEND-ARCHITECTURE.md` lists columns that differ from the schema | docs | M02 documentation task |
| 11 | Docs mention pnpm and Node 26; the project uses npm and this host has Node 22 | docs | M02 documentation task |
| 12 | Default suggested server is the production address | `runtime-config.ts` | Decision 7 |
| 13 | Staging runs Nextcloud 30.0, the analysed reference is 35.0.3 | `docker-compose.yml` | M02: align |
| 14 | The product name is clipped in the signed-in header at 390 px on Linux Chromium. Likely cause (inferred): the font is named but not shipped, and a wider fallback is used | `apps/web`, end-to-end test line 146 | M02: ship the font, retest |
| 15 | The end-to-end test needs Microsoft Edge, so it cannot run on a plain Linux machine | `tests/e2e/web-ui.e2e.test.ts` | M02 test task |

Observations 1 to 8 and 12 to 15 were handled on `milestone/02-identity-security`, except shipping the font (14). The diagrams of v0.1.0 are in the Git history of M01-R1.
