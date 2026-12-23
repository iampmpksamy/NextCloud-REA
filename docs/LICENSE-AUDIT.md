# License & Attribution Audit — 6DAiNAS Cloud

**Milestone:** M01 (`v0.1.0`)
**Purpose:** Document open-source licenses of all inspected reference projects and direct workspace dependencies, and define clean-room boundaries so 6DAiNAS Cloud retains independent licensing options.

## 1. Upstream Reference Licenses (Directly Observed)

| Upstream Project / Artifact | Observed License | Provenance Checked | Copyleft / Commercial Implication |
|---|---|---|---|
| `nextcloud/server` (`latest.zip` `35.0.3`) | `AGPL-3.0` (`COPYING`, `AUTHORS`) | Local `latest.zip` + GitHub API | Network copyleft. **We do NOT copy or port Nextcloud PHP/JS code.** Communication occurs solely over public HTTP/WebDAV/OCS APIs. |
| `nextcloud/all-in-one` | `AGPL-3.0` | GitHub API | Reference deployment architecture only; Docker staging uses official upstream images cleanly separated from 6DAiNAS source code. |
| `nextcloud/desktop` (`35.0.3`) | `GPL-2.0-or-later` | GitHub API + README | Strong copyleft. **We do NOT copy C++/Qt client code.** M04 sync client will be written from scratch in Rust + Tauri 2. |
| `nextcloud/talk-desktop` | `AGPL-3.0` | GitHub API | Reference only; M07 will use clean-room API integration. |
| `nextcloud/android` | `GPL-2.0` (`AGPL-3.0-or-later OR GPL-2.0-only`) | GitHub API + README | Reference only. |
| `nextcloud/ios` | `GPL-3.0` + Apple App Store exception | GitHub API + README | Reference only. |
| Nextcloud Office Desktop Editors (`9.3.8.0`) | `AGPL-3.0` (`© Ascensio System SIA, Euro-Office contributors, Nextcloud GmbH`) | Windows PE VersionInfo + `.deb` | Reference only. |
| `storytold/craft-anything` | `Apache-2.0` | GitHub API | Build/analysis tool; not linked into 6DAiNAS runtime. |

## 2. 6DAiNAS Cloud Runtime Dependency Licenses (Permissive Core)

All core runtime dependencies chosen for Milestone 01 use permissive licenses compatible with commercial or open-core distribution (MIT / Apache-2.0 / ISC / BSD / PostgreSQL):
- **Angular (`@angular/*` `22.3.0`)**: MIT
- **NestJS (`@nestjs/*` `12.6.3`)**: MIT
- **TypeScript (`6.0.3`), RxJS (`7.8.2`), Zod (`4.6.7`), `fast-xml-parser` (`5.12.1`)**: MIT / Apache-2.0 (tslib: 0BSD)
- **PostgreSQL (`pg` `8.23.1`)**: MIT (driver) / PostgreSQL License (server)
- **Icons in `packages/ui/src/icon.component.ts`**: Lucide, ISC, © Lucide Contributors and, for parts from Feather, MIT © Cole Bemis. Full text in `design/10-generation-scripts/LUCIDE-LICENSE.txt`
- **Express / `cookie-parser` / `swagger-ui-express`**: MIT / Apache-2.0
- **Account protection and mail:** `@simplewebauthn/server` `14.2.1`, `@simplewebauthn/browser` `14.2.0`, `qrcode-generator` `2.0.4`: MIT; `nodemailer` `11.1.0`: MIT-0
- **Dev & QA Tooling (`vitest`, `eslint`, `playwright`, `supertest`)**: MIT / Apache-2.0 (dev-only)

## 3. Clean-Room & Brand Isolation Rules

1. **Zero Copied Assets or Proprietary Branding:** No Nextcloud logos, icons, illustrations, CSS files, or bundled PHP/JS source code are copied into `apps/` or `packages/`.
2. **Original 6DAiNAS Identity:** Original SVG geometric mark, original color system (Neon-Blue + neutral light/dark surfaces), and original TypeScript/Rust implementations.
3. **Nextcloud Compatibility as Protocol Consumer:** Calling documented HTTP endpoints (`status.php`, `/login/v2`, `/ocs/v2.php/*`, `/remote.php/dav/*`) from an independent client does not embed AGPL/GPL source code into 6DAiNAS Cloud.
4. **Provisional Repository License:** `UNLICENSED` / Proprietary evaluation notice (`All rights reserved — 6DAiNAS Cloud` placeholder until PMPKSAMY finalizes commercial vs open-source license selection in ADR-009).
