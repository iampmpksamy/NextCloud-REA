# Security Policy — 6DAiNAS Cloud

## Supported Versions
| Milestone / Version | Supported |
|---|---|
| `v0.1.0` (Milestone 01) | Active development |

## Reporting a Vulnerability
**Do not open a public GitHub issue for security vulnerabilities, credentials, or sensitive server configurations.**
Use GitHub Private Vulnerability Reporting on `pmpksamy/NextCloud-REA` or contact the repository owner privately.

## Added in M02 (development)
- The session token exists only in the HttpOnly cookie; the database holds its SHA-256 hash.
- Every write needs an own-site origin and, with a session, the `X-CSRF-Token` of that session.
- Sign-in, discovery and writes are rate limited per address, sign-in also per account.
- Ordinary account passwords are refused. Stored secrets are erased when a session ends and the app password is revoked.
- Deployed servers refuse to start without `DATABASE_URL`, and production needs a 32-byte random `SESSION_ENCRYPTION_KEY`.
- Accounts and devices can be listed, switched and revoked only by the browser or account they belong to. A revoked device loses its app password on the server; if the server is unreachable, this is retried.
- An app password that another session still uses is not revoked, because that would end both.
- Known limit: rate limits count in memory, so they reset on restart and assume one API process.

## Security Guarantees in M01
- Server URL input is protected against SSRF (protocol validation, DNS resolution check, private/loopback/metadata IP blocking unless explicit LAN mode, redirect re-validation, bounded timeouts and byte limits).
- TLS verification is never disabled in application code.
- Credentials and tokens are encrypted at rest and redacted from logs and diagnostic responses.
