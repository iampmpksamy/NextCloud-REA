import fs from 'node:fs';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, startServer, type TestServer } from '../helpers/test-server';
import { startWeb } from '../helpers/web';

describe('People and first steps in the browser', () => {
  let server: TestServer;
  let web: { url: string; close(): Promise<void> };
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  const problems: string[] = [];

  const shot = async (name: string) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const link = (name: string) => page.getByRole('link', { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const heading = (name: string) => page.getByRole('heading', { name, exact: true });
  const open = (address: string) => page.goto(web.url + address);
  const menu = () => page.locator('#account-menu');

  beforeAll(async () => {
    const port = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, '127.0.0.1', () => {
        const { port: free } = s.address() as AddressInfo;
        s.close(() => resolve(free));
      });
    });
    server = await startServer({ config: { webOrigin: `http://localhost:${port}`, sessionCookieSecure: false } });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port, 'localhost', port);
    browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
    context = await browser.newContext({ viewport: { width: 1366, height: 860 }, serviceWorkers: 'block' });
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
    expect(problems).toEqual([]);
  });

  it('leads through the setup, and continues where it was left', async () => {
    await open('/');
    await field('Setup code').fill(server.setupCode);
    await field('Your name').fill('Meera Nair');
    await field('Username').fill('meera');
    await page.getByLabel('Password').fill(PASSWORD);
    await button('Finish setup').click();
    await heading('Check this machine').waitFor();
    await button('Continue').click();
    await heading('Address and HTTPS').waitFor();
    expect(await button('Continue').isDisabled()).toBe(true);
    await link('Finish later').click();
    await link('Continue').click();
    await heading('Address and HTTPS').waitFor();
    await field('A tunnel, no open ports').check();
    await shot('setup-steps');
    await button('Continue').click();
    await heading('Storage').waitFor();
    await button('Continue').click();
    await heading('Finish').waitFor();
    await button('Finish').click();
    await heading('Hello, Meera Nair').waitFor();
    expect(await page.getByText('is not finished').count()).toBe(0);
  });

  it('adds people, finds and sorts them', async () => {
    await open('/admin/people');
    for (const [username, name] of [['tom', 'Tom Okafor'], ['lena', 'Lena Sato']] as const) {
      await button('Add person').click();
      await field('Username').fill(username);
      await field('Name').fill(name);
      await field('First password').fill('given by meera');
      await button('Add').click();
      await page.getByText(`${name} can sign in now.`).waitFor();
    }
    const shown = () => page.getByRole('list', { name: 'People' }).locator('strong').allInnerTexts();
    expect(await shown()).toEqual(['Lena Sato', 'Meera Nair', 'Tom Okafor']);
    await field('Sort by').selectOption('role');
    expect(await shown()).toEqual(['Meera Nair', 'Lena Sato', 'Tom Okafor']);
    await field('Role').selectOption('member');
    await field('Search people').fill('TOM');
    expect(await shown()).toEqual(['Tom Okafor']);
    await field('Search people').fill('');
    await field('Role').selectOption('');
    await shot('people-list');
  });

  it('adds another account, which chooses an own password, and switches between both', async () => {
    await button(/Account menu/).click();
    await menu().getByText('Add account').click();
    await heading('Add account').waitFor();
    await field('Username').fill('lena');
    await field('Password').fill('given by meera');
    await button('Sign in').click();
    await heading('Choose your password').waitFor();
    await field('New password').fill('given by meera');
    await button('Save and continue').click();
    await page.getByRole('alert').getByText('Choose another password').waitFor();
    await field('New password').fill(PASSWORD);
    await button('Save and continue').click();
    await heading('Hello, Lena Sato').waitFor();
    await open('/files');
    await page.getByLabel('Choose files to upload').setInputFiles({ name: 'lena.txt', mimeType: 'text/plain', buffer: Buffer.from('hers') });
    await link('lena.txt').waitFor();

    await button(/Account menu/).click();
    await menu().getByText('Meera Nair').waitFor();
    await shot('account-menu');
    await menu().getByRole('button', { name: /Meera Nair/ }).click();
    await heading('Hello, Meera Nair').waitFor();
    await open('/files');
    await heading('Files').waitFor().catch(() => undefined);
    expect(await page.getByText('lena.txt').count()).toBe(0);
  });

  it('never lets a page act for the other account, however late the answer comes', async () => {
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => (release = () => resolve()));
    await page.route('**/api/v1/auth/login', async (route) => {
      await held;
      await route.continue();
    });
    await open('/add-account');
    await field('Username').fill('lena');
    await field('Password').fill(PASSWORD);
    await button('Sign in').click();
    await link('Cancel').click();
    await heading('Hello, Meera Nair').waitFor();
    const answered = page.waitForResponse('**/api/v1/auth/login');
    release();
    await answered;
    await page.unroute('**/api/v1/auth/login');
    // The browser is Lena now, the page still shows Meera
    await link('Files').click();
    await heading('Another account is open').waitFor();
    const { rows } = await server.storage.pool.query(`SELECT COUNT(*) AS n FROM nodes WHERE name <> 'lena.txt'`);
    expect(Number(rows[0].n)).toBe(0);
    await button('Reload').click();
    await button(/Account menu, Lena Sato/).click();
    await menu().getByRole('button', { name: /Meera Nair/ }).click();
    await heading('Hello, Meera Nair').waitFor();
  });

  it('helps somebody who cannot sign in, and removes a person with the files given to another', async () => {
    await open('/admin/people');
    await link('Edit Tom Okafor').click();
    await button('Set a new password').click();
    await field('New password').fill('given once more');
    await button('Set password').click();
    await page.getByText('Tell Tom Okafor the new password.').waitFor();
    await field('Storage limit in GB').fill('5');
    await button('Save').click();
    await page.getByText('Saved.').waitFor();

    await open('/admin/people');
    await link('Edit Lena Sato').click();
    await button('Remove').click();
    await shot('remove-person');
    expect(await button('Remove person').isDisabled()).toBe(true);
    await field('Who receives them').selectOption('meera');
    await button('Remove person').click();
    await page.getByText('Lena Sato is removed.').waitFor();
    expect(await link('Edit Lena Sato').count()).toBe(0);
    await button(/Account menu/).click();
    await menu().getByText('Files of Lena Sato').click();
    await link('lena.txt').waitFor();
  });

  it('checks the connection and exports it without secrets', async () => {
    await open('/diagnostics');
    await button('Run checks').click();
    await button('Run checks').waitFor();
    await page.getByRole('cell', { name: 'Upload' }).waitFor();
    expect(await page.getByRole('cell', { name: 'Passed' }).count()).toBe(4);
    await shot('connection-check');
    const [file] = await Promise.all([page.waitForEvent('download'), button('Export').click()]);
    const text = fs.readFileSync(await file.path(), 'utf8');
    expect(JSON.parse(text).checks).toHaveLength(4);
    expect(text).not.toMatch(/meera|sid_|csrf|localhost/i);
    expect((await server.storage.pool.query(`SELECT 1 FROM uploads WHERE name = 'connection-check.tmp'`)).rowCount).toBe(0);

    await page.route('**/api/v1/files', (r) => r.fulfill({ status: 503, contentType: 'application/json', body: '{"code":"DATABASE_UNAVAILABLE","message":"meera"}' }));
    await button('Run checks').click();
    await page.getByRole('cell', { name: 'DATABASE_UNAVAILABLE' }).waitFor();
    await page.unroute('**/api/v1/files');
  });

  it('shows dates like the chosen region, and saves the own name', async () => {
    await open('/settings/appearance');
    await field('Dates and times').selectOption('en-US');
    const american = await page.getByText('Example:').innerText();
    await field('Dates and times').selectOption('en-GB');
    expect(await page.getByText('Example:').innerText()).not.toBe(american);
    await expect.poll(async () => (await server.storage.pool.query('SELECT region FROM preferences')).rows[0]?.region).toBe('en-GB');
    await page.reload();
    expect(await field('Dates and times').inputValue()).toBe('en-GB');
    await open('/settings/account');
    await field('Name').fill('Meera N.');
    await button('Save name').click();
    await page.getByText('Your name is saved.').waitFor();
    await button('Account menu, Meera N.').waitFor();
  });

  it('keeps what was typed when the session ends, and goes on by itself', async () => {
    const { rows } = await server.storage.pool.query(`SELECT id FROM users WHERE username = 'tom'`);
    await open(`/admin/people/${rows[0].id}`);
    await field('Name').fill('Tom O. from the workshop');
    await field('Storage limit in GB').fill('7');
    await server.storage.pool.query('DELETE FROM sessions');
    await button('Save').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Password').fill(PASSWORD);
    await dialog.getByRole('button', { name: 'Sign in again' }).click();
    await page.getByText('Saved.').waitFor(); // Without pressing Save again
    await heading('Tom O. from the workshop').waitFor();

    // Closed with Escape: nothing is lost either
    await field('Name').fill('Half finished');
    await server.storage.pool.query('DELETE FROM sessions');
    await button('Save').click();
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'detached' }).catch(() => undefined);
    expect(await field('Name').inputValue()).toBe('Half finished');
    await button('Save').click();
    await dialog.getByLabel('Password').fill(PASSWORD);
    await dialog.getByRole('button', { name: 'Sign in again' }).click();
    await heading('Half finished').waitFor();
  });

  it('finds entries in the audit log and exports them', async () => {
    await open('/admin/audit');
    await field('Action').selectOption({ label: 'Removed a person' });
    await button('Filter').click();
    await page.getByRole('listitem').getByText('lena: files given to meera').waitFor();
    await expect.poll(() => page.getByRole('main').getByRole('listitem').count()).toBe(1);
    await shot('audit-log');
    const [file] = await Promise.all([page.waitForEvent('download'), link('Export').click()]);
    expect(fs.readFileSync(await file.path(), 'utf8').trim().split('\r\n')).toHaveLength(2);
    await field('Person, target or address').fill('nobody at all');
    await button('Filter').click();
    await page.getByText('Nothing matches.').waitFor();
  });

  it('fits on a phone', async () => {
    await page.setViewportSize({ width: 360, height: 740 });
    const { rows } = await server.storage.pool.query(`SELECT id FROM users WHERE username = 'tom'`);
    for (const address of ['/admin/setup', '/admin/people', '/admin/audit', `/admin/people/${rows[0].id}`, '/diagnostics', '/add-account', '/settings/appearance', '/settings/account']) {
      await open(address);
      await page.locator('h1').waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth), address).toBeLessThanOrEqual(360);
    }
  });
});
