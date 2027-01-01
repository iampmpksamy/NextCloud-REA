// The packages for Linux on real systems in containers: install, update, remove, and refuse what somebody has changed.
// Usage: node tests/stack/linux-packages.mjs <folder with the packages> <folder with the same programs> [jammy | ubuntu | debian | fedora | flatpak | appimage]
// Needs Docker, and the image dainas-linux from scripts/make-linux-packages.mjs. Fedora is asked for its own libraries
// only with FEDORA_MIRRORS=1. BOX_ARGS: more words for docker. BOX_SETUP: a script that is run first in each system.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const [first, binaries] = process.argv.slice(2, 4).map((p) => path.resolve(p));
const system = process.argv[4];
if (!binaries) throw new Error('Usage: node tests/stack/linux-packages.mjs <packages> <programs>');
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-packages-'));
const at = (...p) => path.join(work, ...p);
const say = (text) => console.log(`✓ ${text}`);
const must = (ok, text) => {
  if (!ok) throw new Error(text);
  say(text);
};
const node = (script, args, env = {}) => execFileSync(process.execPath, [path.join(root, 'scripts', script), ...args], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, ...env }, encoding: 'utf8' });
const boxes = [];
/** A machine that stays, so that it can be updated. */
const box = (image, more = []) => {
  const id = execFileSync('docker', ['run', '-d', '--rm', '--network=host', ...(process.env.BOX_ARGS ?? '').split(' ').filter(Boolean), ...more, image, 'sleep', '3600'], { encoding: 'utf8' }).trim();
  boxes.push(id);
  if (process.env.BOX_SETUP) execFileSync('docker', ['exec', id, 'sh', '-euc', process.env.BOX_SETUP]);
  return (script) => {
    const { status, stdout, stderr } = spawnSync('docker', ['exec', id, 'sh', '-euc', script], { encoding: 'utf8', maxBuffer: 64e6 });
    return { ok: status === 0, out: `${stdout}${stderr}` };
  };
};
const good = ({ ok, out }) => {
  if (!ok) throw new Error(out.slice(-3000));
  return out;
};
const makeKey = (name) => {
  execFileSync('docker', ['run', '--rm', '-i', '--network=none', 'dainas-linux', 'sh', '-c',
    'gpg --batch --quiet --passphrase "" --quick-gen-key "Test only" rsa3072 sign never 2>/dev/null && gpg --batch --armor --export-secret-keys'], { stdio: ['ignore', fs.openSync(at(name), 'w', 0o600), 'inherit'] });
};

