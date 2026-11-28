# Security Architecture — 6DAiNAS Cloud

**Milestone:** M01 (`v0.1.0`)

## 1. Threat Model & Core Security Controls

| Threat | Control Implemented in M01 | Location |
|---|---|---|
| **Server-Side Request Forgery (SSRF)** via arbitrary user-entered server URL | `SsrfGuardService`: enforces `https:` (or explicit dev/LAN `http:` opt-in via env/flag), strips embedded credentials (`user:pass@host`), resolves DNS (`dns.lookup` all records) before connecting, blocks loopback (`127.0.0.0/8`, `::1`), link-local/cloud metadata (`169.254.0.0/16`, `fe80::/10`), multicast/reserved ranges, and RFC1918 private IPs (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `fc00::/7`) unless `allowPrivateLan` is explicitly enabled and matches configured LAN policy. | `packages/nextcloud-provider/src/ssrf-guard.ts` |
| **SSRF via HTTP Redirects** | All upstream fetches use `redirect: 'manual'`. Up to 3 redirects are inspected and re-validated through `SsrfGuardService` before following; cross-protocol downgrades (`https -> http`) are rejected. | `packages/nextcloud-provider/src/safe-http.ts` |
| **Unbounded Latency / Memory Exhaustion** | AbortController request timeouts (`10_000 ms` default) and strict response byte cap (`5 MiB` for XML/JSON responses). | `packages/nextcloud-provider/src/safe-http.ts` |
| **TLS Downgrade / Invalid Cert Bypass** | Node TLS verification remains strictly enabled (`rejectUnauthorized: true`). Self-signed or broken TLS certificates fail closed with structured `TLS_VERIFICATION_FAILED` errors. | `apps/api` + `packages/nextcloud-provider` |
| **Credential Leakage in Browser Storage** | Upstream Nextcloud App Passwords never leave the NestJS API or appear in `localStorage`, `sessionStorage`, query strings, or frontend JSON responses. Web clients receive only an opaque `HttpOnly`, `SameSite=Lax` cookie (`dainas_sid`). | `apps/api/src/modules/auth/` |
| **Credential Leakage in Logs & Diagnostics** | `redactSensitiveData()` recursively masks `password`, `appPassword`, `secret`, `token`, `authorization`, `cookie`, `set-cookie`, and Basic auth headers in structured logs, error responses, and diagnostic DB events. | `packages/shared-types/src/redaction.ts` |
| **Encrypted Session Credentials at Rest** | Upstream secrets stored in `cloud_sessions` are encrypted using AES-256-GCM with an instance `SESSION_ENCRYPTION_KEY` (never stored in plaintext). | `apps/api/src/modules/auth/crypto.util.ts` |
| **Cross-User Data Isolation** | Every WebDAV request and preference query scopes strictly to `req.session.userId` + `req.session.connectionOrigin`; user A's cookies/session IDs cannot read user B's files, paths, or preferences. | `apps/api/src/modules/files/`, `tests/security/` |
| **Path Traversal in WebDAV Paths** | User-supplied folder paths reject null bytes, normalize segments, reject `..` traversal escapes, and encode each path segment safely under `/remote.php/dav/files/{encodeURIComponent(loginName)}/`. | `packages/nextcloud-provider/src/webdav.ts` |
| **Production Reference Isolation (`globalconnect.6dainas.cloud`)** | Never hardcoded as mandatory default; never targeted by automated CI or destructive tests. Integration tests target isolated local/Docker Nextcloud test fixtures with synthetic users. | `docker-compose.yml`, `tests/integration/` |
