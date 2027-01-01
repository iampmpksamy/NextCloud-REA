// Fetches the sources of the libraries that are in the AppImage. Their licences ask whoever gives it to others to offer these as well.
// Usage: node scripts/get-appimage-sources.mjs <AppImage> <folder with the packages>/sources
//   DOCKER_ARGS: more words for docker
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [image, out] = process.argv.slice(2);
if (!out) throw new Error('Usage: node scripts/get-appimage-sources.mjs <AppImage> <empty folder>');
fs.mkdirSync(out, { recursive: true });
if (fs.readdirSync(out).length) throw new Error('The folder is not empty.');
const more = (process.env.DOCKER_ARGS ?? '').split(' ').filter(Boolean).flatMap((m) => (/^\w+=/.test(m) ? ['-e', m] : [m]));
execFileSync('docker', ['run', '--rm', ...more, '-e', `OWNER=${process.getuid()}:${process.getgid()}`, '-v', `${path.resolve(image)}:/app:ro`, '-v', `${path.resolve(out)}:/out`, 'dainas-linux', 'sh', '-euc', `
  cd /tmp && /app --appimage-extract 'usr/share/doc/6dainas-cloud/BUNDLED.txt' > /dev/null
  sed -n '/^$/,$p' squashfs-root/usr/share/doc/6dainas-cloud/BUNDLED.txt | sed 1d | tr ' ' = > /tmp/sources
  [ "$(wc -l < /tmp/sources)" -gt 40 ]
  sed -n 's/^deb /deb-src /p' /etc/apt/sources.list > /etc/apt/sources.list.d/src.list
  apt-get update -q; cd /out
  apt-get source -q --download-only -o APT::Sandbox::User=root $(cat /tmp/sources)
  while IFS== read -r name version; do ls /out/"$name"_"\${version#*:}".dsc > /dev/null; done < /tmp/sources
  curl -fsSL -o type2-runtime-20251108.tar.gz https://github.com/AppImage/type2-runtime/archive/refs/tags/20251108.tar.gz
  curl -fsSLO https://github.com/libfuse/libfuse/releases/download/fuse-3.15.0/fuse-3.15.0.tar.xz
  curl -fsSL -o squashfuse-0.5.2.tar.gz https://github.com/vasi/squashfuse/archive/0.5.2.tar.gz
  sha256sum < /app > FOR.sha256
  chown -R "$OWNER" /out
`], { stdio: 'inherit' });
