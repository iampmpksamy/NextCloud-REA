import { type ChildProcess, execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { call, put } from '../helpers/machine';
import { type Line, onServer, startLine } from '../helpers/device';
import { startServer, type TestServer } from '../helpers/test-server';

/**
 * The real program on a real Windows: window, Credential Manager, registry, messages. It uses the account it runs in, so
 * it is only for computers that nobody uses (CI=true). `DAINAS_DESKTOP` names the program.
 */
const FITS = process.platform === 'win32' && Boolean(process.env['CI']);
const PROGRAM = process.env['DAINAS_DESKTOP'] ? path.resolve(process.env['DAINAS_DESKTOP']) : path.resolve(import.meta.dirname, '../../apps/desktop/shell/target/debug/6dainas-cloud.exe');
const RUN = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const MENU = 'HKCU\\Software\\Classes\\AllFileSystemObjects\\shell\\6DAiNASCloud';
const ARGUMENTS = 'HKLM\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments';
const run = promisify(execFile);
let server: TestServer;
let line: Line;
let dir: string;
const started: ChildProcess[] = [];
let browser: Browser | undefined;

beforeAll(async () => {
  if (!FITS) return;
  server = await startServer({ people: ['admin', 'tom'] });
  line = await startLine(server);
  // The program names folders by their long names, and the account here has a short one: RUNNER~1
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dainas-real-window-')));
}, 60_000);
afterAll(async () => {
  await browser?.close().catch(() => undefined);
  for (const c of started) c.kill();
  if (FITS) await run('reg', ['delete', ARGUMENTS, '/v', '6dainas-cloud.exe', '/f']).catch(() => undefined);
  await line?.close();
  await server?.close();
  if (dir) await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const powershell = async (script: string) => (await run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script])).stdout.trim();
/** Titles of windows that can be seen. */
const windows = async () => (await powershell('Get-Process 6dainas-cloud -ErrorAction SilentlyContinue | ForEach-Object MainWindowTitle')).split(/\r?\n/)
  .filter((t) => t && !t.endsWith('-siw')); // That one is invisible: the program hears through it when it is started a second time
const close = () => powershell('Get-Process 6dainas-cloud | Where-Object MainWindowTitle | ForEach-Object { [void]$_.CloseMainWindow() }');
const keys = async () => (await run('cmdkey', ['/list'])).stdout;
const shot = async (name: string) => {
  const to = process.env['E2E_SCREENSHOTS'];
  if (!to) return;
  const file = path.join(to, `windows-${name}.png`);
  await powershell(
    `Add-Type -AssemblyName System.Windows.Forms, System.Drawing; $s = [Windows.Forms.SystemInformation]::VirtualScreen; $b = New-Object Drawing.Bitmap $s.Width, $s.Height; ` +
      `[Drawing.Graphics]::FromImage($b).CopyFromScreen($s.Location, [Drawing.Point]::Empty, $s.Size); $b.Save('${file}')`
  ).catch((e: Error) => console.warn(`No picture: ${e.message}`));
};
const freePort = async () => {
  const s = net.createServer().listen(0, '127.0.0.1');
  await new Promise((done) => s.once('listening', done));
  const { port } = s.address() as AddressInfo;
  await new Promise((done) => s.close(done));
  return port;
};
const start = (args: string[] = []) => {
  const c = spawn(PROGRAM, args, { stdio: 'ignore' });
  started.push(c);
  return c;
};
/**
 * Starts it so that its pages can be used from here. The account of the build machine is an administrator, and for those
 * WebView2 listens only to this place, which nobody else can change. The app itself has no such door.
 */
const open = async (behind = false): Promise<{ program: ChildProcess; page: Page }> => {
  const port = await freePort();
  await run('reg', ['add', ARGUMENTS, '/v', '6dainas-cloud.exe', '/d', `--remote-debugging-port=${port}`, '/f']);
  const program = start(behind ? ['--background'] : []);
  if (behind) {
    // Its first window is then made because somebody starts it again, as after the sign-in to Windows
    await new Promise((r) => setTimeout(r, 4000));
    expect(await windows()).toEqual([]);
    const second = start();
    await expect.poll(() => second.exitCode, { timeout: 15_000 }).toBe(0);
  }
  await expect.poll(windows, { timeout: 30_000 }).toEqual(['6DAiNAS Cloud']);
  await expect.poll(() => fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.ok, () => false), { timeout: 30_000 }).toBe(true);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const page = () => browser!.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('tauri.localhost'));
  await expect.poll(() => Boolean(page()), { timeout: 20_000 }).toBe(true);
  page()!.setDefaultTimeout(15_000);
  return { program, page: page()! };
};
const quit = async (program: ChildProcess) => {
  await browser?.close();
  browser = undefined;
  await run(PROGRAM, ['--quit']);
  await expect.poll(() => program.exitCode, { timeout: 15_000 }).toBe(0);
};

