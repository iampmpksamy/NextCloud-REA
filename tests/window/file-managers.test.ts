import { type ChildProcess, execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { put } from '../helpers/machine';
import { type Line, startLine } from '../helpers/device';
import { startServer, type TestServer } from '../helpers/test-server';
import { Behind } from '../helpers/window';

/**
 * Real file managers with our extensions, on a screen that nobody sees. Needs what window.test.ts needs, and Nautilus with
 * python3-nautilus. For Dolphin `DOLPHIN_PLUGINS` names the folder in which cmake built the plugins,
 * `DOLPHIN` the program, and `DOLPHIN_KDE` its version of KDE.
 */
const OURS = path.resolve(import.meta.dirname, '../../apps/desktop/file-managers');
const PLUGINS = process.env['DOLPHIN_PLUGINS'];
const KDE = process.env['DOLPHIN_KDE'] ?? '5';
const run = promisify(execFile);
let server: TestServer;
let line: Line;
let b: Behind;
let folder: string;
let plan: string;
let env: Record<string, string>;
let started: ChildProcess[] = [];
let next = 0;

beforeAll(async () => {
  server = await startServer({ people: ['admin', 'p0', 'p1'] });
  line = await startLine(server);
}, 60_000);
afterAll(async () => {
  await line?.close();
  await server?.close();
});

const child = (command: string, args: string[]) => {
  const c = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [c.stdout!, c.stderr!]) s.on('data', (d: Buffer) => process.env['WINDOW_TALKS'] && process.stderr.write(d));
  started.push(c);
  return c;
};
const first = (c: ChildProcess) => new Promise<string>((done) => c.stdout!.once('data', (d: Buffer) => done(String(d).trim())));
const shot = async (name: string) => {
  const to = process.env['E2E_SCREENSHOTS'];
  if (to) await run('import', ['-window', 'root', path.join(to, `files-${name}.png`)], { env });
};
const PASTE = `import gi; gi.require_version('Gdk', '3.0'); gi.require_version('Gtk', '3.0')
from gi.repository import Gdk, Gtk
print(Gtk.Clipboard.get(Gdk.SELECTION_CLIPBOARD).wait_for_text())`;
/** How often a colour is on the screen. Each sign has one that nothing else has. */
const SIGN = { synced: '0B7A48', syncing: '0369A1', two: 'A14A08' };
const signs = async () => {
  const { stdout } = await run('import', ['-window', 'root', '-depth', '8', '-format', '%c', 'histogram:info:-'], { env, maxBuffer: 1e8 });
  const count = (colour: string) => Number(new RegExp(`(\\d+): .*#${colour}`).exec(stdout)?.[1] ?? 0);
  return { synced: count(SIGN.synced) > 20, syncing: count(SIGN.syncing) > 20, two: count(SIGN.two) > 20 };
};

beforeEach(async () => {
  const tom = await server.signIn(`p${next++}`);
  plan = (await put(tom, 'plan.txt', 'plan')).id;
  await put(tom, 'top.txt', 'top');
  await put(tom, 'z.txt', 'z'); // One is chosen and has other colours then, one is changed, and this one stays
  b = await Behind.start();
  env = {
    PATH: process.env['PATH']!, HOME: b.dir, XDG_RUNTIME_DIR: b.path('run'), XDG_DATA_HOME: b.path('share'), LANG: 'C.UTF-8',
    GDK_BACKEND: 'x11', GSK_RENDERER: 'cairo', LIBGL_ALWAYS_SOFTWARE: '1', GTK_A11Y: 'atspi', QT_LINUX_ACCESSIBILITY_ALWAYS_ON: '1',
    QT_QPA_PLATFORM: 'xcb', ...(PLUGINS ? { QT_PLUGIN_PATH: b.path('plugins') } : {})
  };
  await fs.mkdir(b.path('run'), { mode: 0o700 });
  await fs.mkdir(b.path('share', 'nautilus-python', 'extensions'), { recursive: true });
  await fs.copyFile(path.join(OURS, 'nautilus/6dainas-cloud.py'), b.path('share', 'nautilus-python', 'extensions', '6dainas-cloud.py'));
  await fs.cp(path.join(OURS, 'emblems'), b.path('share', 'icons', 'hicolor', 'scalable', 'emblems'), { recursive: true });
  // Now with the place where file managers look
  await b.stop();
  (b as unknown as { env: object }).env = { BESIDE: b.path('run', 'app/com.sixdainas.cloud/files.sock') };
  b.begin();
  const { signIn } = await b.signIn(line.url, tom);
  const own = signIn!.places!.find((p) => p.own)!;
  ({ id: folder } = await b.call<{ id: string }>('connect', { folder: b.path('Cloud'), kind: 'space', place: own.id }));
  await b.call('choose', { id: folder, out: [] });
  await b.until((s) => s.folders[0]!.state === 'inStep');
  const screen = child('Xvfb', ['-displayfd', '1', '-screen', '0', '1280x900x24', '-nolisten', 'tcp']);
  env['DISPLAY'] = `:${await first(screen)}`;
  env['DBUS_SESSION_BUS_ADDRESS'] = await first(child('dbus-daemon', ['--session', '--nofork', '--print-address=1']));
}, 60_000);
afterEach(async () => {
  line.trouble = () => null;
  for (const c of started.reverse()) c.kill('SIGKILL');
  started = [];
  await b.remove();
});

