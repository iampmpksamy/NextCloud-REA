import { type ChildProcess, execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { Device, type Line, onServer, startLine } from '../helpers/device';
import { startServer, type TestServer } from '../helpers/test-server';

/**
 * The real program with a real window, on a screen that nobody sees, with a desktop bus of its own. Needs Linux with
 * Xvfb, xdotool, ImageMagick, dbus and Python with gi. `DAINAS_DESKTOP` names the program.
 */
const PROGRAM = process.env['DAINAS_DESKTOP'] ?? path.resolve(import.meta.dirname, '../../apps/desktop/shell/target/debug/6dainas-cloud');
const run = promisify(execFile);
let server: TestServer;
let line: Line;
let dir: string;
let env: Record<string, string>;
let device: Device;
let bar: ChildProcess;
let heard: Array<{ told?: string; text?: string; icon?: boolean; menu?: string[]; error?: string; ready?: boolean }>;
let started: ChildProcess[] = [];
let next = 0;

beforeAll(async () => {
  server = await startServer({ people: ['admin', 'p0', 'p1', 'p2'] });
  line = await startLine(server);
}, 60_000);
afterAll(async () => {
  await line?.close();
  await server?.close();
});

const child = (command: string, args: string[]) => {
  const c = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  started.push(c);
  return c;
};
const desktop = async (tray: boolean) => {
  const screen = child('Xvfb', ['-displayfd', '1', '-screen', '0', '1280x900x24', '-nolisten', 'tcp']);
  env['DISPLAY'] = `:${await new Promise<string>((done) => screen.stdout!.once('data', (d: Buffer) => done(String(d).trim())))}`;
  const bus = child('dbus-daemon', ['--session', '--nofork', '--print-address=1']);
  env['DBUS_SESSION_BUS_ADDRESS'] = await new Promise<string>((done) => bus.stdout!.once('data', (d: Buffer) => done(String(d).trim())));
  heard = [];
  bar = child('python3', [path.join(import.meta.dirname, 'bar.py'), ...(tray ? [] : ['--no-tray'])]);
  bar.stderr!.on('data', (d: Buffer) => process.stderr.write(d));
  let rest = '';
  bar.stdout!.on('data', (d: Buffer) => {
    const lines = (rest + String(d)).split('\n');
    rest = lines.pop()!;
    heard.push(...lines.map((l) => JSON.parse(l) as (typeof heard)[number]));
  });
  await expect.poll(() => heard.some((h) => h.ready)).toBe(true);
};
const ask = async (command: string) => {
  const from = heard.length;
  bar.stdin!.write(`${command}\n`);
  const answer = () => heard.slice(from).find((h) => h.menu ?? h.error);
  await expect.poll(answer).toBeTruthy();
  if (answer()!.error) throw new Error(answer()!.error);
  return answer()!.menu!;
};
const start = (...args: string[]) => {
  const c = child(PROGRAM, args);
  c.stderr!.on('data', (d: Buffer) => process.env['WINDOW_TALKS'] && process.stderr.write(d));
  return c;
};
/** Windows that can be seen. */
const windows = async () =>
  (await run('xdotool', ['search', '--onlyvisible', '--name', '^6DAiNAS Cloud$'], { env }).catch(() => ({ stdout: '' }))).stdout.split('\n').filter(Boolean);
const colours = async () => Number((await run('import', ['-window', 'root', '-format', '%k', 'info:-'], { env })).stdout);
const shot = async (name: string) => {
  const to = process.env['E2E_SCREENSHOTS'];
  if (to) await run('import', ['-window', 'root', path.join(to, `window-${name}.png`)], { env });
};
const close = async () => {
  // As a person does it with the button of the window, which is a wish and no end
  const [id] = await windows();
  await run('python3', ['-c', CLOSE, id!], { env });
};
const CLOSE = `
import sys, ctypes
x = ctypes.CDLL("libX11.so.6"); x.XOpenDisplay.restype = ctypes.c_void_p
d = ctypes.c_void_p(x.XOpenDisplay(None))
x.XInternAtom.restype = ctypes.c_ulong
p, w = x.XInternAtom(d, b"WM_PROTOCOLS", 0), x.XInternAtom(d, b"WM_DELETE_WINDOW", 0)
e = (ctypes.c_long * 24)()
e[0], e[3], e[4], e[5], e[6], e[7] = 33, d.value, int(sys.argv[1]), p, 32, w
x.XSendEvent(d, ctypes.c_ulong(int(sys.argv[1])), 0, ctypes.c_long(0), ctypes.byref(e)); x.XSync(d, 0)
`;
const ended = (c: ChildProcess) => c.exitCode !== null || c.signalCode !== null;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dainas-real-window-'));
  const bin = path.join(dir, 'bin');
  await fs.mkdir(bin);
  const tom = await server.signIn(`p${next++}`);
  device = await Device.connect(server, line, tom, 'laptop', [], await fs.mkdir(path.join(dir, 'Cloud'), { recursive: true }));
  Object.assign(device, { tom });
  // Stand-ins, so that nothing reaches the real desktop
  await fs.writeFile(path.join(bin, 'secret-tool'), `#!/bin/sh\n[ "$1" = lookup ] && echo ${device.token}\nexit 0\n`, { mode: 0o755 });
  await fs.writeFile(path.join(bin, 'xdg-open'), `#!/bin/sh\necho "$1" >> ${dir}/opened\n`, { mode: 0o755 });
  const config = path.join(dir, '.config', 'com.sixdainas.cloud');
  await fs.mkdir(config, { recursive: true });
  await fs.writeFile(path.join(config, 'settings.json'), JSON.stringify({ folders: [{ path: device.folder, chosen: true }] }));
  env = { PATH: `${bin}:${process.env['PATH']}`, HOME: dir, XDG_RUNTIME_DIR: dir, XDG_CONFIG_HOME: path.join(dir, '.config'), GDK_BACKEND: 'x11', LANG: 'C.UTF-8', LIBGL_ALWAYS_SOFTWARE: '1', NO_AT_BRIDGE: '1' };
}, 60_000);
afterEach(async () => {
  for (const c of started.reverse()) {
    c.kill('SIGKILL');
    if (!ended(c)) await new Promise((done) => c.once('exit', done));
  }
  started = [];
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});
const tom = () => (device as unknown as { tom: Parameters<typeof onServer>[0] }).tom;