it.runIf(FITS)('connects, goes on in the background, starts with Windows, and forgets its key when signing out', async ({ onTestFailed }) => {
  onTestFailed(() => shot('failed'));
  const tom = await server.signIn('tom');
  const folder = path.join(dir, 'Cloud & more');
  await fs.mkdir(folder);
  await fs.writeFile(path.join(folder, 'a.txt'), 'a');

  let { program, page } = await open();
  const button = (name: string | RegExp) => page.getByRole('button', { name });
  const menu = (name: string) => page.getByRole('navigation', { name: 'Main menu' }).getByRole('button', { name }).click();
  await page.getByText('Credential Manager of Windows').waitFor();
  await shot('first');
  await page.getByLabel('Server address').fill(line.url);
  await button('Continue').click();
  await page.getByRole('heading', { name: 'Approve this computer' }).waitFor();
  const code = (await page.getByLabel('Code').textContent())!.trim();
  await call(tom, 'post', `/devices/login/${code}/approve`).expect(204);
  await page.getByRole('heading', { name: 'What do you want on this computer?' }).waitFor();
  expect(await page.getByLabel('Folder on this computer').inputValue()).toBe(`${os.homedir()}\\6DAiNAS`);
  await page.getByLabel('Folder on this computer').fill(folder);
  await button('Continue').click();
  await button('Start syncing').click();
  await expect.poll(() => onServer(tom), { timeout: 30_000 }).toEqual({ 'a.txt': 'a' });
  await expect.poll(() => page.locator('footer').getByRole('status').textContent(), { timeout: 20_000 }).toContain('Up to date');
  await shot('connected');
  expect(await keys()).toContain(`6DAiNAS Cloud: ${folder}`);
  const { items } = (await call(tom, 'get', '/devices').expect(200)).body as { items: Array<{ kind: string }> };
  expect(items.some((d) => d.kind === 'windows')).toBe(true);

  // Starting with the sign-in
  await menu('Settings');
  await page.getByText('Program on Windows').waitFor();
  const alone = page.getByRole('switch', { name: 'Start when I sign in' });
  await alone.check();
  await expect.poll(() => run('reg', ['query', RUN, '/v', '6DAiNAS Cloud']).then((r) => r.stdout, () => ''), { timeout: 10_000 }).toContain('6dainas-cloud.exe" --background');
  await alone.uncheck();
  await expect.poll(() => run('reg', ['query', RUN, '/v', '6DAiNAS Cloud']).then(() => true, () => false), { timeout: 10_000 }).toBe(false);
  await shot('settings');

  // Closing hides the window, says so once, and the files go on
  await close();
  await expect.poll(windows, { timeout: 10_000 }).toEqual([]);
  expect(program.exitCode).toBe(null);
  const told = () =>
    powershell(
      `[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]; ` +
        `[Windows.UI.Notifications.ToastNotificationManager]::History.GetHistory('com.sixdainas.cloud') | ForEach-Object { $_.Content.GetXml() }`
    ).catch((e: Error) => e.message);
  await expect.poll(told, { timeout: 15_000 }).toContain('beside the clock');
  await fs.writeFile(path.join(folder, 'b.txt'), 'b');
  await expect.poll(async () => Object.keys(await onServer(tom)), { timeout: 30_000 }).toEqual(['a.txt', 'b.txt']);

  // The menu of the Explorer: only in the folder, and its command does what it says
  const names = async (at: string) =>
    (await run('powershell', ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-File', path.resolve('tests/helpers/explorer-menu.ps1'), at])).stdout.split(/\r?\n/);
  const ours = ['6DAiNAS Cloud', '> Share (in web)', '> Copy link', '> Versions (in web)', '> Open on the web'];
  const seen = await names(path.join(folder, 'a.txt'));
  expect(seen.slice(seen.indexOf(ours[0]!)).slice(0, ours.length)).toEqual(ours);
  const elsewhere = await names(path.dirname(folder));
  expect(elsewhere).toContain('P&roperties');
  expect(elsewhere).not.toContain(ours[0]);
  const entry = async (name: string) => (await run('reg', ['query', `${MENU}\\shell\\${name}\\command`, '/ve'])).stdout;
  expect(await entry('1link')).toContain(`${path.basename(PROGRAM)}" --item link "%1"`);
  const item = start(['--item', 'link', path.join(folder, 'a.txt')]);
  await expect.poll(() => item.exitCode, { timeout: 15_000 }).toBe(0);
  await expect.poll(() => powershell('Get-Clipboard'), { timeout: 15_000 }).toMatch(new RegExp(`^${line.url}/item/[0-9a-f-]{36}$`));
  expect(await windows()).toEqual([]);

  // Started a second time: the window of the first one comes back
  const second = start();
  await expect.poll(() => second.exitCode, { timeout: 15_000 }).toBe(0);
  await expect.poll(windows, { timeout: 10_000 }).toEqual(['6DAiNAS Cloud']);
  await quit(program);

  // In the background, with the key that Windows has kept
  const behind = start(['--background']);
  await fs.writeFile(path.join(folder, 'c.txt'), 'c');
  await expect.poll(async () => Object.keys(await onServer(tom)), { timeout: 30_000 }).toEqual(['a.txt', 'b.txt', 'c.txt']);
  expect(await windows()).toEqual([]);
  await quit(behind);

  ({ program, page } = await open(true));
  // Files that come only when somebody opens them
  await menu('Synced folders');
  await page.getByLabel('Download files only when I open them').check();
  await shot('on-demand');
  await button('Apply').click();
  await page.getByText('Saved. The folders are brought in line now.').waitFor();
  await put(tom, 'later.txt', 'from the server');
  const fetched = () => line.requests.filter((r) => r.endsWith('/content')).length;
  const before = fetched();
  await menu('Files');
  const row = page.getByRole('row', { name: /later[.]txt/ });
  await row.getByText('Online only').waitFor({ timeout: 30_000 });
  expect(fetched()).toBe(before);
  await shot('online-only');
  expect(await powershell(`Get-Content -Raw '${path.join(folder, 'later.txt')}'`)).toBe('from the server');
  expect(fetched()).toBe(before + 1);
  await row.getByText('Synced').waitFor({ timeout: 30_000 });
  expect(await names(path.join(folder, 'later.txt'))).toContain('> Free up space');
  const free = start(['--item', 'free', path.join(folder, 'later.txt')]);
  await expect.poll(() => free.exitCode, { timeout: 15_000 }).toBe(0);
  await expect.poll(told, { timeout: 15_000 }).toContain('1 file is online only now.');
  await row.getByText('Online only').waitFor({ timeout: 30_000 });

  await menu('Accounts');
  await page.getByText('in the Credential Manager of Windows').waitFor();
  await button('Sign out My files').click();
  await page.getByRole('dialog').getByText('Files that are online only are not shown').waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out' }).click();
  await expect.poll(keys, { timeout: 15_000 }).not.toContain('6DAiNAS Cloud: ');
  await expect.poll(() => run('reg', ['query', MENU]).then(() => true, () => false), { timeout: 10_000 }).toBe(false);
  expect(await fs.readFile(path.join(folder, 'a.txt'), 'utf8')).toBe('a');
  await expect.poll(() => fs.stat(path.join(folder, 'later.txt')).then(() => true, () => false), { timeout: 10_000 }).toBe(false);
  expect(Object.keys(await onServer(tom))).toContain('later.txt');
  await quit(program);
}, 240_000);
