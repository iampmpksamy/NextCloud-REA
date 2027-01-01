#!/bin/sh
# Runs inside the image of infrastructure/linux/Dockerfile. /src is the repository, /out gets the packages.
#   VERSION   as 0.4.0-dev. Without it: that of the program
#   BINARIES  a folder with programs that are built already
set -eu
cd /src
here=infrastructure/linux
own=$(sed -n 's/^version = "\(.*\)"/\1/p' apps/desktop/shell/Cargo.toml | head -1)
version=${VERSION:-$own}
case $version in *[!0-9A-Za-z.-]* | *-*-* | '') echo "This is no version: $version" >&2; exit 1 ;; esac
# "0.4.0-dev" comes before "0.4.0". For packages that is written with a ~
package=$(printf %s "$version" | tr - '~')
export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:?}" CARGO_TARGET_DIR=/build/target
day=$(date -u -d "@$SOURCE_DATE_EPOCH" +%Y-%m-%d)
[ -f apps/desktop/dist/browser/index.html ] || { echo "First: npm run build:desktop" >&2; exit 1; }

if [ -z "${BINARIES:-}" ]; then
  # Paths of this machine do not belong into the programs
  export RUSTFLAGS="--remap-path-prefix=/src=/6dainas --remap-path-prefix=$CARGO_HOME=/cargo"
  cargo build --release --locked --manifest-path crates/Cargo.toml -p dainas-sync-engine --bin dainas-sync
  strip "$CARGO_TARGET_DIR/release/dainas-sync"
  cargo build --release --locked --manifest-path apps/desktop/shell/Cargo.toml --features tauri/custom-protocol
  BINARIES=$CARGO_TARGET_DIR/release
fi

put() { install -D -m "$1" "$2" "$3"; }
notices() { python3 -I $here/notices.py "$1" "$2"; }
common() { # name, manifest, crate
  doc=$root/usr/share/doc/$1
  put 644 LICENSE "$doc/LICENSE"
  notices "$2" "$3" > /build/notices
  put 644 /build/notices "$doc/LIBRARIES.txt"
  # The standard library of Rust is in every program, but in no list of cargo
  put 644 "$(rustc --print sysroot)/share/doc/rust/COPYRIGHT-library.html" "$doc/RUST.html"
}

# ── What lies where, the same in every kind of package ──
root=/build/window; rm -rf "$root"
put 755 "$BINARIES/6dainas-cloud" "$root/usr/bin/6dainas-cloud"
put 644 $here/com.sixdainas.cloud.desktop "$root/usr/share/applications/com.sixdainas.cloud.desktop"
put 644 apps/desktop/shell/icons/icon.png "$root/usr/share/icons/hicolor/512x512/apps/com.sixdainas.cloud.png"
put 644 apps/web/public/icons/dainas-icon.svg "$root/usr/share/icons/hicolor/scalable/apps/com.sixdainas.cloud.svg"
kind=stable; case $version in *-*) kind=development ;; esac
sed "s/@VERSION@/$package/; s/@DATE@/$day/; s/@KIND@/$kind/" $here/com.sixdainas.cloud.metainfo.xml > /build/metainfo
put 644 /build/metainfo "$root/usr/share/metainfo/com.sixdainas.cloud.metainfo.xml"
common 6dainas-cloud apps/desktop/shell/Cargo.toml dainas-desktop
put 644 apps/desktop/dist/3rdpartylicenses.txt "$root/usr/share/doc/6dainas-cloud/PAGES.txt"
put 644 licenses/LUCIDE.txt "$root/usr/share/doc/6dainas-cloud/LUCIDE.txt"
desktop-file-validate "$root/usr/share/applications/com.sixdainas.cloud.desktop"
appstreamcli validate --no-net "$root/usr/share/metainfo/com.sixdainas.cloud.metainfo.xml"

root=/build/terminal; rm -rf "$root"
put 755 "$BINARIES/dainas-sync" "$root/usr/bin/dainas-sync"
common dainas-sync crates/Cargo.toml dainas-sync-engine

