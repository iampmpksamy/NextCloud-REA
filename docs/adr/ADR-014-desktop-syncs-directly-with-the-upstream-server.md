# ADR-014: Desktop syncs directly with the upstream server

**Status:** Accepted with M01-R1, 2026-12-23. Applies from M04.

## Context
File content could pass through our API or go straight to the server.

## Decision
The Rust engine talks WebDAV to the upstream server directly. Each device gets its own upstream app password:

1. The device starts sign-in at our API, which runs Login Flow v2 for it.
2. The person approves in the browser. The API receives the app password.
3. The API stores it encrypted, and hands it to the desktop once, with a device token. The desktop keeps both in the system keystore.
4. To revoke, the API signs in upstream with that same app password and deletes it, then erases its copy. This works for a lost device. If the server is unreachable, the request is queued and shown as pending.

The API also holds conflict records, so any device can show them.

## Rejected alternatives
- Everything through the API: double traffic and a single point of failure.
- The desktop signs in upstream alone: we could not revoke a lost laptop, because the app password endpoint deletes only the password used for the call.

## Consequences
Sync works when our API is down. The API database holds one encrypted secret per device, as it already does per web session, so key protection matters more. Path and conflict rules exist in Rust and TypeScript and need shared test cases. Step 4 must be proved against staging before M04 starts.

**Evidence, 23 December 2026:** the live test signs in to Nextcloud 30 with an app password, deletes it through the API's stored copy, and then gets 401 when using that password directly. Desktop sync itself is not built.
