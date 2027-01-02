import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { AxeResults } from 'axe-core';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import type { FileItem, FolderListing } from '@dainas/shared-types';
import { call, put } from '../helpers/machine';
import { type Line, onServer, startLine } from '../helpers/device';
import { type Person, startServer, type TestServer } from '../helpers/test-server';
import { Behind } from '../helpers/window';

/** The real pages of the desktop app and the real program behind them, only without the frame of a window. */
const ROOT = path.resolve(import.meta.dirname, '../..');
const AXE = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
const DIST = path.join(ROOT, 'apps/desktop/dist/browser');
const PEOPLE = Array.from({ length: 12 }, (_, i) => `p${i}`);
let server: TestServer;
let line: Line;
let files: http.Server;
let browser: Browser;
let context: BrowserContext;
let page: Page;
let b: Behind;
let next = 0;
let quits = 0;
const copied: string[] = [];
const wrong: string[] = [];

beforeAll(async () => {
  server = await startServer({ people: ['admin', ...PEOPLE] });
  line = await startLine(server);
  const { app } = JSON.parse(await fs.readFile(path.join(ROOT, 'apps/desktop/shell/tauri.conf.json'), 'utf8')) as { app: { security: { csp: string } } };
  const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
  files = http.createServer((req, res) => {
    const name = req.url === '/' ? 'index.html' : path.basename(req.url ?? '');
    fs.readFile(path.join(DIST, name)).then(
      (data) => res.writeHead(200, { 'Content-Type': types[path.extname(name)] ?? 'text/plain', 'Content-Security-Policy': app.security.csp }).end(data),
      () => res.writeHead(404).end()
    );
  });
  await new Promise<void>((done) => files.listen(0, '127.0.0.1', done));
  browser = await chromium.launch();
}, 60_000);
beforeEach(async () => {
  b = await Behind.start();
  context = await browser.newContext({ viewport: { width: 1200, height: 760 }, reducedMotion: 'reduce' });
  page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', (e) => wrong.push(e.message));
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('favicon') && wrong.push(m.text()));
  await page.exposeFunction('toProgram', async (command: string, args: { name: string; args: object }) => {
    if (command === 'desktop') return { ok: { tray: false, display: 'Wayland', name: 'GNOME', package: 'Program', updated: false } };
    if (command === 'pick_folder') return { ok: b.path('Picked') };
    if (command === 'copy') return { ok: void copied.push((args as unknown as { text: string }).text) };
    if (command === 'quit') return { ok: (quits += 1) };
    return b.call(args.name, args.args).then((ok) => ({ ok }), (e: Error) => ({ error: e.message }));
  });
  await page.addInitScript(() => {
    const heard: Record<string, Array<(e: { payload: unknown }) => void>> = {};
    const w = window as unknown as { toProgram(c: string, a: unknown): Promise<{ ok?: unknown; error?: string }>; hear(n: string, p?: unknown): void; __TAURI__: unknown };
    w.hear = (name, payload) => heard[name]?.forEach((f) => f({ payload }));
    w.__TAURI__ = {
      core: { invoke: async (command: string, args: unknown) => {
        const said = await w.toProgram(command, args);
        if (said.error !== undefined) throw said.error;
        return said.ok;
      } },
      event: { listen: async (name: string, f: (e: { payload: unknown }) => void) => void (heard[name] ??= []).push(f) }
    };
  });
  b.onChanged = () => void page.evaluate(() => (window as unknown as { hear(n: string): void }).hear('changed')).catch(() => undefined);
  await page.goto(`http://127.0.0.1:${(files.address() as AddressInfo).port}/`);
});
afterEach(async () => {
  b.onChanged = () => undefined;
  line.trouble = () => null;
  await context.close();
  await b.remove();
  expect(wrong.splice(0)).toEqual([]);
});
afterAll(async () => {
  await browser?.close();
  files?.close();
  await line?.close();
  await server?.close();
});

