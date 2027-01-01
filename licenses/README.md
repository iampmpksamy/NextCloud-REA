# Licences of what 6DAiNAS Cloud contains

This folder is in the images of the server (`/app/licenses`) and of the web server (`/usr/share/licenses/6dainas`). The image of the part in Rust has a file of its own, see below. 6DAiNAS Cloud itself is under the GNU Affero General Public License, version 3 only: the file `LICENSE` beside this folder. Its source: https://github.com/iampmpksamy/NextCloud-REA

## The library for small pictures

**This product uses libvips and other libraries under the GNU Lesser General Public License, version 3 or later.** They come unchanged with `sharp`, as ready-made files in `node_modules/@img/sharp-libvips-…` and `node_modules/@img/sharp-wasm32`.

- Under the LGPL: libvips, fribidi, glib, libexif, libheif, librsvg, pango, proxy-libintl. Texts: [LGPL-3.0.txt](LGPL-3.0.txt) and [GPL-3.0.txt](GPL-3.0.txt), which belongs to it.
- Under the Mozilla Public License 1.1: cairo. Text: [MPL-1.1.txt](MPL-1.1.txt).
- All other parts have permissive licences. Their notices are in the folder [image-library](image-library), as they were in the source of the versions that are used. The full list is in the `README.md` of each package, the exact versions are in `versions.json`.
- This software is based in part on the work of the Independent JPEG Group. Portions of this software are copyright © The FreeType Project (https://www.freetype.org). All rights reserved.
- librsvg is written in Rust and contains many small libraries under MIT, Apache-2.0 and similar licences. They are named in the file `Cargo.lock` of its source.
- **Sources** and the way to build them: https://github.com/lovell/sharp-libvips, at the version of the package.
- **You may replace these files** with your own version, and take our program apart to find errors that come from it. Nothing in 6DAiNAS Cloud forbids or prevents that.

## Everything else

- Libraries of the server: almost every package in `node_modules` brings its own licence file, the others name their licence in `package.json`. The libraries inside `@hyzyla/pdfium` are listed in its `THIRD_PARTY_NOTICES.md`.
- Libraries of the web app: `3rdpartylicenses.txt`, only in the image of the web server, written while it is built.
- Libraries of the part in Rust: `LIBRARIES.txt` and `RUST.html` in `/usr/share/licenses/6dainas` of the image `services`, written while it is built.
- Codes for authenticator apps: `qrcode-generator`, [QRCODE-GENERATOR.txt](QRCODE-GENERATOR.txt).
- Icons: Lucide, [LUCIDE.txt](LUCIDE.txt).
- Only in the app for Windows: the loader of WebView2 from Microsoft, [WEBVIEW2.txt](WEBVIEW2.txt).

## The systems in the images

The images are built on `node:22-bookworm-slim` (Debian 12), `debian:bookworm-slim` and `nginx:1.27-alpine`, unchanged. They contain programs under the GPL and other licences. In the Debian images their notices are in `/usr/share/doc/*/copyright`; the sources are at https://snapshot.debian.org. For the Alpine image `apk info --license` names the licences; the sources are at https://gitlab.alpinelinux.org/alpine/aports and https://distfiles.alpinelinux.org. PostgreSQL is not part of our images: Docker fetches it from its own makers.
