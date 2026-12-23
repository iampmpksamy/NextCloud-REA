import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, startServer, type TestServer } from '../helpers/test-server';

const root = path.resolve(import.meta.dirname, '../..');
const dist = path.join(root, 'dist');
const NGINX = fs.readFileSync(path.join(root, 'infrastructure/docker/nginx.conf'), 'utf8');
const PAGE_HEADERS = [...NGINX.matchAll(/^ {2}add_header (\S+) "([^"]+)" always;$/gm)].map((m): [string, string] => [m[1]!, m[2]!]);
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json'
};

/** Serves the built pages with the headers of nginx, and passes /api on. */
function startWeb(apiPort: number): Promise<{ url: string; close(): Promise<void> }> {
  const web = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://web');
    if (url.pathname.startsWith('/api/')) {
      const api = http.request({ port: apiPort, path: req.url, method: req.method, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      api.on('error', () => res.destroy());
      req.pipe(api);
      return;
    }
    let file = path.join(dist, path.normalize(url.pathname));
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html');
    for (const [name, value] of PAGE_HEADERS) res.setHeader(name, value);
    res.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) =>
    web.listen(0, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${(web.address() as AddressInfo).port}`,
        close: () => new Promise((done) => {
          web.closeAllConnections();
          web.close(() => done());
        })
      })
    )
  );
}

describe('6DAiNAS Cloud in the browser', () => {
  let server: TestServer;
  let web: { url: string; close(): Promise<void> };
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  const problems: string[] = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-e2e-'));

  const shot = async (name: string) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const localFile = (name: string, content: string | Buffer) => {
    const file = path.join(tmp, name);
    fs.writeFileSync(file, content);
    return file;
  };
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const link = (name: string) => page.getByRole('link', { name, exact: true });
  const openMenu = async (entry: string) => {
    await button(/Account menu/).click();
    await page.locator('#account-menu').getByText(entry, { exact: true }).click();
  };

  beforeAll(async () => {
    if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('Run npm run build first.');
    server = await startServer();
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
    context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('console', (m) => {
      if (/Content Security Policy/i.test(m.text())) problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await server?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('sets up the server and signs the administrator in', async () => {
    expect(PAGE_HEADERS.map(([n]) => n)).toContain('Content-Security-Policy');
    await page.goto(`${web.url}/files`);
    await page.getByRole('heading', { name: 'Set up your server' }).waitFor(); // Whatever was opened
    await shot('setup');
    await page.getByLabel('Setup code').fill('WRONG');
    await page.getByLabel('Your name').fill('Meera Nair');
    await page.getByLabel('Username').fill('meera');
    await page.getByLabel('Password').fill(PASSWORD);
    await button('Finish setup').click();
    await page.getByText('This is not the code from the server log.').waitFor();
    await page.getByLabel('Setup code').fill(server.setupCode);
    await button('Finish setup').click();
    await page.getByRole('heading', { name: 'Hello, Meera Nair' }).waitFor();
    await page.goto(`${web.url}/setup`);
    await page.getByRole('heading', { name: 'Hello, Meera Nair' }).waitFor();
  });

  it('creates folders, uploads, downloads the same bytes, and settles a taken name', async () => {
    await link('Files').click();
    await button('New folder').click();
    await page.getByLabel('Name', { exact: true }).fill('Projects');
    await button('Create').click();
    await link('Projects').click();
    await page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name: 'Projects' }).waitFor();

    const big = crypto.randomBytes(9_000_000); // More than one chunk
    const chooser = page.getByLabel('Choose files to upload');
    await chooser.setInputFiles([localFile('survey.bin', big), localFile('notes.txt', 'first')]);
    await link('survey.bin').waitFor();
    await link('notes.txt').waitFor();
    const waiting = page.waitForEvent('download');
    await link('survey.bin').click();
    const saved = await (await waiting).path();
    expect(fs.readFileSync(saved).equals(big)).toBe(true);

    await chooser.setInputFiles(localFile('notes.txt', 'second'));
    await page.getByRole('dialog', { name: 'This name is already used' }).waitFor();
    await shot('name-taken');
    await button('Keep both').click();
    await link('notes (2).txt').waitFor();
    await chooser.setInputFiles(localFile('notes.txt', 'third'));
    await button('Replace').click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await page.getByText('Uploaded').nth(3).waitFor();
    const { rows } = await server.storage.pool.query(
      `SELECT v.size FROM nodes n JOIN versions v ON v.id = n.version_id WHERE n.name = 'notes.txt'`
    );
    expect(rows.map((r) => Number(r.size))).toEqual([5]);
    await shot('files');
  });

  it('renames, moves, deletes, restores, and deletes for good only after the word', async () => {
    await button('Rename notes (2).txt').click();
    await page.getByLabel('Name', { exact: true }).fill('Notes.txt');
    await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click();
    await page.getByText('already exists here').waitFor(); // Differs only in capitals
    await page.getByLabel('Name', { exact: true }).fill('ideas.txt');
    await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click();
    await link('ideas.txt').waitFor();

    await button('Move ideas.txt').click();
    await button('Up').click();
    await button('Move here').click();
    await link('ideas.txt').waitFor({ state: 'detached' });
    await page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name: 'Files' }).click();
    await link('ideas.txt').waitFor();

    await button('Delete ideas.txt').click();
    await page.getByText('is in the trash').waitFor();
    await link('Trash').click();
    await button('Restore ideas.txt').click();
    await page.getByText('“ideas.txt” is restored.').waitFor();
    await link('Files').click();
    await button('Delete ideas.txt').click();
    await page.getByText('is in the trash').waitFor();
    await link('Trash').click();
    await button('Empty trash').click();
    const confirm = page.getByRole('dialog').getByRole('button', { name: 'Delete for good' });
    expect(await confirm.isDisabled()).toBe(true);
    await page.getByLabel('Type DELETE to confirm').fill('DELETE');
    await shot('empty-trash');
    await confirm.click();
    await page.getByText('1 item deleted for good.').waitFor();
  });

  it('adds a person, who sees nothing of the administrator', async () => {
    await openMenu('Administration');
    await button('Add person').click();
    await page.getByLabel('Username').fill('tom');
    await page.getByLabel('Name', { exact: true }).fill('Tom Okafor');
    await page.getByLabel('First password').fill(PASSWORD);
    await page.getByLabel('Storage limit in GB').fill('5');
    await button('Add').click();
    await page.getByText('Tom Okafor can sign in now.').waitFor();
    await shot('people');
    await link('Audit log').click();
    await page.getByText('Added a person').waitFor();
    await link('Server').click();
    await page.getByText('Free on the disk').waitFor();

    const other = await browser.newContext();
    const tom = await other.newPage();
    tom.setDefaultTimeout(8000);
    await tom.goto(`${web.url}/admin/people`);
    await tom.getByLabel('Username').fill('tom');
    await tom.getByLabel('Password').fill(PASSWORD);
    await tom.getByRole('button', { name: 'Sign in' }).click();
    await tom.getByRole('heading', { name: 'Hello, Tom Okafor' }).waitFor(); // Not the administration
    await tom.getByRole('link', { name: 'Files', exact: true }).click();
    await tom.getByText('This folder is empty.').waitFor();
    await tom.getByRole('button', { name: /Account menu/ }).click();
    expect(await tom.getByText('Administration').count()).toBe(0);
    await other.close();
  });

  it('connects an app with a code, and continues after an ended session', async () => {
    const start = await server.http().post('/api/v1/devices/login').send({ kind: 'windows', name: 'OFFICE-PC' }).expect(201);
    await page.goto(`${web.url}/link?code=${start.body.userCode}`);
    await page.getByText('OFFICE-PC').waitFor();
    await shot('link-device');
    await button('Connect').click();
    await page.getByText('OFFICE-PC is connected.').waitFor();
    const poll = await server.http().post('/api/v1/devices/login/poll').send({ pollToken: start.body.pollToken }).expect(200);
    const asDevice = () => server.http().get('/api/v1/files').set('Authorization', `Bearer ${poll.body.deviceToken}`);
    expect((await asDevice().expect(200)).body.items[0].name).toBe('Projects');

    await link('See all devices').click();
    await button('Revoke OFFICE-PC').click();
    await button('Yes, revoke').click();
    await page.getByText('OFFICE-PC is signed out.').waitFor();
    await asDevice().expect(401);

    await link('Back to files').click();
    await link('Projects').click();
    await link('notes.txt').waitFor();
    await server.storage.pool.query('DELETE FROM sessions');
    await button('New folder').click();
    await page.getByLabel('Name', { exact: true }).fill('After');
    await button('Create').click();
    const ended = page.getByRole('dialog', { name: 'Your session ended' });
    await ended.waitFor();
    await ended.getByLabel('Password').fill(PASSWORD);
    await ended.getByRole('button', { name: 'Sign in again' }).click();
    await ended.waitFor({ state: 'hidden' });
    await link('notes.txt').waitFor(); // Same folder
  });

  it('runs a workspace: people, files, moving between spaces, roles', async () => {
    await openMenu('Settings');
    await link('Workspaces').click();
    await page.getByText('You are in no workspace yet.').waitFor();
    await button('New workspace').click();
    await page.getByLabel('Name', { exact: true }).fill('Studio North');
    await button('Create workspace').click();
    await page.getByRole('heading', { name: 'Studio North', level: 1 }).waitFor();
    await button('Add person').click();
    await page.getByLabel('Username').fill('nobody');
    await button('Add').click();
    await page.getByText('Nobody on this server has this username.').waitFor();
    await page.getByLabel('Username').fill('tom');
    await button('Add').click();
    await page.getByText('tom is in the workspace now.').waitFor();
    await page.getByLabel('Role of Meera Nair').selectOption('member');
    await page.getByText('A workspace needs an owner.').waitFor();
    expect(await page.getByLabel('Role of Meera Nair').inputValue()).toBe('owner');
    await shot('workspace');

    await page.getByRole('main').getByRole('link', { name: 'Files', exact: true }).click();
    await page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name: 'Studio North' }).waitFor();
    await page.getByLabel('Choose files to upload').setInputFiles(localFile('shared.txt', 'for the studio'));
    await link('shared.txt').waitFor();
    await button('New folder').click();
    await page.getByLabel('Name', { exact: true }).fill('Plans');
    await button('Create').click();
    await link('Plans').waitFor();
    await button('Clear').click();

    // From the personal space into a folder of the workspace
    await button(/Account menu/).click();
    await shot('space-switcher');
    await page.locator('#account-menu').getByText('My files', { exact: true }).click();
    await link('Projects').waitFor();
    expect(await link('shared.txt').count()).toBe(0);
    await page.getByLabel('Choose files to upload').setInputFiles(localFile('handover.txt', 'please continue'));
    await link('handover.txt').waitFor();
    await button('Clear').click();
    await button('Move handover.txt').click();
    await button('Other spaces').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Studio North' }).click();
    await page.getByText('Everybody in “Studio North” will be able to change it.').waitFor();
    await page.getByRole('dialog').getByRole('button', { name: 'Plans' }).click();
    await shot('move-to-workspace');
    await button('Move here').click();
    await link('handover.txt').waitFor({ state: 'detached' });

    // Tom, as a member
    const other = await browser.newContext();
    const tom = await other.newPage();
    tom.setDefaultTimeout(8000);
    const toms = (name: string) => tom.getByRole('link', { name, exact: true });
    await tom.goto(`${web.url}/files`);
    await tom.getByLabel('Username').fill('tom');
    await tom.getByLabel('Password').fill(PASSWORD);
    await tom.getByRole('button', { name: 'Sign in' }).click();
    await tom.getByText('This folder is empty.').waitFor();
    await tom.getByRole('button', { name: /Account menu/ }).click();
    await tom.locator('#account-menu').getByText('Studio North', { exact: true }).click();
    await toms('Plans').click();
    await toms('handover.txt').waitFor();
    await tom.reload(); // The address alone leads to the same folder
    await toms('handover.txt').waitFor();
    await tom.getByRole('button', { name: 'Move handover.txt' }).click();
    await tom.getByRole('button', { name: 'Up', exact: true }).click();
    await tom.getByRole('dialog').getByRole('button', { name: 'Plans' }).waitFor();
    expect(await tom.getByRole('button', { name: 'Other spaces' }).count()).toBe(0); // Members take nothing away
    await tom.getByRole('button', { name: 'Cancel', exact: true }).click();
    await tom.getByRole('button', { name: 'Delete handover.txt' }).click();
    await tom.getByText('is in the trash').waitFor();
    await toms('Trash').click();
    await tom.getByRole('button', { name: 'Restore handover.txt' }).waitFor();
    expect(await tom.getByRole('button', { name: 'Empty trash' }).count()).toBe(0);

    // The question about one trash never empties another
    await page.goto(`${web.url}/settings/workspaces`);
    await button('New workspace').click();
    await page.getByLabel('Name', { exact: true }).fill('Second');
    await button('Create workspace').click();
    await page.getByRole('heading', { name: 'Second', level: 1 }).waitFor();
    const spaces = await server.storage.pool.query(`SELECT name, id FROM spaces WHERE kind <> 'personal'`);
    const trashOf = (name: string) => `/w/${spaces.rows.find((r) => r.name === name).id as string}/trash`;
    await page.goto(web.url + trashOf('Second'));
    await page.getByText('The trash is empty.').waitFor();
    const go = (address: string) =>
      page.evaluate((to) => {
        history.pushState(null, '', to); // Like Back and Forward: the page stays, only the address changes
        dispatchEvent(new PopStateEvent('popstate'));
      }, address);
    await go(trashOf('Studio North'));
    await button('Restore handover.txt').waitFor();
    await button('Empty trash').click();
    await page.getByLabel('Type DELETE to confirm').fill('DELETE');
    await go(trashOf('Second'));
    await page.getByText('The trash is empty.').waitFor();
    expect(await page.getByRole('dialog').count()).toBe(0);
    expect(await page.getByText('handover.txt').count()).toBe(0);

    // Removed while the page is open
    await page.goto(`${web.url}/settings/workspaces`);
    await link('Manage Studio North').click();
    await button('Remove Tom Okafor').click();
    await button('Remove').click();
    await page.getByText('Tom Okafor has no access any more.').waitFor();
    await tom.getByRole('button', { name: 'Restore handover.txt' }).click();
    await tom.getByText(/does not exist/).first().waitFor();
    await other.close();

    await openMenu('Administration');
    await link('Workspaces').click();
    await button('Edit Studio North').click();
    await page.getByLabel('Storage limit in GB').fill('2');
    await button('Save').click();
    await page.getByText('of 2.0 GB').first().waitFor();
    await shot('admin-workspaces');
    await page.goto(`${web.url}/files`);
  });

  it('goes on uploading while the person looks at other pages, and asks there about a taken name', async () => {
    await page.goto(`${web.url}/files`);
    await link('Projects').waitFor();
    // Nothing arrives before the page has been left
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    await page.route('**/api/v1/uploads/*?offset=*', async (route) => {
      await gate;
      await route.continue();
    });
    const big = crypto.randomBytes(12_000_000);
    await page.getByLabel('Choose files to upload').setInputFiles([localFile('moving.bin', big), localFile('Projects', 'a file named like the folder')]);
    await link('Trash').click();
    await page.getByRole('heading', { name: 'Trash', level: 1 }).waitFor();
    open();
    const question = page.getByRole('dialog', { name: 'This name is already used' });
    await question.waitFor();
    expect(await question.getByRole('button', { name: 'Replace' }).count()).toBe(0); // A file cannot replace a folder
    await shot('question-elsewhere');
    await question.getByRole('button', { name: 'Keep both' }).click();
    await page.getByRole('region', { name: 'Uploads' }).getByText('Uploaded').nth(1).waitFor();
    await page.unroute('**/api/v1/uploads/*?offset=*');
    await link('Files').click();
    await link('moving.bin').waitFor();
    await link('Projects (2)').waitFor();
    const { rows } = await server.storage.pool.query(`SELECT blob_hash FROM nodes n JOIN versions v ON v.id = n.version_id WHERE n.name = 'moving.bin'`);
    expect(rows[0].blob_hash).toBe(crypto.createHash('sha256').update(big).digest('hex'));
    await button('Clear').click();
  });

  it('stops when somebody else signs in in another tab', async () => {
    const second = await context.newPage();
    second.setDefaultTimeout(8000);
    await second.goto(`${web.url}/home`);
    await second.getByRole('button', { name: /Account menu/ }).click();
    await second.locator('#account-menu').getByText('Sign out', { exact: true }).click();
    await second.getByLabel('Username').fill('tom');
    await second.getByLabel('Password').fill(PASSWORD);
    await second.getByRole('button', { name: 'Sign in' }).click();
    await second.getByRole('heading', { name: 'Hello, Tom Okafor' }).waitFor();

    await button('New folder').click(); // This tab still shows Meera
    await page.getByLabel('Name', { exact: true }).fill('For Meera only');
    await button('Create').click();
    const warning = page.getByRole('dialog', { name: 'Another account is open' });
    await warning.waitFor();
    await shot('another-account');
    const { rows } = await server.storage.pool.query(`SELECT 1 FROM nodes WHERE name = 'For Meera only'`);
    expect(rows).toHaveLength(0);

    await second.getByRole('button', { name: /Account menu/ }).click();
    await second.locator('#account-menu').getByText('Sign out', { exact: true }).click();
    await second.getByLabel('Username').fill('meera');
    await second.getByLabel('Password').fill(PASSWORD);
    await second.getByRole('button', { name: 'Sign in' }).click();
    await second.getByRole('heading', { name: 'Hello, Meera Nair' }).waitFor();
    await second.close();
    await warning.getByRole('button', { name: 'Reload' }).click();
    await link('Projects').waitFor();
  });

  it('refuses a device that nobody knows', async () => {
    const start = await server.http().post('/api/v1/devices/login').send({ kind: 'linux', name: 'stranger' }).expect(201);
    await page.goto(`${web.url}/link?code=${start.body.userCode}`);
    await button('This was not me').click();
    await page.getByText('Nothing was connected.').waitFor();
    const poll = await server.http().post('/api/v1/devices/login/poll').send({ pollToken: start.body.pollToken }).expect(200);
    expect(poll.body.status).toBe('expired');
  });

  it('fits a phone, keeps the closed menu out of reach, and signs out', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const place of ['/home', '/files', '/trash', '/settings/devices', '/settings/workspaces', '/admin/people', '/admin/workspaces', '/settings/account']) {
      await page.goto(web.url + place);
      await page.getByRole('heading', { level: 1 }).waitFor({ state: 'attached' });
      await page.waitForLoadState('networkidle');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), place).toBe(true);
    }
    expect(await page.locator('#primary-sidebar').isVisible()).toBe(false);
    await page.goto(`${web.url}/files`);
    await link('Projects').waitFor();
    await shot('phone-files');
    await openMenu('Sign out');
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();
    await page.goto(`${web.url}/files`);
    await page.getByRole('heading', { name: 'Sign in' }).waitFor();
    expect(problems).toEqual([]);
  });
});
