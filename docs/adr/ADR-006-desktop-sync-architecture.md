# ADR-006: Desktop Synchronization Architecture

**Status:** Accepted (Milestone 01; Implementation in M04)

## Context
A web interface alone cannot replace native folder synchronization on Windows and Linux.

## Decision
Build the M04 desktop client using **Tauri 2** (reusing the Angular UI) paired with a **Rust background sync engine** and a local **SQLite WAL synchronization journal** (`crates/sync-contracts` establishes the M01 data contract).

## Consequences
- Avoids shipping Chromium + Node.js twice (unlike Electron) while retaining strong filesystem safety and predictable conflict preservation (`conflicted copy`).
