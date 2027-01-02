// Installs, updates and removes the app on a Windows that nobody uses. Usage: node tests/stack/windows-installer.mjs <installer>
// It changes the account it runs in, so it wants to hear that this is fine: CI=true. On Linux it uses Wine: WINE=<program>, WINE_C=<drive c>, WINE_USER=<name>
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const installer = path.resolve(process.argv[2]);
if (!process.env.CI) throw new Error('This installs and removes the app in this account. Only for computers that nobody uses: CI=true');
const wine = process.env.WINE;
const local = wine ? path.join(process.env.WINE_C, 'users', process.env.WINE_USER, 'AppData/Local') : process.env.LOCALAPPDATA;
const roaming = path.join(local, '../Roaming');
const place = path.join(local, 'Programs/6DAiNAS Cloud');
const link = path.join(roaming, 'Microsoft/Windows/Start Menu/Programs/6DAiNAS Cloud.lnk');
const cloud = path.join(place, '6dainas-cloud.exe');
// Into a file: what goes on in the background would keep a pipe open
const said = path.join(os.tmpdir(), `installer-test-${process.pid}`);
const run = (program, args) => {
  const file = fs.openSync(said, 'w');
  const stdio = ['ignore', file, file];
  const { status, error } = wine ? spawnSync(wine, [program, ...args], { stdio }) : spawnSync(program, args, { stdio });
  fs.closeSync(file);
  if (error) throw error;
  return { status, stdout: fs.readFileSync(said, 'utf8') };
};
const start = (program, args) => (wine ? spawn(wine, [program, ...args], { stdio: 'ignore' }) : spawn(program, args, { stdio: 'ignore' }));
const reg = (...args) => run('reg', args);
const UNINSTALL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\com.sixdainas.cloud';
const MENU = 'HKCU\\Software\\Classes\\AllFileSystemObjects\\shell\\6DAiNASCloud';
const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, say, seconds = 30) => {
  for (let i = 0; i < seconds * 4; i++, await wait(250)) if (await what()) return;
  throw new Error(`Not within ${seconds} seconds: ${say}`);
};
const count = () => (run('tasklist', []).stdout.match(/6dainas-cloud\.exe/gi) ?? []).length;
const step = (what) => console.log(`✓ ${what}`);

assert.equal(fs.existsSync(place), false, 'It is installed already');
assert.equal(run(installer, ['/S']).status, 0);
for (const name of ['6dainas-cloud.exe', 'dainas-sync.exe', 'LICENSE.txt', 'uninstall.exe', 'licenses/LIBRARIES.txt', 'licenses/RUST.html']) assert.ok(fs.existsSync(path.join(place, name)), name);
assert.ok(fs.existsSync(link));
assert.equal(reg('query', UNINSTALL, '/v', 'UninstallString').status, 0);
assert.match(run(path.join(place, 'dainas-sync.exe'), ['--help']).stdout, /connect/);
step('installs quietly');

assert.equal(run(cloud, ['--quit']).status, 0);
assert.equal(count(), 0);
step('--quit with nothing running does nothing');

const first = start(cloud, ['--background']);
await until(() => count() === 1, 'the app runs');
await wait(3000); // It is ready to hear others
fs.writeFileSync(path.join(place, 'of-somebody-else.txt'), 'x');
fs.writeFileSync(path.join(place, 'LICENSE.txt'), 'old');
assert.equal(run(installer, ['/S']).status, 0);
await until(() => first.exitCode !== null, 'the old one has ended');
assert.equal(first.exitCode, 0);
assert.match(fs.readFileSync(path.join(place, 'LICENSE.txt'), 'utf8'), /AFFERO/);
await until(() => count() === 1, 'the new one runs');
await wait(3000);
step('updates while it runs, and starts it again');

// Waits for a server that never answers
const silent = net.createServer().listen(0, '127.0.0.1');
await new Promise((r) => silent.once('listening', r));
const lines = [];
silent.on('connection', (c) => lines.push(c.on('error', () => undefined)));
const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'nothing-'));
const sync = spawn(wine ?? path.join(place, 'dainas-sync.exe'), [...(wine ? [path.join(place, 'dainas-sync.exe')] : []), 'connect', `http://127.0.0.1:${silent.address().port}`, empty], { stdio: 'ignore' });
await wait(3000);
assert.equal(sync.exitCode, null, 'dainas-sync has to run for this');
fs.writeFileSync(path.join(place, 'LICENSE.txt'), 'old');
assert.equal(run(installer, ['/S']).status, 3);
assert.equal(count(), 1, 'the app goes on');
assert.equal(fs.readFileSync(path.join(place, 'LICENSE.txt'), 'utf8'), 'old');
assert.equal(fs.existsSync(path.join(place, 'new')), false);
silent.close();
for (const c of lines) c.destroy();
await until(() => sync.exitCode !== null, 'dainas-sync has ended');
fs.rmSync(empty, { recursive: true });
step('replaces nothing while dainas-sync runs, and the app goes on');

fs.writeFileSync(path.join(place, 'new'), 'in the way');
assert.equal(run(installer, ['/S']).status, 5);
assert.equal(count(), 1, 'the app goes on');
assert.equal(fs.readFileSync(path.join(place, 'LICENSE.txt'), 'utf8'), 'old');
fs.rmSync(path.join(place, 'new'));
step('replaces nothing if not everything can be written');

fs.writeFileSync(path.join(place, 'licenses/OF-AN-OLD-VERSION.txt'), 'x');
assert.equal(run(installer, ['/S', '/D=C:\\somewhere else']).status, 0);
assert.equal(fs.existsSync(path.join(place, 'licenses/OF-AN-OLD-VERSION.txt')), false);
assert.match(fs.readFileSync(path.join(place, 'LICENSE.txt'), 'utf8'), /AFFERO/);
await until(() => count() === 1, 'the new one runs');
await wait(3000);
step('an update goes to the same place');

reg('add', RUN, '/v', '6DAiNAS Cloud', '/d', 'x', '/f');
reg('add', RUN, '/v', 'Of somebody else', '/d', 'x', '/f');
reg('add', MENU, '/d', 'x', '/f');
run(path.join(place, 'uninstall.exe'), ['/S']); // Goes on by itself
await until(() => !fs.existsSync(path.join(place, 'uninstall.exe')) && !fs.existsSync(link), 'removed', 60);
await until(() => reg('query', UNINSTALL).status !== 0, 'taken off the list');
assert.equal(count(), 0);
assert.deepEqual(fs.readdirSync(place), ['of-somebody-else.txt']);
assert.notEqual(reg('query', RUN, '/v', '6DAiNAS Cloud').status, 0);
assert.notEqual(reg('query', MENU).status, 0);
assert.equal(reg('query', RUN, '/v', 'Of somebody else').status, 0);
reg('delete', RUN, '/v', 'Of somebody else', '/f');
fs.rmSync(place, { recursive: true });
step('removes itself while it runs, and only itself');

assert.equal(run(installer, ['/S']).status, 0);
run(path.join(place, 'uninstall.exe'), ['/S']);
await until(() => !fs.existsSync(place), 'the folder is gone', 60);
step('leaves no empty folder');
fs.rmSync(said);
