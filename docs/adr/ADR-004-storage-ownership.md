# ADR-004: Storage Ownership

**Status:** Accepted (Milestone 01)

## Context
Connecting to an existing Nextcloud deployment must never risk data corruption, split-brain file ownership, or sync divergence.

## Decision
Nextcloud remains the **sole authoritative file storage system** during Stage 1 (M01–M10). The 6DAiNAS PostgreSQL database stores **only 6DAiNAS application metadata** (connection profiles, encrypted app tokens, preferences, redacted diagnostics, and later RAG index pointers). `NextcloudProvider` must never connect to Nextcloud's internal database or mount/mutate Nextcloud's raw data directory.

## Consequences
- Zero file duplication or stale shadow copies on the 6DAiNAS API server.
- Safe read-only and read-write WebDAV interactions preserving Nextcloud locks, shares, and versions.
