# ADR-012: CSRF token, headers and rate limits before file writes

**Status:** Accepted with M01-R1, 2026-12-23. Applies from M02.

## Context
The code has none of the three, and M03 adds writes.

## Decision
Add all three in M02, before any write endpoint exists.

## Rejected alternatives
Relying on SameSite only: does not cover every case. Leaving it to the reverse proxy: self-hosted setups differ.

## Consequences
Small cost on each write. CSP must be tested with the Office editor in M06.
