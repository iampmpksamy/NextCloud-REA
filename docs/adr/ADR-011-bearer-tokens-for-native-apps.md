# ADR-011: Bearer tokens for native apps

**Status:** Accepted with M01-R1, 2026-12-23. Applies from M02.

## Context
Native apps cannot rely on browser cookies.

## Decision
Issue a revocable device token, stored only in the system keystore and hashed on the server.

## Rejected alternatives
Sharing the web cookie: fragile across webviews. Storing the upstream password on phones: harder to revoke centrally.

## Consequences
A device list and revocation become possible. The API must accept two sign-in kinds.
