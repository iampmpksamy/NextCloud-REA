// Makes the signed folder from which apt, dnf, zypper and flatpak update. Put it on any web server.
// Usage: node scripts/make-linux-repo.mjs <folder with the packages> <empty folder> <https address> <file with the secret key>
// The key stays outside of the repository, and in the container only in its memory. How to make one: docs/LINUX-PACKAGES.md
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [from, out, address, key] = process.argv.slice(2);
if (!key) throw new Error('Usage: node scripts/make-linux-repo.mjs <packages> <empty folder> <https address> <key file>');
const root = path.resolve(import.meta.dirname, '..');
if (!path.relative(root, fs.realpathSync(key)).startsWith('..')) throw new Error('Keep the key outside of this repository: what is built here runs code of others that could read it.');
fs.mkdirSync(out, { recursive: true });
execFileSync('docker', [
  'run', '--rm', '--network=none', '--tmpfs', '/tmp:mode=1777', '-u', `${process.getuid()}:${process.getgid()}`, '-e', 'HOME=/tmp', '-e', `ADDRESS=${address.replace(/\/+$/, '')}`,
  '-v', `${path.resolve(from)}:/in:ro`, '-v', `${path.resolve(out)}:/out`, '-v', `${path.resolve(key)}:/key:ro`,
  '-v', `${path.resolve(import.meta.dirname, '../infrastructure/linux/repo.sh')}:/repo.sh:ro`, 'dainas-linux', 'sh', '/repo.sh'
], { stdio: 'inherit' });
