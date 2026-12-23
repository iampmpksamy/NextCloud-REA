# System architecture

## Today

A browser app talks to one NestJS API. The API stores metadata in PostgreSQL and reads files from a Nextcloud-compatible server through a provider package. All four run in one Docker Compose project; the web, API and staging ports are bound to 127.0.0.1.

## Planned

The structure stays. Modules are added to the API, clients are added around it.

| Part | Technology | Milestone | Responsibility |
|---|---|---|---|
| Web | Angular PWA | exists | All modules in a browser |
| API | NestJS modular monolith | exists | Identity, permissions, upstream access |
| Provider | TypeScript package | exists | The only code that talks to the upstream server |
| Metadata | PostgreSQL 17 | exists | Accounts, sessions, audit; no file content except consented AI passages |
| Jobs | Redis and BullMQ | M08 | Indexing, automations |
| Desktop | Tauri 2 and a Rust sync engine | M04 | Folder sync, tray, file manager menus |
| Mobile | Capacitor with native plugins | M05 | Offline files, camera backup, system files |
| Calls | WebRTC, TURN, compatible signaling | M07 | Messages and calls |
| AI gateway | API module, Ollama first | M08 | Retrieval, models, approvals |
| Host agent | Small separate service | M10 | Backup, restore, update |

## Stack review

| Choice | Kept because | Alternatives rejected |
|---|---|---|
| Angular, NestJS | Working, tested, one language | Rewriting in React or Next: cost without benefit |
| Modular monolith | One developer, one deployment | Microservices: operational load |
| PostgreSQL with pgvector | One store to back up | Separate vector database |
| Tauri and Rust | Contracts exist; small footprint | Electron: size; Qt: licence and skills |
| Capacitor | Reuses web modules; native parts as plugins | Separate Kotlin and Swift apps: double work |

Accepted decisions are in `docs/adr/ADR-001` to `ADR-010`. Six more, accepted with M01-R1, are in [ADR/](ADR/README.md).

## Rules

1. Only the provider contacts the upstream server, and always through the SSRF guard.
2. The upstream server decides file permissions. We never widen them.
3. Clients hold a session or device token, never the upstream secret. The desktop client is the exception: it syncs directly and keeps its own app password in the system keystore. The API holds an encrypted copy only to revoke it (ADR-014).
4. Every write carries an ETag or an idempotency key.
5. A module reports "not available on this server" when its capability is missing.

## Failure and recovery

| Failure | What the person sees | Recovery |
|---|---|---|
| No network | Offline banner, cached files | Queue continues on return |
| Upstream in maintenance | Named state, no error code | Retry with backoff |
| Session ended | Sign-in dialog, page kept | Same place after sign-in |
| Upload interrupted | Paused with progress | Resume from the last confirmed chunk |
| Two versions | Both kept, comparison | Person decides |
| Database down | API reports unhealthy, no fallback to memory | Restart or restore |
| Failed update | Previous version returns | Automatic rollback to the last backup |

## Diagrams

Editable: `02-flowcharts/*.figcraft`. Text versions: [context](../02-flowcharts/mermaid/context.mmd), [containers](../02-flowcharts/mermaid/container.mmd), [components](../02-flowcharts/mermaid/component-api-future.mmd), [deployment](../02-flowcharts/mermaid/deployment.mmd), [network](../02-flowcharts/mermaid/network.mmd), [data flow](../02-flowcharts/mermaid/data-flow.mmd), [trust boundaries](../02-flowcharts/mermaid/trust.mmd), [sign-in](../02-flowcharts/mermaid/auth-login-flow.mmd), [device sign-in](../02-flowcharts/mermaid/device-sign-in.mmd), [sync](../02-flowcharts/mermaid/sync-sequence.mmd), [failure](../02-flowcharts/mermaid/failure.mmd).