try {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const address = `http://127.0.0.1:${port}`;
  fs.mkdirSync(at('web'));
  const web = execFileSync('docker', ['run', '-d', '--rm', '--network=host', '-v', `${at('web')}:/web:ro`, 'dainas-linux', 'python3', '-m', 'http.server', '--bind', '127.0.0.1', '-d', '/web', String(port)], { encoding: 'utf8' }).trim();
  boxes.push(web);
  const serve = (folder) => {
    for (const f of fs.readdirSync(at('web'))) fs.rmSync(at('web', f), { recursive: true });
    fs.cpSync(folder, at('web'), { recursive: true });
  };

  makeKey('key');
  makeKey('other');
  node('make-linux-packages.mjs', [at('next'), '9.0.0'], { BINARIES: binaries });
  // The real sources are 400 MB. Without them the folder is refused, and this test only needs the note about them
  const sources = (folder) => {
    if (fs.existsSync(path.join(folder, 'sources'))) return;
    const app = fs.readFileSync(path.join(folder, fs.readdirSync(folder).find((f) => f.endsWith('.AppImage'))));
    fs.mkdirSync(path.join(folder, 'sources'));
    fs.writeFileSync(path.join(folder, 'sources/FOR.sha256'), `${createHash('sha256').update(app).digest('hex')}  -\n`);
  };
  const refused = spawnSync(process.execPath, [path.join(root, 'scripts/make-linux-repo.mjs'), at('next'), at('no-sources'), address, at('key')], { encoding: 'utf8' });
  must(refused.status !== 0 && refused.stderr.includes('sources of what is in'), 'An AppImage without the sources of its libraries is not offered');
  fs.cpSync(first, at('first'), { recursive: true });
  sources(at('first'));
  sources(at('next'));
  node('make-linux-repo.mjs', [at('first'), at('one'), address, at('key')]);
  node('make-linux-repo.mjs', [at('next'), at('two'), address, at('key')]);
  node('make-linux-repo.mjs', [at('next'), at('stranger'), address, at('other')]);
  must(!fs.readdirSync(at('one'), { recursive: true }).some((f) => fs.statSync(at('one', f)).isFile() && fs.readFileSync(at('one', f), 'latin1').includes('PRIVATE KEY')), 'The secret key is in none of the files');
  const changed = (name, folder, file, change, all = false, without = undefined) => {
    fs.cpSync(at(folder), at(name), { recursive: true });
    const files = fs.readdirSync(at(name), { recursive: true });
    for (const f of files.filter((f) => without?.test(f) && fs.statSync(at(name, f)).isFile())) fs.rmSync(at(name, f));
    const found = files.filter((f) => file.test(f));
    for (const f of all ? found : found.slice(0, 1)) fs.writeFileSync(at(name, f), change(fs.readFileSync(at(name, f))));
    return at(name);
  };
  const flip = (data) => {
    const copy = Buffer.from(data);
    copy[Math.floor(copy.length * 0.7)] ^= 1;
    return copy;
  };

  const apt = (image, system) => {
    serve(at('one'));
    const run = box(image);
    good(run(`export DEBIAN_FRONTEND=noninteractive; apt-get update -q; apt-get install -yq --no-install-recommends curl
      rm -f /etc/dpkg/dpkg.cfg.d/* # This image leaves documents out
      curl -fsS ${address}/6dainas.gpg -o /usr/share/keyrings/6dainas.gpg; curl -fsS ${address}/deb/6dainas.sources -o /etc/apt/sources.list.d/6dainas.sources; apt-get update -q`));
    good(run('DEBIAN_FRONTEND=noninteractive apt-get install -yq --no-install-recommends 6dainas-cloud 6dainas-cloud-file-managers dainas-sync'));
    must(!/not found/.test(good(run('ldd /usr/bin/6dainas-cloud /usr/bin/dainas-sync'))), `${system}: installed, with every library that the programs need`);
    good(run('dainas-sync --version'));
    must(good(run('dpkg -V 6dainas-cloud 6dainas-cloud-file-managers dainas-sync; zcat /usr/share/doc/6dainas-cloud/LIBRARIES.txt.gz | head -3')).includes('contains these'), `${system}: nothing differs from the package, and the licences are there`);
    must(good(run('ls /usr/share/nautilus-python/extensions /usr/share/icons/hicolor/scalable/emblems; find /usr/lib/x86_64-linux-gnu/qt5/plugins /usr/lib/x86_64-linux-gnu/qt6/plugins -name "dainas-*.so" | wc -l')).trim().endsWith('\n4'), `${system}: what the file managers need lies where they look`);
    const update = 'apt-get update -q -o APT::Update::Error-Mode=any && DEBIAN_FRONTEND=noninteractive apt-get install -yq --only-upgrade 6dainas-cloud';
    const version = () => good(run("dpkg-query -W -f '${Version}' 6dainas-cloud"));
    const before = version();
    for (const [what, folder] of [
      ['a list signed by somebody else', at('stranger')],
      ['a list that was changed', changed('list', 'two', /InRelease$/, (d) => Buffer.from(d.toString().replace(/(SHA256:\n )([0-9a-f])/, (_, a, c) => a + (c === '0' ? '1' : '0'))))],
      ['a package that was changed', changed('package', 'two', /6dainas-cloud_.*\.deb$/, flip)]
    ]) {
      serve(folder);
      const { ok, out } = run(update);
      must(!ok && version() === before && /signature|signed|Hash Sum|size/i.test(out), `${system} refuses ${what}`);
    }
    serve(at('two'));
    good(run(update));
    must(before !== '9.0.0' && version() === '9.0.0', `${system}: updated from ${before} to 9.0.0`);
    good(run('DEBIAN_FRONTEND=noninteractive apt-get purge -yq 6dainas-cloud 6dainas-cloud-file-managers dainas-sync'));
    must(good(run('find /usr /etc -iname "*6dainas-cloud*" -o -iname "*sixdainas*" -o -name "dainas-*"')).trim() === '', `${system}: nothing is left in /usr and /etc`);
  };

  const fedora = () => {
    serve(at('one'));
    const run = box('fedora:43');
    const only = process.env.FEDORA_MIRRORS ? '' : '--disablerepo=* --enablerepo=6dainas';
    good(run(`curl -fsS ${address}/6dainas.asc -o /etc/pki/rpm-gpg/6dainas.asc; curl -fsS ${address}/rpm/6dainas.repo -o /etc/yum.repos.d/6dainas.repo; dnf install -y ${only} dainas-sync; dainas-sync --version`));
    say('Fedora 43: the program for the terminal is installed');
    if (process.env.FEDORA_MIRRORS) {
      good(run('dnf install -y 6dainas-cloud'));
      must(!/not found/.test(good(run('ldd /usr/bin/6dainas-cloud'))), 'Fedora 43: the app is installed, with every library that it needs');
    } else {
      good(run(`cd /tmp && dnf download ${only} 6dainas-cloud && rpm -K 6dainas-cloud*.rpm && rpm -i --nodeps 6dainas-cloud*.rpm && rpm -V --nodeps 6dainas-cloud && dnf install -y ${only} 6dainas-cloud-file-managers && rpm -V 6dainas-cloud-file-managers && ls /usr/lib64/qt6/plugins/kf6/overlayicon/dainas-overlay.so`));
      console.log('– Fedora 43: the app without the libraries of Fedora, because its servers were not asked');
    }
    const version = () => good(run('rpm -q --qf "%{VERSION}" dainas-sync'));
    const before = version();
    const update = `dnf clean all && dnf upgrade -y ${only} dainas-sync`;
    for (const [what, folder] of [
      ['a list signed by somebody else', at('stranger')],
      ['a list that was changed', changed('rlist', 'two', /repomd\.xml$/, (d) => Buffer.concat([d, Buffer.from('<!-- -->')]))],
      ['a package that was changed', changed('rpackage', 'two', /dainas-sync.*\.rpm$/, flip)]
    ]) {
      serve(folder);
      const { out } = run(update);
      must(version() === before && /signature|checksum|GPG|OpenPGP|digest/i.test(out), `Fedora 43 refuses ${what}`);
    }
    serve(at('two'));
    good(run(update));
    must(before !== '9.0.0' && version() === '9.0.0', `Fedora 43: updated from ${before} to 9.0.0`);
    good(run('dnf remove -y dainas-sync 6dainas-cloud-file-managers && rpm -e --nodeps 6dainas-cloud'));
    must(good(run('find /usr /etc -iname "*6dainas-cloud*" -o -iname "*sixdainas*" -o -name "dainas-*"')).trim() === '', 'Fedora 43: nothing is left in /usr and /etc');
  };
  /** Without the runtime of GNOME, which is a gigabyte. So the app is installed here, but not started. */
  const flatpak = () => {
    serve(at('one'));
    const run = box('ubuntu:24.04');
    good(run('apt-get update -q; DEBIAN_FRONTEND=noninteractive apt-get install -yq --no-install-recommends ca-certificates flatpak'));
    const key = /^GPGKey=(.*)$/m.exec(fs.readFileSync(at('one/flatpak/6dainas-cloud.flatpakref'), 'utf8'))[1];
    must(Buffer.from(key, 'base64').equals(fs.readFileSync(at('one/6dainas.gpg'))), 'Flatpak: the file to install from brings the key');
    good(run(`echo ${key} | base64 -d > /tmp/key; flatpak remote-add --user --gpg-import=/tmp/key 6dainas ${address}/flatpak/repo; flatpak install --user -y --noninteractive --no-deps 6dainas com.sixdainas.cloud`));
    const place = '/root/.local/share/flatpak/app/com.sixdainas.cloud/current/active';
    const version = () => /<release version="([^"]+)"/.exec(good(run(`cat ${place}/files/share/metainfo/*.xml`)))[1];
    must(!/not found|No such/.test(good(run(`ls ${place}/files/bin/6dainas-cloud; grep "^Exec=" /root/.local/share/flatpak/exports/share/applications/com.sixdainas.cloud.desktop`))), 'Flatpak: installed, and the desktop finds it');
    const before = version();
    const update = 'flatpak update --user -y --noninteractive --no-deps com.sixdainas.cloud';
    for (const [what, folder] of [
      ['a list signed by somebody else', at('stranger')],
      ['a list that was changed', changed('flist', 'two', /repo\/summary(\.idx)?$/, flip, true)],
      ['a version that was changed', changed('fversion', 'two', /objects\/.*\.(filez|dirtree|commit)$/, flip, true, /deltas\//)]
    ]) {
      serve(folder);
      // An update that is not possible is only a remark for flatpak, so the reason is asked for
      const out = run(update).out + run('flatpak remote-ls --user 6dainas').out;
      must(version() === before && /signature|checksum|GPG|corrupt|invalid/i.test(out), `Flatpak refuses ${what}`);
    }
    serve(at('two'));
    good(run(update));
    must(before !== '9.0.0' && version() === '9.0.0', `Flatpak: updated from ${before} to 9.0.0`);
  };
  /** With what every desktop has, and without GTK and WebKit. It opens a window on a screen that nobody sees. */
  const appimage = () => {
    const file = fs.readdirSync(first).find((f) => f.endsWith('.AppImage'));
    const screen = `cd /tmp; ./app --appimage-extract > /dev/null; export HOME=/tmp/home LIBGL_ALWAYS_SOFTWARE=1 NO_AT_BRIDGE=1 GDK_BACKEND=x11 XDG_RUNTIME_DIR=/tmp/run APPIMAGE=/tmp/app
      mkdir -p -m 700 $HOME $XDG_RUNTIME_DIR
      missing=$(find squashfs-root/usr -type f \\( -path '*/bin/*' -o -name '*.so' -o -name '*.so.[0-9]*' -o -name 'WebKit*Process' \\) -exec ldd {} + | grep 'not found' || true); echo "$missing"; [ -z "$missing" ]
      Xvfb :7 -screen 0 1280x900x24 -nolisten tcp > /dev/null 2>&1 & sleep 2; export DISPLAY=:7
      dbus-run-session -- squashfs-root/AppRun > /tmp/said 2>&1 &
      for i in $(seq 40); do sleep 0.5; [ "$(import -window root -format %k info:- 2>/dev/null || echo 0)" -gt 50 ] && ps ax | grep -q '[W]ebKitWebProcess' && echo drawn && exit 0; done; cat /tmp/said; exit 1`;
    const systems = [
      ['ubuntu:24.04', 'export DEBIAN_FRONTEND=noninteractive; apt-get update -q; apt-get install -yq --no-install-recommends dbus fonts-dejavu-core imagemagick libasound2t64 libegl1 libfribidi0 libgles2 libgbm1 libgl1 libharfbuzz0b libsm6 libwayland-client0 procps xvfb'],
      ['debian:13-slim', 'export DEBIAN_FRONTEND=noninteractive; apt-get update -q; apt-get install -yq --no-install-recommends dbus fonts-dejavu-core imagemagick libasound2t64 libegl1 libfribidi0 libgles2 libgbm1 libgl1 libharfbuzz0b libsm6 libwayland-client0 procps xvfb'],
      ...(process.env.FEDORA_MIRRORS ? [['fedora:43', 'dnf install -yq alsa-lib dbus-daemon dejavu-sans-fonts findutils fribidi harfbuzz ImageMagick libSM libX11-xcb libglvnd-egl libglvnd-gles libglvnd-glx libwayland-client mesa-dri-drivers mesa-libEGL mesa-libgbm procps-ng xorg-x11-server-Xvfb']] : [])
    ];
    for (const [image, install] of systems) {
      const run = box(image, ['-v', `${path.join(first, file)}:/tmp/app:ro`]);
      good(run(install));
      must(good(run(screen)).includes('drawn'), `AppImage: opens its window on ${image}, without GTK and WebKit of the system`);
    }
    execFileSync('docker', ['run', '--rm', '--network=none', '--tmpfs', '/tmp', '-v', `${at('one')}:/in:ro`, 'dainas-linux', 'sh', '-euc', 'export GNUPGHOME=$(mktemp -d); gpg -q --import /in/6dainas.asc; for f in /in/appimage/*.asc; do gpg -q --verify $f; done'], { stdio: 'pipe' });
    say('AppImage: signed with the same key');
  };
  if (!system || system === 'appimage') appimage();
  if (!system || system === 'ubuntu') apt('ubuntu:24.04', 'Ubuntu 24.04');
  if (!system || system === 'jammy') apt('ubuntu:22.04', 'Ubuntu 22.04');
  if (!system || system === 'debian') apt('debian:13-slim', 'Debian 13');
  if (!system || system === 'fedora') fedora();
  if (!system || system === 'flatpak') flatpak();
} finally {
  if (boxes.length) spawnSync('docker', ['kill', ...boxes]);
  fs.rmSync(work, { recursive: true, force: true });
}