it('shows the window and the icon, goes on in the background, and ends from the menu', async () => {
  await desktop(true);
  await device.write('a.txt', 'a');
  const program = start();
  await expect.poll(windows, { timeout: 20_000 }).toHaveLength(1);
  // The pages are drawn, and not only an empty frame
  await expect.poll(colours, { timeout: 20_000 }).toBeGreaterThan(50);
  await expect.poll(() => onServer(tom()), { timeout: 20_000 }).toEqual({ 'a.txt': 'a' });
  await expect.poll(async () => (await ask('menu'))[0], { timeout: 10_000 }).toBe('Up to date');
  await shot('open');
  await new Promise((r) => setTimeout(r, 1500));
  await shot('open-later');
  expect(await ask('menu')).toEqual(['Up to date', '-', 'Open folder', 'Open 6DAiNAS Cloud', 'Pause for 1 hour', 'Settings', '-', 'Quit']);

  await close();
  await expect.poll(windows).toEqual([]);
  await expect.poll(() => heard.find((h) => h.told)?.text).toContain('icon is in the bar');
  expect(ended(program)).toBe(false);
  await device.write('b.txt', 'b');
  await expect.poll(async () => Object.keys(await onServer(tom())), { timeout: 20_000 }).toEqual(['a.txt', 'b.txt']);

  // Pausing and going on
  await ask('click Pause for 1 hour');
  await expect.poll(async () => (await ask('menu')).slice(0, 5)).toEqual(['Paused', '-', 'Open folder', 'Open 6DAiNAS Cloud', 'Go on']);
  await ask('click Go on');
  await expect.poll(async () => (await ask('menu'))[0], { timeout: 10_000 }).toBe('Up to date');
  await ask('click Open folder');
  await expect.poll(() => fs.readFile(path.join(dir, 'opened'), 'utf8').catch(() => '')).toBe(`${device.folder}\n`);

  // Opened again: from the menu, and by starting the program a second time
  await ask('click Settings');
  await expect.poll(windows).toHaveLength(1);
  await new Promise((r) => setTimeout(r, 1000));
  await shot('settings');
  await close();
  await expect.poll(windows).toEqual([]);
  const second = start();
  await expect.poll(windows, { timeout: 10_000 }).toHaveLength(1);
  await expect.poll(() => ended(second)).toBe(true);
  expect(ended(program)).toBe(false);
  expect(heard.filter((h) => h.told)).toHaveLength(1); // Only the first time

  await ask('click Quit');
  await expect.poll(() => program.exitCode, { timeout: 8000 }).toBe(0);
}, 120_000);

it('starts in the background without a window, and says how to find it on a desktop without a bar', async () => {
  await desktop(false);
  const program = start('--background');
  await device.write('a.txt', 'a');
  await expect.poll(() => onServer(tom()), { timeout: 20_000 }).toEqual({ 'a.txt': 'a' });
  expect(await windows()).toEqual([]);
  start('--background');
  await new Promise((r) => setTimeout(r, 2000));
  expect(await windows()).toEqual([]);
  start();
  await expect.poll(windows, { timeout: 10_000 }).toHaveLength(1);
  await close();
  await expect.poll(() => heard.find((h) => h.told)?.text, { timeout: 10_000 }).toContain('Open 6DAiNAS Cloud from your apps');
  expect(ended(program)).toBe(false);
}, 90_000);

it('ends with the window as long as nothing is connected', async () => {
  await desktop(true);
  await fs.rm(path.join(dir, '.config'), { recursive: true });
  const program = start();
  await expect.poll(windows, { timeout: 20_000 }).toHaveLength(1);
  await expect.poll(colours, { timeout: 20_000 }).toBeGreaterThan(20);
  await shot('first');
  await close();
  await expect.poll(() => program.exitCode, { timeout: 8000 }).toBe(0);
}, 60_000);
