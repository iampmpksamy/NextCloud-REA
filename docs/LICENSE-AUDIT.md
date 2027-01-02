# Licences

6DAiNAS Cloud contains no AGPL or GPL source code. Everything it is delivered with has a permissive licence, except the library behind `sharp`, see below. 6DAiNAS Cloud itself is under the AGPL-3.0, see [ADR-025](adr/ADR-025-agpl.md). The Apache-2.0, MIT, BSD, ISC and PSF licences of its libraries fit that, and so does the LGPL-3.0.

## Delivered with the server

| Licence | Packages |
|---|---:|
| MIT | 140 |
| ISC | 9 |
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
- `cairo` inside it is under the MPL 1.1.
- The packages only link to the licence texts. Since 0.3.0 the folder [`licenses`](../licenses/README.md) holds the texts of LGPL 3, GPL 3 and MPL 1.1, a note that the library is used, and the place of the sources. It is in both images.
- Since the first release the notices of the smaller parts inside that file are in [`licenses/image-library`](../licenses/image-library), taken on 27 December 2026 from their sources at the versions in `versions.json`. Of the five small MIT packages without a licence file of their own, four have the text in their README, which is in the image; that of `qrcode-generator` is in `licenses`.
- Not listed one by one: the Rust libraries inside librsvg. No lawyer has looked at any of this.

This is our reading and no legal advice.

| Part | Licence |
|---|---|
| Icons in `packages/ui/src/icon.component.ts` | Lucide, ISC, © Lucide Contributors; parts from Feather, MIT © Cole Bemis. Full text in `licenses/LUCIDE.txt` |
| Libraries in the web app | Their texts are in `3rdpartylicenses.txt` in the image of the web server |
| PostgreSQL, separate container | PostgreSQL License |
| nginx, separate container | BSD-2-Clause |
| Node.js, in the API container | MIT |
| Collabora Online Development Edition, separate container, only if the administrator turns it on | MPL-2.0, with LibreOffice and other parts under licences of their own. Used unchanged and not delivered by us: Docker fetches it from Collabora. The owner agreed to it on 2 January 2027 with [ADR-028](adr/ADR-028-documents-in-an-office-server-beside-ours.md) |
| coturn, separate container, only if the administrator turns it on | BSD-3-Clause. Used unchanged and not delivered by us: Docker fetches it |

The sync program (`crates`, milestone 04, not delivered yet) uses SQLite (public domain, through `rusqlite`, MIT), `ureq`, `rustls`, `serde`, `sha2`, `rustix` and what these need. All of them are under MIT, Apache-2.0, ISC, BSD, Zlib, Unlicense, CC0 or Unicode-3.0, or offer one of these; the list of certificate authorities in `webpki-roots` is under CDLA-Permissive-2.0. Checked on 27 December 2026 with `cargo metadata`. Each package brings the texts of the libraries in it (`LIBRARIES.txt`, made by `infrastructure/linux/notices.py`).

The part of the server in Rust (`crates/server`, milestone 06, not delivered yet) uses `axum`, `tokio`, `tokio-postgres`, `rustls` with `ring`, `reqwest`, `async-imap`, `lettre`, `mail-parser`, `mail-builder`, `ammonia` and what these need, 247 Rust packages. Checked on 2 January 2027, with what Talk added (`tokio-tungstenite` and `tungstenite` for WebSocket and smaller ones, all MIT or Apache-2.0), with `cargo metadata` for Linux. All offer one of the permissive licences above, except two that `ammonia` brings along: **`cssparser` and `dtoa-short` are under the MPL-2.0**, used unchanged. The owner agreed on 2 January 2027 to deliver them, unchanged. The image `services` has the texts in `LIBRARIES.txt`.

The desktop app (`apps/desktop/shell`, milestone 04, not delivered yet) adds Tauri 2, `ksni` for the icon in the bar (Unlicense) and what they need, 376 Rust packages together with the above. Checked on 31 December 2026 with `cargo metadata` for Linux. All but five offer one of the permissive licences above. `cssparser`, `cssparser-macros`, `dtoa-short`, `selectors` and `option-ext` are under the **MPL-2.0**: used unchanged, their files stay under it, and it fits the AGPL-3.0. GTK 3 and WebKitGTK come from the system of the person, and for the Flatpak from the runtime of GNOME. They are under the LGPL or, in parts, permissive licences; they are not in our program. The owner agreed on 2 January 2027 to deliver them, unchanged, in all packages for Linux and in the one for Windows.

On Linux the app also loads `libdbus` of the system, through the crate `dbus` (MIT or Apache-2.0). It is under the AFL-2.1 or the GPL-2.0 or later; we rely on the GPL, which fits the AGPL-3.0. It is a file of its own: part of the system, and in the AppImage a copy from Ubuntu, with its text and its sources like the others there.

Three Rust packages have no text of their licence in them: `alloc-stdlib`, `dlopen2` and `dlopen2_derive`. Theirs are in `infrastructure/linux/licences`, with the place where they were found, and get into `LIBRARIES.txt`. Still without one, on Windows only: `webview2-com`, `webview2-com-macros` and `webview2-com-sys` (MIT). `LIBRARIES.txt` names them, their licence and their address.

The **AppImage** contains GTK, WebKitGTK and what they need, about 75 packages of Ubuntu 22.04, most of them under the **LGPL**. The owner agreed to that on 31 December 2026. They stay files of their own, changed only in the paths where they look for each other, and anybody can replace them. Their licence texts and the list with versions are inside, and `scripts/get-appimage-sources.mjs` fetches the sources that have to lie beside it. Its first part is the runtime of the AppImage project (MIT, with `libfuse` under the LGPL-2.1).

The package **for file managers** contains only our own code. Nautilus, `nautilus-python`, Dolphin, Qt and the KDE Frameworks (GPL-2.0 or later, GPL-3.0 or later, and LGPL) are on the computer of the person and load it; the AGPL-3.0 may be combined with them.

For Windows, `windows-sys` 0.61 (MIT or Apache-2.0) takes the place of `rustix`, and `tauri-winrt-notification` 0.7 (MIT or Apache-2.0) shows messages. The app also asks the `windows` crate 0.61 (MIT or Apache-2.0), which that one brings along, what the line costs. The app for Windows has 282 Rust packages, checked on 31 December 2026 with `cargo metadata`; the five under the MPL-2.0 are the same as for Linux. The loader of WebView2 (Microsoft, BSD-3-Clause, `licenses/WEBVIEW2.txt`) and the runtime of C (Microsoft, may be passed on inside programs) are part of the program. WebView2 itself belongs to Windows and is not delivered. The installer is made with NSIS and packs with zlib (both zlib licence), not with the LZMA of NSIS, which is under the CPL-1.0 with an exception.

`axe-core` (MPL-2.0) checks the pages in the tests. It is used unchanged and is not delivered. Until 0.3.0 was prepared, the image of the server contained all development tools by mistake. Looking into the finished image showed it; now they are removed while it is built.

## Rules

1. No source code, icons, styles or branding of Nextcloud or other AGPL and GPL projects. They were read as references for the design; the list and the reasoning are in `design/00-discovery`.
2. Talking to other programs through open standards (WebDAV, CalDAV, SMTP) does not take over their licence.
3. A new library needs a permissive licence and an entry in the changelog. The owner has agreed to the MPL-2.0 for `cssparser`, `cssparser-macros`, `dtoa-short`, `selectors` and `option-ext`, unchanged, and for no other. Anything else, such as LGPL, only if the owner agrees.
