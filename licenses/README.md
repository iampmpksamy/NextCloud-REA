# Licences of what 6DAiNAS Cloud contains

This folder is in both container images: `/app/licenses` in the server, `/usr/share/licenses/6dainas` in the web server. The licence of 6DAiNAS Cloud itself is not decided yet.

## The library for small pictures

**This product uses libvips and other libraries under the GNU Lesser General Public License, version 3 or later.** They come unchanged with `sharp`, as ready-made files in `node_modules/@img/sharp-libvips-…` and `node_modules/@img/sharp-wasm32`.

- Under the LGPL: libvips, fribidi, glib, libexif, libheif, librsvg, pango, proxy-libintl. Texts: [LGPL-3.0.txt](LGPL-3.0.txt) and [GPL-3.0.txt](GPL-3.0.txt), which belongs to it.
- Under the Mozilla Public License 1.1: cairo. Text: [MPL-1.1.txt](MPL-1.1.txt).
- All other parts have permissive licences. The full list is in the `README.md` of each package, the exact versions are in `versions.json`.
- **Sources** and the way to build them: https://github.com/lovell/sharp-libvips, at the version of the package.
- **You may replace these files** with your own version, and take our program apart to find errors that come from it. Nothing in 6DAiNAS Cloud forbids or prevents that.

## Everything else

- Libraries of the server: almost every package in `node_modules` brings its own licence file, the others name their licence in `package.json`. The libraries inside `@hyzyla/pdfium` are listed in its `THIRD_PARTY_NOTICES.md`.
- Libraries of the web app: `3rdpartylicenses.txt`, only in the image of the web server, written while it is built.
- Icons: Lucide, [LUCIDE.txt](LUCIDE.txt).
