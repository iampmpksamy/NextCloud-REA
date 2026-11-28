# Security Policy — 6DAiNAS Cloud

## Supported Versions
| Milestone / Version | Supported |
|---|---|
| `v0.1.0` (Milestone 01) | Active development |

## Reporting a Vulnerability
**Do not open a public GitHub issue for security vulnerabilities, credentials, or sensitive server configurations.**
Use GitHub Private Vulnerability Reporting on `pmpksamy/NextCloud-REA` or contact the repository owner privately.

## Security Guarantees in M01
- Server URL input is protected against SSRF (protocol validation, DNS resolution check, private/loopback/metadata IP blocking unless explicit LAN mode, redirect re-validation, bounded timeouts and byte limits).
- TLS verification is never disabled in application code.
- Credentials and tokens are encrypted at rest and redacted from logs and diagnostic responses.
