# Milestone 01.1 Security Audit — 6DAiNAS Cloud

**Audit Scope:** SSRF & DNS protections, HTTP redirect safety, TLS enforcement, session encryption at rest, PostgreSQL fail-closed guarantees, credential redaction, two-user isolation, secret-key validation, and container network/volume isolation.

## 1. Security Controls Verified (`tests/security/security-controls.test.ts` 8/8 + `tests/live/live-staging.test.ts` 5/5)

| Control | Implementation | Verification Evidence |
|---|---|---|
| SSRF & special IP filtering | `packages/nextcloud-provider/src/ssrf-guard.ts` | Blocks `169.254.0.0/16`, `100.64.0.0/10`, `192.0.2.0/24`, `198.18.0.0/15`, `::ffff:0:a.b.c.d`, `fe80::/10`, `64:ff9b::/96`, `2002::/16`, `file://`, metadata hosts |
| DNS rebinding guard | Custom `lookup` inside `safe-http.ts` | Validates all resolved A/AAAA records immediately prior to socket connect against active policy (`ALLOW_PRIVATE_LAN_SERVERS`) |
| Redirect protection | `safeHttpRequest` hop loop (`maxRedirects=3`) | Blocks HTTPS->HTTP downgrade (`403`), cross-origin authenticated `Authorization`/`Cookie` forwarding (`REDIRECT_BLOCKED`), and SSRF redirect destinations |
| Strict TLS verification | `rejectUnauthorized: true`, SNI `servername` for hostnames | Untrusted self-signed TLS cert rejected fail-closed (`TLS_VERIFICATION_FAILED` `502`) |
| Deadline & size caps | Overall request timer + streaming byte counter | Slow trickle timeout enforces `504 TIMEOUT`; oversized upstream bodies aborted (`502 RESPONSE_TOO_LARGE`) |
| AES-256-GCM session vault | `apps/api/src/common/crypto.util.ts` | Live PostgreSQL query confirmed `cloud_sessions.encrypted_secret` stores ciphertext (`<iv>:<tag>:<ciphertext>`) without plaintext credentials |
| Upstream App Password revocation | `DELETE /ocs/v2.php/core/apppassword` | Verified directly against live `nextcloud:30.0-apache`: revoked token returns `401 Unauthorized` |
| Fail-closed PostgreSQL | `MetadataStoreService` + `SystemController.health` | Invalid credentials (`password authentication failed`) and stopped Postgres container return `503 DATABASE_UNAVAILABLE` (zero fallback to memory) |
| Staging/prod secret enforcement | `runtime-config.ts` | Rejects missing/short keys and `.env.example` placeholder in `staging` and `production` modes |
| Credential redaction | `RedactingLogger` + `StructuredExceptionFilter` | Masks basic auth headers, userinfo URLs, app passwords, and cookies in HTTP errors & diagnostic events |
| Home Lab & prod isolation | `docker-compose.yml` + `dainas-m01-staging` | Bound strictly to loopback `127.0.0.1`, separate bridge network & volumes; zero production `nextcloud-aio` or `globalconnect.6dainas.cloud` contact |
| Clean Git & workspace hygiene | `.gitignore`, `.dockerignore`, `.gitattributes` | Ephemeral `.env` staged only in `/tmp/dainas-m01-staging.env` on Ubuntu host (`app/` has no `.env` tracked) |

## 2. Hardening Deficiencies Remediated in Milestone 01.1
1. **`MetadataStoreService` Pool Crash & Health Caching Defect (`CRITICAL` reliability/fail-closed fix):** Added `pool.on('error', ...)`, connectivity error translation to `503 DATABASE_UNAVAILABLE`, and live `SELECT 1` probing + mutex reconnect in `checkDatabaseHealth()`.
2. **Non-JSON Upstream `SyntaxError` (`MEDIUM` robustness fix):** Added `parseJsonSafe` in `nextcloud-provider.ts` so captive portals/HTML proxy pages return `502 UPSTREAM_ERROR` cleanly instead of `500 INTERNAL_ERROR`.
