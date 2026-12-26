# Licences

6DAiNAS Cloud contains no AGPL or GPL source code. Everything it is delivered with has a permissive licence, except the library behind `sharp`, see below. The licence of 6DAiNAS Cloud itself is still open, see [ADR-009](adr/ADR-009-license-strategy.md).

## Delivered with the server

| Licence | Packages |
|---|---:|
| MIT | 139 |
| ISC | 8 |
| Apache-2.0 | 5 |
| BSD-3-Clause | 3 |
| 0BSD | 2 |
| PSF-2.0, `argparse` | 1 |
| MIT-0 | 1 |

Counted from `package-lock.json` for all packages that are not only needed for development, dependencies of dependencies included. `busboy` and `streamsearch` name no licence there; their LICENSE files are MIT. `@hyzyla/pdfium` (MIT) contains PDFium and the libraries inside it, all with permissive licences; the full texts are in its file `THIRD_PARTY_NOTICES.md`. FreeType is used there under its own licence, not under the GPL.

### The library for small pictures

`sharp` (Apache-2.0) makes the small preview pictures. It brings one ready-made file for each kind of machine, `@img/sharp-libvips-…`, with libvips and others under the **LGPL-3.0 or later**. The owner agreed to it on 26 December 2026. These packages are not counted above.

- It stays a file of its own in `node_modules`, unchanged, and is loaded when needed. Everybody can replace it, and nothing in our code forbids that. Our own code does not fall under the LGPL because of it.
- Its list of parts, versions and licences is in the package (`README.md`, `versions.json`). The sources are at https://github.com/lovell/sharp-libvips.
- **To do before a release:** the packages only link to the licence texts. Whoever gives the server to others has to add the texts of the LGPL and GPL version 3, a note that the library is used, and the place of the sources.

This is our reading and no legal advice.

| Part | Licence |
|---|---|
| Icons in `packages/ui/src/icon.component.ts` | Lucide, ISC, © Lucide Contributors; parts from Feather, MIT © Cole Bemis. Full text in `design/10-generation-scripts/LUCIDE-LICENSE.txt` |
| PostgreSQL, separate container | PostgreSQL License |
| nginx, separate container | BSD-2-Clause |
| Node.js, in the API container | MIT |

`crates/sync-contracts` has no dependencies that are delivered yet.

`axe-core` (MPL-2.0) checks the pages in the tests. It is used unchanged and is not delivered.

## Rules

1. No source code, icons, styles or branding of Nextcloud or other AGPL and GPL projects. They were read as references for the design; the list and the reasoning are in `design/00-discovery`.
2. Talking to other programs through open standards (WebDAV, CalDAV, SMTP) does not take over their licence.
3. A new library needs a permissive licence and an entry in the changelog. Anything else, such as LGPL, only if the owner agrees.
