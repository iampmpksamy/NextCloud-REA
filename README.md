# 6DAiNAS Cloud (`NextCloud (REA)`)

> **Your Data. Your AI. Your Cloud.**

An independent, self-hostable, AI-powered, cross-platform cloud storage, synchronization, collaboration, productivity, and business assistance ecosystem inspired by Nextcloud.

**Current Milestone:** `M01 — Foundation & Reference Engineering` (`v0.1.0`)

## System Overview

- **Frontend (`apps/web`, `packages/ui`, `packages/design-tokens`):** Angular `22.3.0` (strict TypeScript, PWA enabled, light/dark/system themes, neon-blue accent, responsive across Desktop, Laptop, Tablet, and Mobile).
- **Backend (`apps/api`):** NestJS `12.6.3` modular monolith with OpenAPI (`/api/docs`), Zod runtime validation, SSRF-hardened URL/DNS/redirect validation, AES-256-GCM session token vault, HTTP-only session cookies, and PostgreSQL metadata persistence.
- **Provider Layer (`packages/cloud-sdk`, `packages/nextcloud-provider`):** Clean-room Nextcloud integration via documented protocols (`status.php`, Login Flow v2, OCS Capabilities/User/AppPassword revocation, WebDAV `PROPFIND`).
- **Rust Sync Foundation (`crates/sync-contracts`):** Compiled & tested Rust crate establishing the M04 SQLite sync journal schema, path validation, and conflict filename rules.

## Project Structure

```text
├── .github/                  # CI workflow, PR template, issue templates
├── apps/
│   ├── api/                  # NestJS API gateway
│   └── web/                  # Angular PWA web workspace
├── packages/
│   ├── cloud-sdk/            # Typed client & CloudStorageProvider interfaces
│   ├── design-tokens/        # 6DAiNAS light/dark/system CSS & TS tokens
│   ├── nextcloud-provider/   # SSRF-safe Nextcloud protocol adapter
│   ├── shared-types/         # Zod contracts & credential redaction utilities
│   └── ui/                   # Accessible shared Angular components
├── crates/
│   └── sync-contracts/       # Rust sync journal schema & path/conflict crate
├── infrastructure/docker/    # Dockerfiles, nginx config, Postgres init, NC fixture init
├── tests/                    # Unit, integration, security & Playwright E2E tests
├── docs/                     # Architecture, ADRs, roadmap, audits & reports
├── scripts/                  # GitHub automation & static build packaging
└── docker-compose.yml        # Local stack (web, api, postgres, isolated nextcloud fixture)
```

## Quick Commands

```bash
# 1. Dependency installation (pinned npm lockfile; avoids SMB symlink restrictions on Z:\)
npm ci

# 2. Development startup (API on :3000, Web on :4200)
npm run dev:api
npm run dev:web

# 3. Production build (packages + NestJS API + Angular PWA -> dist/)
npm run build

# 4. Static analysis & tests
npm run typecheck
npm run lint
npm run test:unit
npm run test:security
npm run test:integration
npm run test:e2e
npm run test:rust

# 5. Docker Compose isolated staging stack
# .env needs SESSION_ENCRYPTION_KEY, and for the bundled staging Nextcloud also
# ALLOW_PRIVATE_LAN_SERVERS=true and ALLOW_INSECURE_HTTP_LAN=true
docker compose up -d --build
docker compose down -v   # cleanup
```

## Documentation Index

- **Discovery & Audits:** [`REFERENCE-INVENTORY.md`](docs/REFERENCE-INVENTORY.md), [`REFERENCE-ANALYSIS.md`](docs/REFERENCE-ANALYSIS.md), [`FEATURE-PARITY.md`](docs/FEATURE-PARITY.md), [`ENVIRONMENT-AUDIT.md`](docs/ENVIRONMENT-AUDIT.md), [`LICENSE-AUDIT.md`](docs/LICENSE-AUDIT.md)
- **Architecture & Roadmap:** [`MASTER-ROADMAP.md`](docs/MASTER-ROADMAP.md), [`ARCHITECTURE.md`](docs/ARCHITECTURE.md), [`BACKEND-ARCHITECTURE.md`](docs/BACKEND-ARCHITECTURE.md), [`API-CONTRACTS.md`](docs/API-CONTRACTS.md), [`SECURITY-ARCHITECTURE.md`](docs/SECURITY-ARCHITECTURE.md), [`SYNC-ARCHITECTURE.md`](docs/SYNC-ARCHITECTURE.md), [`AI-ARCHITECTURE.md`](docs/AI-ARCHITECTURE.md), [`PLATFORM-COMPATIBILITY.md`](docs/PLATFORM-COMPATIBILITY.md), [`ADRs`](docs/adr/README.md)
- **Milestone 01 Evidence:** [`MILESTONE-01-PLAN.md`](docs/MILESTONE-01-PLAN.md), [`MILESTONE-01-TEST-REPORT.md`](docs/MILESTONE-01-TEST-REPORT.md), [`MILESTONE-01-EXECUTION-REPORT.md`](docs/MILESTONE-01-EXECUTION-REPORT.md), [`DEVELOPMENT-LOG.md`](docs/DEVELOPMENT-LOG.md), [`KNOWN-ISSUES.md`](docs/KNOWN-ISSUES.md), [`RELEASE.md`](docs/RELEASE.md)
