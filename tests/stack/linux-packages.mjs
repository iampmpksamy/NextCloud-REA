// The packages for Linux on real systems in containers: install, update, remove, and refuse what somebody has changed.
// Usage: node tests/stack/linux-packages.mjs <folder with the packages> <folder with the same programs> [jammy | ubuntu | debian | fedora]
// Needs Docker, and the image dainas-linux from scripts/make-linux-packages.mjs. Fedora is asked for its own libraries
// only with FEDORA_MIRRORS=1. BOX_ARGS: more words for docker. BOX_SETUP: a script that is run first in each system.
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
const box = (image) => {
  const id = execFileSync('docker', ['run', '-d', '--rm', '--network=host', ...(process.env.BOX_ARGS ?? '').split(' ').filter(Boolean), image, 'sleep', '3600'], { encoding: 'utf8' }).trim();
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
  node('make-linux-repo.mjs', [first, at('one'), address, at('key')]);
  node('make-linux-repo.mjs', [at('next'), at('two'), address, at('key')]);
  node('make-linux-repo.mjs', [at('next'), at('stranger'), address, at('other')]);
  must(!fs.readdirSync(at('one'), { recursive: true }).some((f) => fs.statSync(at('one', f)).isFile() && fs.readFileSync(at('one', f), 'latin1').includes('PRIVATE KEY')), 'The secret key is in none of the files');
  const changed = (name, folder, file, change) => {
    fs.cpSync(at(folder), at(name), { recursive: true });
    const found = fs.readdirSync(at(name), { recursive: true }).find((f) => file.test(f));
    const data = fs.readFileSync(at(name, found));
    fs.writeFileSync(at(name, found), change(data));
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
    good(run('DEBIAN_FRONTEND=noninteractive apt-get install -yq --no-install-recommends 6dainas-cloud dainas-sync'));
    must(!/not found/.test(good(run('ldd /usr/bin/6dainas-cloud /usr/bin/dainas-sync'))), `${system}: installed, with every library that the programs need`);
    good(run('dainas-sync --version'));
    must(good(run('dpkg -V 6dainas-cloud dainas-sync; zcat /usr/share/doc/6dainas-cloud/LIBRARIES.txt.gz | head -3')).includes('contains these'), `${system}: nothing differs from the package, and the licences are there`);
    const update = 'apt-get update -q -o APT::Update::Error-Mode=any && DEBIAN_FRONTEND=noninteractive apt-get install -yq --only-upgrade 6dainas-cloud';
    const version = () => good(run("dpkg-query -W -f '${Version}' 6dainas-cloud"));
    const before = version();
    for (const [what, folder] of [
      ['a list signed by somebody else', at('stranger')],
      ['a list that was changed', changed('list', 'two', /InRelease$/, (d) => Buffer.from(d.toString().replace(/(SHA256:\n )([0-9a-f])/, (_, a, c) => a + (c === '0' ? '1' : '0'))))],
      ['a package that was changed', changed('package', 'two', /6dainas-cloud.*\.deb$/, flip)]
    ]) {
      serve(folder);
      const { ok, out } = run(update);
      must(!ok && version() === before && /signature|signed|Hash Sum|size/i.test(out), `${system} refuses ${what}`);
    }
    serve(at('two'));
    good(run(update));
    must(before !== '9.0.0' && version() === '9.0.0', `${system}: updated from ${before} to 9.0.0`);
    good(run('DEBIAN_FRONTEND=noninteractive apt-get purge -yq 6dainas-cloud dainas-sync'));
    must(good(run('find /usr /etc -iname "*6dainas-cloud*" -o -iname "*sixdainas*" -o -name dainas-sync')).trim() === '', `${system}: nothing is left in /usr and /etc`);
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
      good(run(`cd /tmp && dnf download ${only} 6dainas-cloud && rpm -K 6dainas-cloud*.rpm && rpm -i --nodeps 6dainas-cloud*.rpm && rpm -V --nodeps 6dainas-cloud`));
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
    good(run('dnf remove -y dainas-sync && rpm -e --nodeps 6dainas-cloud'));
    must(good(run('find /usr /etc -iname "*6dainas-cloud*" -o -iname "*sixdainas*" -o -name dainas-sync')).trim() === '', 'Fedora 43: nothing is left in /usr and /etc');
  };
  if (!system || system === 'ubuntu') apt('ubuntu:24.04', 'Ubuntu 24.04');
  if (!system || system === 'jammy') apt('ubuntu:22.04', 'Ubuntu 22.04');
  if (!system || system === 'debian') apt('debian:13-slim', 'Debian 13');
  if (!system || system === 'fedora') fedora();
} finally {
  if (boxes.length) spawnSync('docker', ['kill', ...boxes]);
  fs.rmSync(work, { recursive: true, force: true });
}
