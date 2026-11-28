# ADR-010: Independent Server Migration Gates

**Status:** Accepted (Milestone 01; Gate in M11)

## Context
Building an independent Nextcloud-compatible storage server simultaneously with M01–M10 clients would multiply risk of data loss and protocol drift.

## Decision
Defer any independent 6DAiNAS storage backend until Milestone 11, gated by explicit ADR approval after M01–M10 clients, sync engine, AI assistant, and backup/restore suites are stable. Migration requires non-destructive import/export checksum verification and tested rollback paths.
