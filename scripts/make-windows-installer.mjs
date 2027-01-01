// Makes the installer for Windows. Nothing is signed.
// Usage: npm run build:desktop, then on Windows with NSIS and Python: node scripts/make-windows-installer.mjs <folder>
//   BINARIES: a folder with programs that are built already. For tests of the installer itself, also on Linux
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const [out] = process.argv.slice(2);
if (!out) throw new Error('Usage: node scripts/make-windows-installer.mjs <folder>');
const root = path.resolve(import.meta.dirname, '..');
const at = (...names) => path.join(root, ...names);
const version = /^version = "(.*)"/m.exec(fs.readFileSync(at('apps/desktop/shell/Cargo.toml'), 'utf8'))[1];
const windows = process.platform === 'win32';
const run = (what, args, more = {}) => execFileSync(what, args, { stdio: 'inherit', cwd: root, ...more });
if (!fs.existsSync(at('apps/desktop/dist/browser/index.html'))) throw new Error('First: npm run build:desktop');

const target = 'x86_64-pc-windows-msvc';
let binaries = process.env.BINARIES && path.resolve(process.env.BINARIES);
if (!binaries) {
  if (!windows) throw new Error('The programs are built on Windows. Or name built ones in BINARIES.');
  const built = at('build/windows/target');
  // The runtime of C goes into the programs, so that nothing else has to be installed. Paths of this machine do not belong there
  const cargo = process.env.CARGO_HOME ?? path.join(process.env.USERPROFILE, '.cargo');
  const flags = ['-Ctarget-feature=+crt-static', `--remap-path-prefix=${root}=6dainas`, `--remap-path-prefix=${cargo}=cargo`];
  const env = { ...process.env, CARGO_TARGET_DIR: built, CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') };
  run('cargo', ['build', '--release', '--locked', '--target', target, '--manifest-path', 'crates/Cargo.toml', '-p', 'dainas-sync-engine', '--bin', 'dainas-sync'], { env });
  run('cargo', ['build', '--release', '--locked', '--target', target, '--manifest-path', 'apps/desktop/shell/Cargo.toml', '--features', 'tauri/custom-protocol'], { env });
  binaries = path.join(built, target, 'release');
}

const work = at('build/windows/installer');
const files = path.join(work, 'files');
fs.rmSync(work, { recursive: true, force: true });
fs.mkdirSync(path.join(files, 'licenses'), { recursive: true });
fs.mkdirSync(out, { recursive: true });
for (const name of ['6dainas-cloud.exe', 'dainas-sync.exe']) fs.copyFileSync(path.join(binaries, name), path.join(files, name));
const text = (from, to) => fs.writeFileSync(path.join(files, to), fs.readFileSync(from, 'utf8').replace(/\r?\n/g, '\r\n'));
text(at('LICENSE'), 'LICENSE.txt');
text(at('apps/desktop/dist/3rdpartylicenses.txt'), 'licenses/PAGES.txt');
for (const name of ['LUCIDE.txt', 'WEBVIEW2.txt']) text(at('licenses', name), `licenses/${name}`);
const python = windows ? 'python' : 'python3';
for (const [manifest, crate, name] of [['apps/desktop/shell/Cargo.toml', 'dainas-desktop', 'LIBRARIES.txt'], ['crates/Cargo.toml', 'dainas-sync-engine', 'LIBRARIES-dainas-sync.txt']])
  fs.writeFileSync(path.join(files, 'licenses', name), execFileSync(python, ['-I', at('infrastructure/linux/notices.py'), manifest, crate, target], { cwd: root, maxBuffer: 1 << 28 }));
const rust = execFileSync('rustc', ['--print', 'sysroot'], { encoding: 'utf8' }).trim();
fs.copyFileSync(path.join(rust, 'share/doc/rust/COPYRIGHT-library.html'), path.join(files, 'licenses/RUST.html'));
fs.writeFileSync(path.join(work, 'remove.nsh'), fs.readdirSync(path.join(files, 'licenses')).map((f) => `Delete "$INSTDIR\\licenses\\${f}"\r\n`).join(''));

const size = fs.readdirSync(files, { recursive: true }).reduce((sum, f) => sum + fs.statSync(path.join(files, f)).size, 0);
const installer = path.resolve(out, `6dainas-cloud_${version}_x86_64_setup.exe`);
const define = (name, value) => `${windows ? '/' : '-'}D${name}=${value}`;
run(process.env.MAKENSIS ?? 'makensis', [
  define('FILES', files), define('OUT', installer), define('VERSION', version), define('NUMBERS', `${version.split('-')[0]}.0`), define('SIZE', Math.ceil(size / 1024)),
  define('ICON', at('apps/desktop/shell/icons/icon.ico')), ...(windows ? ['/WX', '/V3'] : ['-WX', '-V3']), at('infrastructure/windows/installer.nsi')
]);
const sum = crypto.createHash('sha256').update(fs.readFileSync(installer)).digest('hex');
fs.writeFileSync(path.join(out, 'SHA256SUMS'), `${sum}  ${path.basename(installer)}\n`);
console.log(`${installer}\n${sum}`);
