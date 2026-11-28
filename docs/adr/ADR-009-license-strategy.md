# ADR-009: Clean-Room License Strategy

**Status:** Accepted (Milestone 01)

## Context
Upstream Nextcloud Server and Talk Desktop are licensed under **AGPL-3.0**, and Nextcloud Desktop/Android/iOS are **GPL-2.0 / GPL-3.0**.

## Decision
Maintain a strict clean-room codebase: zero copied Nextcloud source code, icons, CSS, or proprietary assets. Interact solely through public network protocols and select MIT/Apache-2.0/BSD runtime dependencies. Keep repository licensing provisionally marked until final commercial/open-core selection prior to M12.
