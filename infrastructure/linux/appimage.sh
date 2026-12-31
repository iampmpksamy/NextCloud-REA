#!/bin/sh
# Called by build.sh. One file for any Linux: the app with GTK, WebKit and what these need, out of the packages of Ubuntu.
# $1 the folder with the app as it is installed, $2 the file to make
set -eu
app=/build/appimage; rm -rf "$app"; mkdir -p "$app"
cp -a "$1/usr" "$app/usr"
libs=usr/lib/x86_64-linux-gnu
webkit=$libs/webkit2gtk-4.1; pixbuf=$libs/gdk-pixbuf-2.0/2.10.0; input=$libs/gtk-3.0/3.0.0; gio=$libs/gio/modules
cd "$app"
mkdir -p "$webkit/injected-bundle" "$pixbuf/loaders" "$input/immodules" "$gio" usr/share/glib-2.0/schemas
cp /$webkit/WebKit*Process "$webkit/"
cp /$webkit/injected-bundle/*.so "$webkit/injected-bundle/"
cp /$pixbuf/loaders/libpixbufloader-svg.so "$pixbuf/loaders/"
cp /$input/immodules/im-wayland.so /$input/immodules/im-waylandgtk.so /$input/immodules/im-xim.so "$input/immodules/"
cp /$gio/libdconfsettings.so "$gio/"
cp /usr/share/glib-2.0/schemas/*.xml /usr/share/glib-2.0/schemas/*.override usr/share/glib-2.0/schemas/
glib-compile-schemas usr/share/glib-2.0/schemas

# These have to fit the kernel, the graphics card, the screen or the fonts of the computer, so they come from there.
# The list is taken from that of the AppImage project, without what a small system may not have:
# https://github.com/AppImage/pkg2appimage/blob/master/excludelist
theirs=' ld-linux-x86-64.so.2 libEGL.so.1 libGL.so.1 libGLX.so.0 libGLdispatch.so.0 libICE.so.6 libOpenGL.so.0 libSM.so.6 libX11-xcb.so.1 libX11.so.6 libanl.so.1 libasound.so.2 libc.so.6 libdl.so.2 libdrm.so.2 libexpat.so.1 libfontconfig.so.1 libfreetype.so.6 libfribidi.so.0 libgbm.so.1 libgcc_s.so.1 libglapi.so.0 libharfbuzz.so.0 libm.so.6 libpthread.so.0 libresolv.so.2 librt.so.1 libstdc++.so.6 libutil.so.1 libwayland-client.so.0 libxcb-dri2.so.0 libxcb-dri3.so.0 libxcb.so.1 libz.so.1 '
find usr -type f \( -path '*/bin/*' -o -name '*.so' -o -name 'WebKit*Process' \) -exec ldd {} + | sed -n 's/.* => \(\/[^ ]*\) .*/\1/p' | sort -u > /build/needed
[ "$(wc -l < /build/needed)" -gt 50 ] || { echo "It is not known what the app needs" >&2; exit 1; }
while read -r lib; do
  name=$(basename "$lib")
  case $theirs in *" $name "*) ;; *) cp -L "$lib" "$libs/$name" ;; esac
done < /build/needed

# Everything finds the others by its own place. LD_LIBRARY_PATH would also reach programs that the app opens
find usr -type f \( -path '*/bin/*' -o -name '*.so' -o -name '*.so.[0-9]*' -o -name 'WebKit*Process' \) | while read -r f; do
  chmod u+w "$f"
  patchelf --set-rpath "\$ORIGIN/$(realpath --relative-to="$(dirname "$f")" "$libs")" "$f"
done
# WebKit starts its helpers from a fixed place. "././" is as long as "/usr", and AppRun goes into the folder usr
sed -i "s|/$webkit|././/${webkit#usr/}|g" "$libs/libwebkit2gtk-4.1.so.0"
grep -q "././/${webkit#usr/}" "$libs/libwebkit2gtk-4.1.so.0" || { echo "WebKit does not look for its helpers as expected" >&2; exit 1; }
sed -n "\|/loaders/libpixbufloader-svg|,/^\$/p" /$pixbuf/loaders.cache | sed 's|"/usr/|"|' > "$pixbuf/loaders.cache"
awk '/^"\/usr/ { keep = /im-(wayland|waylandgtk|xim)\.so"/ } keep || /^$/' /$input/immodules.cache | sed 's|"/usr/lib|"lib|' > "$input/immodules.cache"
grep -q '^"lib/' "$pixbuf/loaders.cache" && grep -q '^"lib/' "$input/immodules.cache"

