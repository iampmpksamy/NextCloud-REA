// Makes the packages of the app and of the sync program for Linux: .deb, .rpm, Flatpak and AppImage, in a container with an old Ubuntu.
// Usage: npm run build:desktop, then node scripts/make-linux-packages.mjs <folder> [version]
//   DOCKER_ARGS: more words for docker, and NAME=value for inside, for example for a proxy. infrastructure/linux/extra-ca.crt: one more certificate to trust
//   BINARIES: a folder with programs that are built already. For tests of the packages themselves
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [out, version = ''] = process.argv.slice(2);
if (!out) throw new Error('Usage: node scripts/make-linux-packages.mjs <folder> [version]');
const root = path.resolve(import.meta.dirname, '..');
const own = /^version = "(.*)"/m.exec(fs.readFileSync(path.join(root, 'apps/desktop/shell/Cargo.toml'), 'utf8'))[1];
if (version && version !== own && !process.env.BINARIES) throw new Error(`The program would still say ${own}. Change the version in the Cargo.toml files first.`);
const work = path.join(root, 'build/linux');
const words = (process.env.DOCKER_ARGS ?? '').split(' ').filter(Boolean);
const more = words.filter((m) => !m.startsWith('--build-context'));
const docker = (args) => execFileSync('docker', args, { stdio: 'inherit', cwd: root });
fs.mkdirSync(path.join(work, 'cargo'), { recursive: true });
// Tauri writes lists beside its settings. The repository cannot be changed from inside, so they go somewhere else
const lists = 'apps/desktop/shell/gen';
for (const dir of [path.join(work, 'gen'), path.join(root, lists)]) fs.mkdirSync(dir, { recursive: true });
fs.mkdirSync(out, { recursive: true });

const buildArgs = words.flatMap((m) => (/^(HTTPS?_PROXY|NO_PROXY)=/i.test(m) ? ['--build-arg', m] : /^--(network|build-context)/.test(m) ? [m] : []));
docker(['build', ...buildArgs, '-t', 'dainas-linux', 'infrastructure/linux']);
docker(['build', ...buildArgs, '-t', 'dainas-kde6', '-f', 'infrastructure/linux/kde6.Dockerfile', 'infrastructure/linux']);
fs.mkdirSync(path.join(work, 'dolphin6'), { recursive: true });
docker([
  'run', '--rm', '--network', 'none', '-u', `${process.getuid()}:${process.getgid()}`, '-v', `${root}/apps/desktop/file-managers/dolphin:/src:ro`, '-v', `${work}/dolphin6:/build`, 'dainas-kde6',
  'sh', '-c', 'cmake -S /src -B /build -DKF=6 -DCMAKE_BUILD_TYPE=Release -DCMAKE_CXX_FLAGS=-ffile-prefix-map=/src=/6dainas && cmake --build /build'
]);
const when = execFileSync('git', ['log', '-1', '--format=%ct'], { cwd: root, encoding: 'utf8' }).trim();
const binaries = process.env.BINARIES && path.resolve(process.env.BINARIES);
docker([
  'run', '--rm', '-w', '/src', ...more.flatMap((m) => (/^\w+=/.test(m) ? ['-e', m] : [m])), '-u', `${process.getuid()}:${process.getgid()}`, '-e', 'HOME=/build', '-e', 'CARGO_HOME=/build/cargo',
  '-e', `SOURCE_DATE_EPOCH=${when}`, '-e', `VERSION=${version}`, ...(binaries ? ['-e', 'BINARIES=/binaries', '-v', `${binaries}:/binaries:ro`] : []),
  '-v', `${root}:/src:ro`, '-v', `${work}/gen:/src/${lists}`, '-v', `${work}:/build`, '-v', `${path.resolve(out)}:/out`, 'dainas-linux', 'sh', 'infrastructure/linux/build.sh'
]);
