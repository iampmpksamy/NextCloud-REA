# System architecture

## Current implementation

| Branch | What runs | Approved |
|---|---|---|
| `milestone/01-foundation`, v0.1.0 | Web app and API that read files from a Nextcloud server | Yes |
| `milestone/02-identity-security` | The same with hardened sessions, accounts, devices, migrations | Built on approved M01-R1 |
| `milestone/03-own-server` | Prototype of our own server: accounts, files, trash, change feed, device sign-in | **No**, paused |

No desktop, phone or AI code exists; there are only Rust path rules and AI data types.

## Proposed architecture

One server owns accounts and files. Clients talk only to it. It works without any other server.

| Part | Technology | State or milestone | Responsibility |
|---|---|---|---|
| Web | Angular PWA | exists | All modules in a browser |
| API | NestJS, one application in modules | exists, storage as prototype | Accounts, permissions, files, sharing |
| Database | PostgreSQL 17 | exists | Accounts, file tree, versions, audit |
| Data folder | Files named by SHA-256 | prototype | Content of files |
| Worker | Same code base, own process | M03 | Previews, search index, backup |
| Desktop | Tauri 2 and a Rust sync engine | M04 | Folder sync, tray, file manager menus |
| Mobile | Capacitor with native plugins | M05 | Offline files, camera backup, system files |
| Office | Separate service by WOPI, optional | M06 | Editing documents |
| Calls | WebRTC and TURN, optional | M07 | Messages and calls |
| AI | API module, Ollama first | M08 | Personal and business assistant |
| Host agent | Small separate service | M10 | Updates |

## Many clients, one account

1. An app asks for the server address and shows a code. The person approves it in the browser (ADR-019).
2. Each device gets its own token and is listed under Security and devices.
3. A device sends its changes, then asks for all changes after the last number it saw (ADR-018).
4. If two devices changed the same file, both versions stay and the person decides.
5. Revoking a device ends its access at once.
6. Files shared by others are in the same list of changes, and a share that ends is a change too.

A person can add accounts from other 6DAiNAS servers in the desktop and phone apps. The web app belongs to one server. Workspaces separate personal and business files on the same server.

## Modules on each platform

Phones and tablets have every work module. Desktop apps do files, sync, notifications and settings; Mail, Calendar, Office and the other modules open in the web app, which can be installed. This avoids building each module twice.

## Stack review

| Choice | Kept because | Alternatives rejected |
|---|---|---|
| Angular, NestJS | Working, tested, one language | Rewriting in React or Next: cost without benefit |
| One API application | One developer, one deployment | Microservices: operational load |
| PostgreSQL with pgvector | One database to back up | Separate vector database |
| Tauri and Rust | Path rules exist; small footprint | Electron: size; Qt: licence and skills |
| Capacitor | Reuses web modules | Separate Kotlin and Swift apps: double work |

## Rules

1. Only the code of the file service touches the data folder, in the API and in the worker.
2. Every query is limited to what the signed-in person owns or was given.
3. Clients hold a session or device token, never the password.
4. Every write names the version it replaces, also rename, move and delete. The prototype does this only for file content. A different version on the server is a conflict, never an overwrite.
5. A module that is not installed is hidden, not faked.
6. The server calls outside addresses only for features that need it, through the address guard.

## Failure and recovery

| Failure | What the person sees | Recovery |
|---|---|---|
| No network | Offline banner, saved files | Queue continues on return |
| Session ended | Sign-in dialog, page kept | Same place after sign-in |
| Upload interrupted | Paused with progress | Continues from the received bytes |
| Two versions | Both kept, comparison | Person decides |
| Database down | Clear message, nothing faked | Restart or restore |
| Data folder and database do not match | Server refuses to start and says why | Mount the right folder |
| Files lost, server runs | Administrator restores | Restore to a copy, check, then replace |
| Machine lost | Setup page of an empty server | Setup code, backup, recovery key (FL-ADM-04) |
| Server restored | Everybody signs in again | New generation: devices compare all files and delete nothing |
| Only administrator locked out | Sign-in explains it | Reset command on the server machine, with audit entry |
| Failed update | Previous version returns | Automatic, from M10 |

## Diagrams

Each has its own editable file in `02-flowcharts/architecture`. Text versions: [current state](../02-flowcharts/mermaid/arch-current.mmd), [what stays](../02-flowcharts/mermaid/arch-reuse.mmd), [context](../02-flowcharts/mermaid/context.mmd), [containers](../02-flowcharts/mermaid/container.mmd), [API components](../02-flowcharts/mermaid/component-api.mmd), [deployment](../02-flowcharts/mermaid/deployment.mmd), [network](../02-flowcharts/mermaid/network.mmd), [trust boundaries](../02-flowcharts/mermaid/trust.mmd), [data flow](../02-flowcharts/mermaid/data-flow.mmd), [failure](../02-flowcharts/mermaid/failure.mmd), [server setup](../02-flowcharts/mermaid/server-setup.mmd), [sign-in](../02-flowcharts/mermaid/auth-sign-in.mmd), [device sign-in](../02-flowcharts/mermaid/device-sign-in.mmd), [upload](../02-flowcharts/mermaid/upload-sequence.mmd), [sync](../02-flowcharts/mermaid/sync-sequence.mmd), [assistant](../02-flowcharts/mermaid/ai-sequence.mmd).
