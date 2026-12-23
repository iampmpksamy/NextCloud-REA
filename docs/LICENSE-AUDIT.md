# Licences

6DAiNAS Cloud contains no AGPL or GPL source code. Everything it is delivered with has a permissive licence. The licence of 6DAiNAS Cloud itself is still open, see [ADR-009](adr/ADR-009-license-strategy.md).

## Delivered with the server

| Licence | Packages |
|---|---:|
| MIT | 138 |
| ISC | 7 |
| Apache-2.0 | 4 |
| BSD-3-Clause | 3 |
| 0BSD | 2 |
| PSF-2.0, `argparse` | 1 |
| MIT-0 | 1 |

Counted from `package-lock.json` for all packages that are not only needed for development, dependencies of dependencies included. `busboy` and `streamsearch` name no licence there; their LICENSE files are MIT.

| Part | Licence |
|---|---|
| Icons in `packages/ui/src/icon.component.ts` | Lucide, ISC, © Lucide Contributors; parts from Feather, MIT © Cole Bemis. Full text in `design/10-generation-scripts/LUCIDE-LICENSE.txt` |
| PostgreSQL, separate container | PostgreSQL License |
| nginx, separate container | BSD-2-Clause |
| Node.js, in the API container | MIT |

`crates/sync-contracts` has no dependencies that are delivered yet.

## Rules

1. No source code, icons, styles or branding of Nextcloud or other AGPL and GPL projects. They were read as references for the design; the list and the reasoning are in `design/00-discovery`.
2. Talking to other programs through open standards (WebDAV, CalDAV, SMTP) does not take over their licence.
3. A new library needs a permissive licence and an entry in the changelog.
