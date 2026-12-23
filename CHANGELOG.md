# Changelog

## [Unreleased] - Milestone 02, part 1
### Security
- The session token is no longer returned to scripts and is stored only as a hash.
- Stored app passwords are erased at sign-out. If the server is unreachable, revocation is retried; expired sessions are revoked too.
- Ordinary account passwords are refused; use browser sign-in or an app password.
- CSRF protection, security headers, Content Security Policy, rate limits, encrypted Login Flow poll tokens.
- Unexpected errors no longer show internal text to the client.
### Changed
- Numbered database migrations replace `init.sql`. A v0.1.0 database is upgraded at start, and people stay signed in, except sessions opened with an account password.
- Docker Compose no longer allows private addresses or plain HTTP by default, and marks the session cookie Secure. **The bundled staging Nextcloud now needs `ALLOW_PRIVATE_LAN_SERVERS=true` and `ALLOW_INSECURE_HTTP_LAN=true` in `.env`.**
- No server address is suggested unless `SUGGESTED_REFERENCE_SERVER_URL` is set.
- Light theme colours and control borders meet WCAG AA. A warning appears on unencrypted connections.
### Fixed
- The product name was clipped at 390 px after sign-in.
- The end-to-end tests run on Linux.

## [0.1.0] - Milestone 01 (Unpublished Development Candidate)
### Added
- Reference engineering inventory, evidence matrix, environment audit, and license audit (`docs/`).
- Master roadmap (M01–M12), system/backend/security/sync/AI/platform architecture specs, and 10 ADRs.
- Monorepo setup (`apps/web`, `apps/api`, `packages/ui`, `packages/design-tokens`, `packages/shared-types`, `packages/cloud-sdk`, `packages/nextcloud-provider`, `crates/sync-contracts`).
- Angular 22 PWA workspace with 10 functional Milestone 01 screens, Light/Dark/System themes, and responsive Desktop/Tablet/Mobile layout.
- NestJS 12 API gateway with SSRF-hardened Nextcloud discovery, Login Flow v2 & credentials auth, encrypted HTTP-only cookie sessions, and read-only WebDAV directory & metadata listing.
- Docker Compose configuration, GitHub Actions CI, issue/PR templates, GitHub setup automation scripts, and automated unit/security/integration/E2E tests.
