# ADR-003: Nextcloud-Compatible Provider Architecture

**Status:** Accepted (Milestone 01)

## Context
Users already operate Nextcloud servers (e.g., `globalconnect.6dainas.cloud`), while the long-term roadmap includes evaluating an independent 6DAiNAS storage server in M11.

## Decision
Define a strict `CloudStorageProvider` contract (`packages/cloud-sdk`) and implement `NextcloudProvider` (`packages/nextcloud-provider`) using only documented Nextcloud HTTP interfaces (`status.php`, Login Flow v2, OCS APIs, SabreDAV WebDAV, CalDAV/CardDAV, Talk OCS).

## Consequences
- Clients and NestJS controllers depend only on `CloudStorageProvider` DTOs.
- Future independent backend development (M11) requires implementing the same provider interface without rewriting clients.
