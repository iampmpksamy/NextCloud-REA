# ADR-005: Authentication Boundaries

**Status:** Accepted (Milestone 01)

## Context
6DAiNAS Cloud acts as a gateway between browsers/devices and self-hosted Nextcloud instances that may enforce MFA and per-device app password revocation.

## Decision
1. Prefer **Nextcloud Login Flow v2** (`POST /index.php/login/v2` + poll) so raw primary passwords are entered only on the Nextcloud server and 6DAiNAS receives a revocable App Password.
2. Never expose upstream Nextcloud App Passwords or basic credentials to browser `localStorage`/`sessionStorage`; keep upstream secrets encrypted (`AES-256-GCM`) inside the API session store behind an `HttpOnly`, `SameSite=Lax` cookie (`dainas_sid`).
3. Native desktop (M04) and mobile (M05) clients must use OS Credential Manager / Secret Service / Keystore / Keychain.
4. Logout revokes both the 6DAiNAS session and the upstream Nextcloud App Password (`DELETE /ocs/v2.php/core/apppassword`) where applicable.
