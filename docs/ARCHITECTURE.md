# System Architecture — 6DAiNAS Cloud

**Milestone:** M01 (`v0.1.0`)
**Tagline:** *Your Data. Your AI. Your Cloud.*

## 1. Architectural Strategy (Hybrid TypeScript + Rust)

6DAiNAS Cloud combines:
- **Angular (strict TypeScript)** for the responsive Web, PWA, desktop UI (inside Tauri 2), and mobile/tablet UI (inside Capacitor).
- **NestJS (Node.js LTS + TypeScript)** as the modular-monolith API gateway, session broker, SSRF security boundary, and protocol provider host.
- **PostgreSQL** for 6DAiNAS application metadata (connections, user preferences, redacted diagnostic metadata, sessions, future audit & `pgvector` AI embeddings).
- **Redis** for supported background job queues (BullMQ) and caching when background workloads are active.
- **Rust** for native desktop filesystem integration, SQLite sync journal, and high-throughput sync workers (`crates/sync-contracts` in M01, expanding to Tauri 2 + `sync-engine` in M04).

```mermaid
flowchart TB
  subgraph Clients["Cross-Platform Clients (M01: Web/PWA | M04: Desktop | M05: Mobile)"]
    WEB["Angular 22 PWA (apps/web)"]
    DESK["Tauri 2 + Rust Sync (M04)"]
    MOB["Capacitor Native (M05)"]
  end

  subgraph SharedTS["Shared TypeScript Packages"]
    UI["packages/ui"]
    TOK["packages/design-tokens"]
    SDK["packages/cloud-sdk"]
    TYPES["packages/shared-types"]
  end

  subgraph Backend["6DAiNAS API Modular Monolith (apps/api - NestJS)"]
    GW["Auth & Session Module"]
    DISC["Discovery & Diagnostics Module"]
    FILES["Files Read-Only Gateway"]
    SSRF["SSRF & URL Policy Guard"]
    PROV["CloudProvider Abstraction"]
    NC["packages/nextcloud-provider"]
  end

  subgraph Data["6DAiNAS Metadata & Cache"]
    PG[("PostgreSQL (Metadata + future pgvector)")]
    RED[("Redis (Background Jobs / Optional M01)")]
  end

  subgraph Upstream["Authoritative Storage Plane"]
    NC_SRV["Nextcloud Server (status.php / LoginFlow v2 / OCS / WebDAV)"]
    AI_GW["Provider-Agnostic AI Gateway (M08: Ollama / External)"]
  end

  WEB --> UI --> TOK
  WEB --> SDK --> TYPES
  DESK -.-> UI
  MOB -.-> UI
  SDK -->|HTTPS + HTTP-only Cookie| GW
  SDK --> DISC
  SDK --> FILES
  GW & DISC & FILES --> SSRF --> PROV --> NC
  NC -->|HTTPS / TLS Verified| NC_SRV
  GW --> PG
  Backend -.-> RED
  Backend -.-> AI_GW
```

## 2. Repository Structure (`app/` Monorepo Root)

*(Note: Inside Craft Anything, `Z:\NextCloud (REA)\app` serves as the clean Git repository & monorepo root so `Z:\NextCloud (REA)\reference`, `capture/`, and `investigation.cany/` remain untouched read-only evidence.)*

```text
app/
├── .github/
│   ├── ISSUE_TEMPLATE/
│   ├── workflows/ci.yml
│   └── PULL_REQUEST_TEMPLATE.md
├── apps/
│   ├── api/                        # NestJS 12.6.3 API gateway & Nextcloud proxy
│   └── web/                        # Angular 22.3.0 strict TypeScript + PWA
├── packages/
│   ├── cloud-sdk/                  # Typed SDK + CloudStorageProvider contract
│   ├── design-tokens/              # Light/Dark/System CSS & TS tokens
│   ├── nextcloud-provider/         # Nextcloud status.php, LoginFlow v2, OCS, WebDAV parser
│   ├── shared-types/               # Zod runtime schemas & DTO contracts (M01-M08)
│   └── ui/                         # Accessible shared Angular components
├── crates/
│   └── sync-contracts/             # Rust workspace crate (SQLite journal schema, path & conflict rules)
├── infrastructure/
│   └── docker/                     # API/Web Dockerfiles, nginx config, Postgres SQL, Nextcloud fixture init
├── tests/
│   ├── unit/                       # Pure logic, parser, SSRF, Rust & token tests
│   ├── integration/                # NestJS + local real HTTP/WebDAV/OCS Nextcloud protocol test suite
│   ├── security/                   # SSRF, TLS, two-user isolation, credential redaction tests
│   └── e2e/                        # Playwright browser, viewport, keyboard & theme tests
├── docs/                           # Architecture, ADRs, audits, roadmap & milestone reports
├── scripts/                        # GitHub automation & static build packaging helpers
├── docker-compose.yml
├── package.json
└── pnpm-workspace.yaml
```

## 3. Architecture Decision Records Index

See [`docs/adr/`](adr/README.md) for all 10 formal ADRs:
1. `ADR-001`: Hybrid TypeScript and Rust strategy
2. `ADR-002`: PostgreSQL selection over MongoDB
3. `ADR-003`: Nextcloud-compatible provider architecture
4. `ADR-004`: Storage ownership & zero file duplication
5. `ADR-005`: Authentication boundaries & credential isolation
6. `ADR-006`: Desktop synchronization architecture (Tauri 2 + Rust + SQLite)
7. `ADR-007`: Native mobile limitations & Capacitor strategy
8. `ADR-008`: AI privacy, permission-aware RAG & approval gates
9. `ADR-009`: Clean-room license strategy
10. `ADR-010`: Independent server migration gates (M11)
