# Changelog

## [0.1.0] - Milestone 01 (Unpublished Development Candidate)
### Added
- Reference engineering inventory, evidence matrix, environment audit, and license audit (`docs/`).
- Master roadmap (M01–M12), system/backend/security/sync/AI/platform architecture specs, and 10 ADRs.
- Monorepo setup (`apps/web`, `apps/api`, `packages/ui`, `packages/design-tokens`, `packages/shared-types`, `packages/cloud-sdk`, `packages/nextcloud-provider`, `crates/sync-contracts`).
- Angular 22 PWA workspace with 10 functional Milestone 01 screens, Light/Dark/System themes, and responsive Desktop/Tablet/Mobile layout.
- NestJS 12 API gateway with SSRF-hardened Nextcloud discovery, Login Flow v2 & credentials auth, encrypted HTTP-only cookie sessions, and read-only WebDAV directory & metadata listing.
- Docker Compose configuration, GitHub Actions CI, issue/PR templates, GitHub setup automation scripts, and automated unit/security/integration/E2E tests.