# Who made what is in it, and where the sources are
doc=usr/share/doc/6dainas-cloud
{ cat /build/needed; for f in "$webkit"/WebKit*Process "$webkit/injected-bundle"/*.so "$pixbuf"/loaders/*.so "$input"/immodules/*.so "$gio"/*.so usr/share/glib-2.0/schemas/*.xml usr/share/glib-2.0/schemas/*.override; do echo "/$f"; done; } | while read -r f; do
  name=$(basename "$f")
  [ -n "$(find usr -name "$name" -print -quit)" ] || continue
  dpkg -S "$f" 2> /dev/null || dpkg -S "${f#/usr}" 2> /dev/null || dpkg -S "/usr$f" 2> /dev/null || { echo "Nobody knows where $f comes from" >&2; touch /build/unknown; }
done | sed 's/: .*//' | sort -u > /build/from
[ ! -e /build/unknown ] || { rm /build/unknown; exit 1; }
mkdir -p "$doc/ubuntu"
{
  echo 'This AppImage contains libraries of others, out of these packages of Ubuntu 22.04. Their licences are in the folder'
  echo 'ubuntu beside this file; most are under the LGPL. They are unchanged but for the paths where they look for each other.'
  echo 'You may replace them with versions of your own: take the AppImage apart with --appimage-extract, put them into'
  echo 'usr/lib, and start AppRun. The sources lie beside this AppImage where it is offered, and at'
  echo 'https://launchpad.net/ubuntu/+source/<source>/<version>. The first part of the file, which opens the rest, is the'
  echo 'runtime of the AppImage project, release 20251108. What is in it: RUNTIME.txt beside this file.'
  echo
  xargs dpkg-query -W -f '${source:Package} ${source:Version}\n' < /build/from | sort -u
} > "$doc/BUNDLED.txt"
while read -r p; do cp -L "/usr/share/doc/${p%:*}/copyright" "$doc/ubuntu/${p%:*}.txt"; done < /build/from
cp /src/infrastructure/linux/appimage-runtime.txt "$doc/RUNTIME.txt"
cp -rL /usr/share/common-licenses "$doc/ubuntu/common-licenses" # The files above name these texts

cat > AppRun <<'RUN'
#!/bin/sh
here=$(dirname "$(readlink -f "$0")")
# Taken apart, or started by the AppImage of another program: then these names are not about us
[ "$(readlink -f "${APPDIR:-/}")" = "$here" ] || APPIMAGE=$here/AppRun
APPDIR=$here
export APPIMAGE APPDIR
cd "$here/usr" || exit 1
lib=lib/x86_64-linux-gnu
# The names are in `program` of os/linux.rs as well: programs that the app opens must not get them
export GDK_PIXBUF_MODULE_FILE="$here/usr/$lib/gdk-pixbuf-2.0/2.10.0/loaders.cache" \
  GTK_IM_MODULE_FILE="$here/usr/$lib/gtk-3.0/3.0.0/immodules.cache" \
  GIO_MODULE_DIR="$here/usr/$lib/gio/modules" GSETTINGS_SCHEMA_DIR="$here/usr/share/glib-2.0/schemas"
exec ./bin/6dainas-cloud "$@"
RUN
chmod 755 AppRun
cp usr/share/applications/com.sixdainas.cloud.desktop usr/share/icons/hicolor/512x512/apps/com.sixdainas.cloud.png .
ln -s com.sixdainas.cloud.png .DirIcon
find . -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
(unset SOURCE_DATE_EPOCH; mksquashfs . /build/app.squashfs -root-owned -noappend -no-progress -quiet -comp zstd -mkfs-time "$(stat -c %Y .)" > /dev/null)
cat /opt/appimage-runtime /build/app.squashfs > "$2"
chmod 755 "$2"
