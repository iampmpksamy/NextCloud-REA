# 6DAiNAS Cloud

> **Your Data. Your AI. Your Cloud.**

A cloud server of your own: accounts, files and devices on your own machine, without any other cloud server.

**State:** 0.4.0, a test version. **Keep a copy of your files somewhere else as well.** Until a daily backup works, the server refuses to store more than 5 GB in total. What works and what is planned: [release notes](docs/RELEASE.md), [progress](docs/MILESTONE-07-PROGRESS.md), [roadmap](design/07-implementation-plan/MASTER-ROADMAP.md).

## Install

Needs Docker with Compose. Ready-made: take the package from the [releases](https://github.com/iampmpksamy/NextCloud-REA/releases) and follow its `README.txt`. From this source:

```bash
cp .env.example .env          # set POSTGRES_PASSWORD
docker compose up -d --build
docker compose logs api       # shows the setup code
```

Open http://localhost:8080 and enter the code. Access from other devices, HTTPS, mail, updates and help: [docs/INSTALL.md](docs/INSTALL.md).

Files lie in the volume `dainas_files`, everything else in `dainas_database`. The two belong together; the server refuses to start with a mixed pair.

## What is where

| Path | Contents |
|---|---|
| `apps/api` | Server, NestJS |
| `apps/web` | Web app, Angular |
| `packages/shared-types` | Contracts between both, checked at run time |
| `packages/cloud-sdk` | Client for the API |
| `packages/safe-http` | The only way to call an address that somebody typed in |
| `packages/ui`, `packages/design-tokens` | Components, colours |
| `crates/server` | The part of the server in Rust: mail, documents, boards and Talk ([ADR-027](docs/adr/ADR-027-the-server-in-rust-beside-the-one-in-typescript.md)) |
| `crates/sync-contracts` | Path rules for the desktop sync of milestone 04 |
| `design` | Approved design, M01-R2 |
| `docs/adr` | Decisions |
| `licenses` | Licence texts of what is delivered |

## Develop

```bash
npm ci
npm run build
npm run typecheck && npm run lint

npm run test:unit && npm run test:security && npm run test:rust
TEST_DATABASE_URL=postgresql://… npm run test:server    # a PostgreSQL 17 that may be filled and emptied; for mail also tests/helpers/dovecot.sh, for documents tests/helpers/collabora.sh
TEST_DATABASE_URL=postgresql://… npm run test:e2e       # browser tests, after npm run build
npm run test:stack                                      # real containers, killed at bad moments
npm run test:upgrade                                    # version 0.3.0 updated to this one, and back
TEST_DATABASE_URL=postgresql://… npm run test:protections   # switches protections off, tests have to notice

DATABASE_URL=… DATA_DIR=./data npm run dev:api
DATABASE_URL=… DATA_DIR=./data API_URL=http://127.0.0.1:3000 npm run dev:services   # mail, documents, boards and Talk, needs Rust
npm run dev:web
```

Before an upgrade changes the database, the server writes a copy to `before-upgrades` in the data folder. How to go back: [docs/INSTALL.md](docs/INSTALL.md#go-back-after-an-update).

## Licence

Copyright (C) 2026 PMPKSAMY and the contributors of 6DAiNAS Cloud

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License, version 3, as published by the Free Software Foundation. It is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. The full text is in [LICENSE](LICENSE).

In short, and not instead of the text: you may use, change and pass it on, also for money. Whoever passes it on, or lets others use a changed version over a network, has to give them the source under the same licence.

Other licences: [what is inside](licenses/README.md), [how it was checked](docs/LICENSE-AUDIT.md), [why this one](docs/adr/ADR-025-agpl.md). Rules for contributions: [CONTRIBUTING.md](CONTRIBUTING.md).