const works = async (name: string, command: string, args: string[], at: [number, number], toOurs: string[]) => {
  child(command, args);
  await looksRight(name, at, toOurs).catch(async (e: Error) => {
    await shot(`${name}-failed`);
    throw e;
  });
};
const looksRight = async (name: string, at: [number, number], toOurs: string[]) => {
  await expect.poll(signs, { timeout: 30_000, interval: 500 }).toMatchObject({ synced: true, syncing: false });
  await shot(`${name}-synced`);

  // Nothing reaches the server now, and the sign changes by itself. Later it changes back
  line.trouble = () => 'before';
  await fs.writeFile(path.join(folder, 'top.txt'), 'changed here');
  await expect.poll(signs, { timeout: 20_000, interval: 500 }).toMatchObject({ synced: true, syncing: true });
  await shot(`${name}-waiting`);
  line.trouble = () => null;
  await b.call('go_on', { id: folder });
  await expect.poll(signs, { timeout: 20_000, interval: 500 }).toMatchObject({ synced: true, syncing: false });

  // The menu of the file that is chosen: to our entry, which opens a second menu, and down in there
  const choose = async (item: number, shown: string) => {
    await run('xdotool', ['mousemove', ...at.map(String), 'click', '3'], { env });
    for (const k of [...toOurs, ...Array<string>(item).fill('Down')]) {
      await new Promise((r) => setTimeout(r, 500)); // Menus come and go slowly
      await run('xdotool', ['key', k], { env });
    }
    await new Promise((r) => setTimeout(r, 500));
    await shot(`${name}-${shown}`);
    await run('xdotool', ['key', 'Return'], { env });
  };
  const page = `${line.url}/item/${plan}`;
  for (const [item, show] of [[0, '?show=share'], [2, '?show=versions'], [3, '']] as const) {
    await choose(item, `menu-${item}`);
    await expect.poll(() => b.opened.at(-1)).toBe(page + show);
  }
  await choose(1, 'menu-1');
  await expect.poll(async () => (await run('python3', ['-c', PASTE], { env })).stdout.trim()).toBe(page);

  // Without the app there are no signs and no menu that does nothing
  await b.stop();
  await expect.poll(signs, { timeout: 20_000, interval: 500 }).toEqual({ synced: false, syncing: false, two: false });
  await shot(`${name}-without`);
};

it('shows signs and a menu in Nautilus', async () => {
  await works('nautilus', 'nautilus', ['--new-window', '--select', path.join(folder, 'plan.txt')], [283, 120], ['Up', 'Up', 'Return', 'Down']);
}, 120_000);
it.skipIf(!PLUGINS)('shows signs and a menu in Dolphin', async () => {
  for (const [name, to] of [['overlay', `kf${KDE}/overlayicon`], ['actions', `kf${KDE}/kfileitemaction`]] as const) {
    await fs.mkdir(b.path('plugins', to), { recursive: true });
    await fs.copyFile(path.join(PLUGINS!, `dainas-${name}.so`), b.path('plugins', to, `dainas-${name}.so`));
  }
  await works(`dolphin${KDE}`, process.env['DOLPHIN'] ?? 'dolphin', ['--select', path.join(folder, 'plan.txt')], [330, 80], [...Array<string>(KDE === '5' ? 4 : 3).fill('Up'), 'Right']);
}, 120_000);
