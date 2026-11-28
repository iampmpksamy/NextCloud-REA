# ADR-001: Hybrid TypeScript and Rust Strategy

**Status:** Accepted (Milestone 01)

## Context
6DAiNAS Cloud must deliver a rich cross-platform web/PWA workspace, a modular cloud gateway, AI orchestration, and eventually high-performance native desktop filesystem synchronization for Windows and Linux.

## Decision
Use **Angular + TypeScript** for the shared frontend, **Node.js LTS + NestJS + TypeScript** for the API modular monolith, and **Rust** (`crates/sync-contracts` in M01, expanding to **Tauri 2** and `sync-engine` in M04) for native desktop filesystem watching, SQLite journal management, and transfer workers.

## Consequences
- Fast UI/API iteration in one strict TypeScript toolchain (`packages/shared-types`).
- Native desktop sync avoids Electron bloat and C++/Qt licensing entanglement while achieving memory-safe filesystem performance.
