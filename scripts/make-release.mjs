// Makes the package that people download: Docker fetches ready-made images, nothing is built.
// Usage: node scripts/make-release.mjs <folder> <tag of the images>      Writes <folder>/6dainas-cloud-<tag>.tar.gz
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [out, tag] = process.argv.slice(2);
if (!out || !/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(tag ?? '')) throw new Error('Usage: node scripts/make-release.mjs <folder> <tag>');
const REGISTRY = 'ghcr.io/iampmpksamy/6dainas-cloud';
const name = `6dainas-cloud-${tag}`;
const dir = path.join(out, name);
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
/** Everything that is replaced has to be there, or the text has changed and this script has to be looked at. */
const replace = (text, from, to) => {
  if (!text.includes(from)) throw new Error(`Not found: ${from}`);
  return text.replaceAll(from, to);
};
const write = (file, text, mode) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text, { mode });
};

let compose = fs.readFileSync('docker-compose.yml', 'utf8');
for (const [file, image] of [['api', 'server'], ['web', 'web'], ['services', 'services']]) {
  compose = replace(compose, `    build:\n      context: .\n      dockerfile: infrastructure/docker/${file}.Dockerfile\n`, `    image: ${REGISTRY}-${image}:${tag}\n`);
}
if (/^\s+build:/m.test(compose)) throw new Error('Something would still be built.');
write('docker-compose.yml', replace(compose, 'docker compose up -d --build', 'docker compose up -d'));

let install = fs.readFileSync('docs/INSTALL.md', 'utf8');
install = replace(install, 'docker compose up -d --build', 'docker compose up -d');
install = replace(install, 'docker compose build --pull', 'docker compose pull');
install = replace(install, 'docker compose build', 'docker compose pull');
write('INSTALL.md', install);

for (const file of ['.env.example', 'LICENSE', 'CHANGELOG.md', 'SECURITY.md', 'infrastructure/docker/backup.yml', 'infrastructure/docker/subnet.yml']) write(file, fs.readFileSync(file));
write('scripts/get-files-out.sh', fs.readFileSync('scripts/get-files-out.sh'), 0o755);
fs.cpSync('licenses', path.join(dir, 'licenses'), { recursive: true });

write(
  'README.txt',
  `6DAiNAS Cloud ${tag}
A cloud server of your own. This is a TEST VERSION: keep a copy of your files somewhere else as well.

You need a computer with an x86-64 processor, Linux, 4 GB of memory, 10 GB of free disk space,
and Docker with Compose ("docker compose version" prints a version).

1. In this folder, make the settings with a random password for the database:

     cp .env.example .env
     sed -i "s/^POSTGRES_PASSWORD=.*/POSTGRES_PASSWORD=$(openssl rand -hex 24)/" .env

2. Start it. The first time Docker fetches about 300 MB:

     docker compose up -d --wait

3. Read the setup code, open http://localhost:8080 and enter it:

     docker compose logs api | grep "Setup code"

Then set up the backup in Administration, Backup. Until it works, the server stores at most 5 GB.

Other devices, HTTPS, mail, backup, updates and help: INSTALL.md
NEVER use "docker compose down -v": it deletes all files.

Phones, tablets and computers use the web page in the browser. There are no apps for them yet.

Licence: GNU AGPL, version 3, see LICENSE. No warranty.
Source of this version: https://github.com/iampmpksamy/NextCloud-REA/tree/v${tag}
What else is inside: licenses/README.md
`
);
execFileSync('tar', ['--owner=0', '--group=0', '--sort=name', '-czf', `${name}.tar.gz`, name], { cwd: out });
console.log(path.join(out, `${name}.tar.gz`));