const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
const heading = (name: string | RegExp) => page.getByRole('heading', { name });
const box = (name: string) => page.getByRole('checkbox', { name, exact: true });
const menu = (name: string) => page.getByRole('navigation', { name: 'Main menu' }).getByRole('button', { name }).click();
const status = () => page.locator('footer').getByRole('status');
const mkdir = async (p: Person, name: string, parentId: string | null = null) => String((await call(p, 'post', '/files/folders', { parentId, name }).expect(201)).body.id);
/** No barrier that a program can find, in both themes. */
const checked = async (name: string) => {
  await page.evaluate(await fs.readFile(AXE, 'utf8'));
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => (document.documentElement.dataset['theme'] = t), theme);
    const { violations } = await page.evaluate(() =>
      (window as unknown as { axe: { run(o: object): Promise<AxeResults> } }).axe.run({ runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] })
    );
    expect(violations.map((v) => `${name} ${theme} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await page.screenshot({ path: path.join(dir, `desktop-${name}-${theme}.png`) });
  }
  await page.evaluate(() => (document.documentElement.dataset['theme'] = 'light'));
};
const signIn = async (tom: Person) => {
  await page.getByLabel('Server address').fill(line.url);
  await button('Continue').click();
  await heading('Approve this computer').waitFor();
  const code = (await page.getByLabel('Code').textContent())!.trim();
  await call(tom, 'post', `/devices/login/${code}/approve`).expect(204);
  await heading('What do you want on this computer?').waitFor();
};
const connected = async (tom: Person) => {
  await signIn(tom);
  await button('Continue').click();
  await button('Start syncing').click();
  await expect.poll(() => status().textContent(), { timeout: 20_000 }).toContain('Up to date');
};

it('connects from the first page to the first files, and changes the choice of folders', async () => {
  const tom = await server.signIn(PEOPLE[next++]!);
  const photos = await mkdir(tom, 'Photos');
  const [y1, y2] = [await mkdir(tom, '2025', photos), await mkdir(tom, '2026', photos)];
  await put(tom, 'a.jpg', 'x'.repeat(2000), { parentId: y1 });
  await put(tom, 'b.jpg', 'y'.repeat(3000), { parentId: y2 });
  const work = await mkdir(tom, 'Work');
  await put(tom, 'plan.txt', 'plan', { parentId: work });
  await heading('Connect your server').waitFor();
  await checked('connect');

  // Wrong first
  await page.getByLabel('Server address').fill('http://cloud.example.invalid');
  await button('Continue').click();
  await page.getByText('This address has no encryption').waitFor();
  await page.getByLabel('Server address').fill('https://a@b');
  await button('Continue').click();
  await page.getByRole('alert').getByText('Leave out the name').waitFor();

  await signIn(tom);
  expect(b.opened[0]).toContain('/link?code=');
  await checked('place');
  expect(await page.getByLabel('Folder on this computer').inputValue()).toBe(b.path('6DAiNAS'));
  await button('Browse').click();
  await expect.poll(() => page.getByLabel('Folder on this computer').inputValue()).toBe(b.path('Picked'));
  await button('Continue').click();
  await heading('Choose what to keep').waitFor();
  await page.getByText('Selected 5 KB').waitFor();
  await button('Folders in Photos').click();
  // Out with all of it, then one year of it back in
  await box('Photos').uncheck();
  await expect.poll(() => box('2025').isChecked()).toBe(false);
  await page.getByText('Selected 4 B').waitFor();
  await box('2026').check();
  await expect.poll(() => box('Photos').evaluate((x: HTMLInputElement) => x.indeterminate)).toBe(true);
  await page.getByText('Selected 3 KB').waitFor();
  await checked('choose');
  await button('Start syncing').click();
  await heading('Sync activity').waitFor();
  await expect.poll(() => status().textContent(), { timeout: 20_000 }).toContain('Up to date');
  await page.getByText('Downloaded').first().waitFor();
  expect(Object.keys(await b.tree(b.path('Picked'))).sort()).toEqual(['Photos/', 'Photos/2026/', 'Photos/2026/b.jpg', 'Work/', 'Work/plan.txt']);
  await expect.poll(() => page.locator('footer').textContent()).toContain('used');
  await checked('activity');

  // Later
  await menu('Synced folders');
  expect(await button('Apply').isDisabled()).toBe(true);
  await button('Folders in Photos').click();
  await expect.poll(() => box('2025').isChecked()).toBe(false);
  await box('Work').uncheck();
  await page.getByText('Work will be removed from this computer').waitFor();
  await checked('folders');
  await button('Apply').click();
  await page.getByText('Saved.').waitFor();
  await expect.poll(async () => Object.keys(await b.tree(b.path('Picked'))).sort(), { timeout: 20_000 }).toEqual(['Photos/', 'Photos/2026/', 'Photos/2026/b.jpg']);
  expect(Object.keys(await onServer(tom))).toContain('Work/plan.txt');

  await menu('Files');
  await page.getByRole('row', { name: /Work.*On the server only/ }).waitFor();
  await page.getByRole('row', { name: /Photos.*Synced/ }).getByRole('button', { name: 'Photos', exact: true }).click();
  await page.getByRole('row', { name: /2025.*On the server only/ }).waitFor();
  await button('2026').click();
  await page.getByRole('row', { name: /b\.jpg.*Synced.*3 KB.*Today/ }).waitFor();
  await checked('files');
  await fs.writeFile(b.path('Picked', 'Photos', '2026', 'new.txt'), 'new');
  await page.getByRole('row', { name: /new\.txt.*Synced/ }).waitFor({ timeout: 20_000 });
  b.opened.length = 0;
  await button('b.jpg').click();
  await button('Open folder').click();
  await expect.poll(() => b.opened).toEqual([b.path('Picked/Photos/2026/b.jpg'), b.path('Picked/Photos/2026')]);
  // The same actions as in file managers, also with the keyboard
  await button('Actions for b.jpg').click();
  await checked('files-menu');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByText('The link to b.jpg is copied.').waitFor({ state: 'attached' });
  expect(copied.at(-1)).toMatch(new RegExp(`^${line.url}/item/[0-9a-f-]{36}$`));
  expect(await page.getByRole('menu').count()).toBe(0);
  await button('Actions for b.jpg').click();
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Actions for b.jpg');
  await button('Actions for b.jpg').click();
  await page.getByRole('menuitem', { name: 'Share (in web)' }).click();
  await expect.poll(() => b.opened.at(-1)).toBe(`${copied.at(-1)}?show=share`);
  await page.getByLabel('Search in the web app').fill('plan b');
  await page.keyboard.press('Enter');
  await expect.poll(() => b.opened.at(-1)).toBe(`${line.url}/search?q=plan%20b`);
}, 120_000);

it('lets a second folder start that was connected before the app was closed', async () => {
  const tom = await server.signIn(PEOPLE[next++]!);
  await put(tom, 'mine.txt', 'mine');
  const own = (await b.signIn(line.url, tom)).signIn!.places!.find((p) => p.own)!;
  const { id } = await b.call<{ id: string }>('connect', { folder: b.path('Cloud'), kind: 'space', place: own.id });
  await b.call('choose', { id, out: [] });
  const space = (await call(tom, 'post', '/workspaces', { name: 'Team', kind: 'business' }).expect(201)).body.id as string;
  await put(tom, 'team.txt', 'team', { spaceId: space });
  await b.signIn(line.url, tom);
  const second = (await b.call<{ id: string }>('connect', { folder: b.path('Team'), kind: 'space', place: space })).id;
  await page.reload();
  await page.getByLabel('Folder', { exact: true }).selectOption(second);
  await page.getByRole('button', { name: 'Synced folders' }).click();
  await page.getByRole('button', { name: 'Start syncing' }).click();
  await expect.poll(() => b.tree(second), { timeout: 20_000 }).toEqual({ 'team.txt': 'team' });
}, 60_000);

it('shows two versions, lets both be opened, and applies only a choice', async () => {
  const tom = await server.signIn(PEOPLE[next++]!);
  await put(tom, 'plan.txt', 'first');
  await connected(tom);
  await button('Pause').click();
  await expect.poll(() => status().textContent()).toContain('Paused');
  const plan = ((await call(tom, 'get', '/files').expect(200)).body as FolderListing).items[0] as FileItem;
  await fs.writeFile(b.path('6DAiNAS', 'plan.txt'), 'from here');
  await put(tom, 'plan.txt', 'from there', { fileId: plan.id, replaces: plan.versionId });
  await button('Go on').click();
  await button('Compare the versions of plan.txt').click({ timeout: 20_000 });
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('heading', { name: 'On this computer' }).waitFor();
  await expect.poll(() => status().textContent(), { timeout: 20_000 }).toContain('Up to date');
  await checked('versions');
  expect(await dialog.getByRole('button', { name: 'Apply' }).isDisabled()).toBe(true);
  b.opened.length = 0;
  await dialog.getByRole('button', { name: 'Open this version: On the server' }).click();
  await expect.poll(() => b.opened).toEqual([b.path('6DAiNAS/plan.txt')]);

  // Somebody changes it while the question is open
  await fs.writeFile(b.path('6DAiNAS', 'plan.txt'), 'changed again');
  await dialog.getByLabel('Keep the version on this computer').check();
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await dialog.getByRole('alert').getByText('Compare them again').waitFor();
  expect(await fs.readFile(b.path('6DAiNAS', 'plan.txt'), 'utf8')).toBe('changed again');
  await dialog.getByText('13 B').waitFor();
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await dialog.getByText('This file stays').waitFor();
  await checked('decided');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect.poll(async () => Object.values(await onServer(tom)), { timeout: 20_000 }).toEqual(['from here']);
  await expect.poll(() => page.getByText('Needs you').count()).toBe(0);
}, 120_000);

it('asks when much is missing, and names what needs a person', async () => {
  const tom = await server.signIn(PEOPLE[next++]!);
  for (let i = 0; i < 12; i += 1) await put(tom, `${i}.txt`, `${i}`);
  await connected(tom);
  for (let i = 0; i < 12; i += 1) await fs.rm(b.path('6DAiNAS', `${i}.txt`));
  await button('Fetch them again').waitFor({ timeout: 20_000 });
  expect(await status().textContent()).toContain('1 item needs you');
  await checked('missing');
  await button('Fetch them again').click();
  await expect.poll(async () => Object.keys(await b.tree(b.path('6DAiNAS'))).length, { timeout: 20_000 }).toBe(12);
  await expect.poll(() => status().textContent(), { timeout: 20_000 }).toContain('Up to date');
  await fs.symlink('/etc/hostname', b.path('6DAiNAS', 'link'));
  await page.getByText('are not kept in step').waitFor({ timeout: 20_000 });
  await button('Show link in its folder').click();
}, 120_000);

it('signs out and in, adds a second folder, and keeps the settings', async () => {
  const [tom, lena] = [await server.signIn(PEOPLE[next++]!), await server.signIn(PEOPLE[next++]!)];
  const garden = await mkdir(lena, 'Garden');
  await put(lena, 'list.txt', 'list', { parentId: garden });
  await call(lena, 'post', '/shares', { kind: 'person', itemId: garden, userId: tom.id, rights: 'view' }).expect(201);
  await connected(tom);
  await menu('Accounts');
  await checked('accounts');
  await button('Add folder or account').click();
  await heading('Connect your server').waitFor();
  await button('Cancel').click();
  await button('Add folder or account').click();
  await signIn(tom);
  await page.getByText('On this computer already').waitFor();
  await page.getByText(/Shared by .*for viewing only/).waitFor();
  expect(await page.getByLabel('Folder on this computer').inputValue()).toBe(b.path('Garden'));
  await button('Continue').click();
  await page.getByText('There are no folders on the server yet').waitFor();
  await button('Start syncing').click();
  await expect.poll(() => b.tree(b.path('Garden')).catch(() => ({})), { timeout: 20_000 }).toEqual({ 'list.txt': 'list' });
  await page.getByLabel('Folder', { exact: true }).selectOption({ label: '6DAiNAS' });

  // Taken away in the browser
  const devices = (await call(tom, 'get', '/devices').expect(200)).body.items as Array<{ id: string; kind: string; createdAt: string }>;
  const first = devices.filter((d) => d.kind === 'linux').sort((x, y) => x.createdAt.localeCompare(y.createdAt))[0]!;
  await call(tom, 'delete', `/devices/${first.id}`).expect(204);
  await page.getByRole('alert').getByText('signed out').waitFor({ timeout: 20_000 });
  await checked('signed-out');
  await button('Sign in again').click();
  await heading('Approve this computer').waitFor();
  await call(tom, 'post', `/devices/login/${(await page.getByLabel('Code').textContent())!.trim()}/approve`).expect(204);
  await expect.poll(() => status().textContent(), { timeout: 20_000 }).toContain('Up to date');

  await menu('Settings');
  await page.getByText('Program on Wayland, GNOME').waitFor();
  await page.getByText('closing the window keeps the app running unseen').waitFor();
  await page.getByLabel('Theme').selectOption('dark');
  await expect.poll(() => page.locator('html').getAttribute('data-theme')).toBe('dark');
  await page.getByRole('switch', { name: 'Start when I sign in' }).check();
  await expect.poll(async () => (await b.state()).startsAlone).toBe(true);
  await b.call('metered', { is: true });
  await page.getByText('This network is metered now').waitFor();
  await page.getByRole('switch', { name: 'Pause large files on metered networks' }).uncheck();
  await page.getByLabel('Upload limit').selectOption('2 MB in a second');
  await expect.poll(() => b.state()).toMatchObject({ spareMetered: false, uploadLimit: 2000 });
  await button('Source code').click();
  await button('Licence').click();
  await expect.poll(() => b.opened.slice(-2).map((page) => page.replace(/HEAD|v[\d.]+/, ''))).toEqual(['tree/', 'blob//LICENSE'].map((end) => `https://github.com/iampmpksamy/NextCloud-REA/${end}`));
  await checked('settings');
  await button('Quit 6DAiNAS Cloud').click();
  await expect.poll(() => quits).toBe(1);

  await menu('Accounts');
  await button('Sign out Garden, shared with you').click();
  await page.getByRole('dialog').getByText('stay as they are').waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Sign out' }).click();
  await expect.poll(async () => (await b.state()).folders.length).toBe(1);
  expect(await b.tree(b.path('Garden'))).toEqual({ 'list.txt': 'list' });
}, 120_000);