# For the file managers. It is one package for all of them: what belongs to another one than yours does nothing
cmake -S apps/desktop/file-managers/dolphin -B /build/dolphin5 -DKF=5 -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_FLAGS=-ffile-prefix-map=/src=/6dainas
cmake --build /build/dolphin5
beside() { # folder, folder for libraries
  root=/build/$1; rm -rf "$root"
  put 644 apps/desktop/file-managers/nautilus/6dainas-cloud.py "$root/usr/share/nautilus-python/extensions/6dainas-cloud.py"
  for sign in apps/desktop/file-managers/emblems/*.svg; do put 644 "$sign" "$root/usr/share/icons/hicolor/scalable/emblems/$(basename "$sign")"; done
  for kde in 5 6; do
    plugins=$root/usr/$2/qt$kde/plugins/kf$kde
    put 644 /build/dolphin$kde/dainas-overlay.so "$plugins/overlayicon/dainas-overlay.so"
    put 644 /build/dolphin$kde/dainas-actions.so "$plugins/kfileitemaction/dainas-actions.so"
  done
  find "$root" -name '*.so' -exec strip --strip-unneeded {} +
  put 644 LICENSE "$root/usr/share/doc/6dainas-cloud-file-managers/LICENSE"
}

# ── Debian and Ubuntu ──
deb() { # folder, name, needs, recommends, short, long
  mkdir -p "/build/shlibs/debian"; printf 'Source: x\n\nPackage: x\nArchitecture: amd64\n' > /build/shlibs/debian/control
  (cd /build/shlibs && dpkg-shlibdeps -O "/build/$1/usr/bin/$2") > /build/needed
  libraries=$(sed -n 's/^shlibs:Depends=//p' /build/needed)
  [ -n "$libraries" ] || { echo "It is not known what $2 needs" >&2; exit 1; }
  copy=/build/deb-$1; rm -rf "$copy"; cp -a "/build/$1" "$copy"
  gzip -9n "$copy/usr/share/doc/$2/LIBRARIES.txt"
  [ "$1" != window ] || { mkdir -p "$copy/usr/share/6dainas-cloud"; echo 'Debian package' > "$copy/usr/share/6dainas-cloud/package"; }
  pack "$2" "$libraries$3" "$4" "$5" "$6"
}
pack() { # name, needs, recommends, short, long. The files are in $copy
  printf 'Files: *\nCopyright: 2026 6DAiNAS\nLicense: AGPL-3.0-only\n The text is in the file LICENSE beside this one.\n' > "$copy/usr/share/doc/$1/copyright"
  mkdir "$copy/DEBIAN"
  (cd "$copy" && find usr -type f -print0 | sort -z | xargs -0 md5sum) > "$copy/DEBIAN/md5sums"
  {
    printf 'Package: %s\nVersion: %s\nArchitecture: %s\nMaintainer: 6DAiNAS <iampmpksamy@users.noreply.github.com>\n' "$1" "$package" amd64
    printf 'Installed-Size: %s\n' "$(du -sk "$copy/usr" | cut -f1)"
    [ -z "$2" ] || printf 'Depends: %s\n' "$2"
    [ -z "$3" ] || printf 'Recommends: %s\n' "$3"
    printf 'Section: net\nPriority: optional\nHomepage: https://github.com/iampmpksamy/NextCloud-REA\nDescription: %s\n %s\n' "$4" "$5"
  } > "$copy/DEBIAN/control"
  dpkg-deb --root-owner-group -Zxz -b "$copy" "/out/$1_${package}_amd64.deb"
}
short='6DAiNAS Cloud: keeps your folders in step with your own server'
deb window 6dainas-cloud ', xdg-utils' 'libsecret-tools, gnome-keyring | kwalletmanager' "$short" 'The app with a window and an icon in the bar. A test version.'
deb terminal dainas-sync '' 'libsecret-tools, ca-certificates' "$short, in the terminal" 'The same without a window, also for servers. A test version.'
beside beside-deb lib/x86_64-linux-gnu; copy=$root
signs='Signs and a menu in Nautilus and Dolphin. Needs the app itself. A test version.'
# A plugin is only opened by the program it is for, which brings its libraries. So nobody has to install KDE
pack 6dainas-cloud-file-managers '' 'python3-nautilus | dolphin, gir1.2-gtk-4.0' '6DAiNAS Cloud in your file manager' "$signs"

# ── Fedora and openSUSE ──
rpm_() { # folder, name, needs, short, long
  copy=/build/rpm-$1; rm -rf "$copy"; cp -a "/build/$1" "$copy"
  own=''; [ "$1" != beside-rpm ] || own=1
  [ "$1" != window ] || { mkdir -p "$copy/usr/share/6dainas-cloud"; echo 'RPM package' > "$copy/usr/share/6dainas-cloud/package"; }
  {
    printf 'Name: %s\nVersion: %s\nRelease: 1\nSummary: %s\nLicense: AGPL-3.0-only\nURL: https://github.com/iampmpksamy/NextCloud-REA\n' "$2" "$package" "$4"
    for need in $3; do echo "Requires: $need"; done
    if [ -n "$own" ]; then printf 'AutoReqProv: no\nRecommends: (nautilus-python if nautilus)\n'; else echo 'Recommends: /usr/bin/secret-tool'; fi
    printf '%%description\n%s\n%%install\ncp -a %s/. %%{buildroot}/\n%%files\n' "$5" "$copy"
    (cd "$copy" && find usr -type f ! -path 'usr/share/doc/*' | sort | sed 's|^|/|')
    [ "$1" != window ] || echo '%dir /usr/share/6dainas-cloud'
    echo "%dir /usr/share/doc/$2"
    (cd "$copy" && find usr/share/doc -type f | sort | sed 's|^|%doc /|')
  } > "/build/$2.spec"
  rpmbuild -bb --quiet --target x86_64 \
    -D "_rpmdir /build/rpms" -D "_topdir /build/rpmtop" -D '_build_id_links none' -D 'debug_package %{nil}' -D '__os_install_post %{nil}' \
    -D '_binary_payload w19.zstdio' -D 'use_source_date_epoch_as_buildtime 1' -D 'clamp_mtime_to_source_date_epoch 1' -D '_buildhost 6dainas' "/build/$2.spec"
  cp "/build/rpms/x86_64/$2-$package-1.x86_64.rpm" /out/
}
rpm_ window 6dainas-cloud 'xdg-utils' "$short" 'The app with a window and an icon in the bar. A test version.'
rpm_ terminal dainas-sync ca-certificates "$short, in the terminal" 'The same without a window, also for servers. A test version.'
beside beside-rpm lib64
rpm_ beside-rpm 6dainas-cloud-file-managers '' '6DAiNAS Cloud in your file manager' "$signs"

# ── Flatpak: GTK and WebKit come from the runtime of GNOME that is named in the file ──
copy=/build/flatpak; rm -rf "$copy" /build/flatpak-repo; mkdir -p "$copy/export/share"
cp -a /build/window/usr "$copy/files"
cp -a "$copy/files/share/applications" "$copy/files/share/icons" "$copy/files/share/metainfo" "$copy/export/share/"
cp $here/flatpak.metadata "$copy/metadata"
id=com.sixdainas.cloud
flatpak build-export --disable-sandbox --timestamp="$(date -u -d "@$SOURCE_DATE_EPOCH" +%FT%TZ)" --subject="6DAiNAS Cloud $version" /build/flatpak-repo "$copy" stable
flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo /build/flatpak-repo "/out/6dainas-cloud_${package}_x86_64.flatpak" $id stable

# ── AppImage ──
sh $here/appimage.sh /build/window "/out/6dainas-cloud_${package}_x86_64.AppImage"
ls -l /out
