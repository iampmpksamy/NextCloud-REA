import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { call, put } from '../helpers/machine';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

describe('When something cannot be loaded or put back', () => {
  let server: TestServer;
  let web: TestWeb;
  let browser: Browser;
  let page: Page;
  let admin: Person;
  const shot = async (name: string) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const open = (address: string) => page.goto(web.url + address);

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    admin = await server.signIn('admin');
    await put(admin, 'plan.txt', 'a plan');
    browser = await chromium.launch();
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.setDefaultTimeout(8000);
    await open('/sign-in');
    await page.getByLabel('Username').fill('admin');
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { name: 'Hello, admin' }).waitFor();
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await server?.close();
  });

  beforeEach(() => web.release());

  it('Home says so for each part, and tries again', async () => {
    const back = web.fail(/^\/api\/v1\/(recent|admin\/backups|account$)/);
    await open('/home');
    await page.getByText('Your files could not be loaded.').waitFor();
    await page.getByText('The state of the backup could not be loaded.').waitFor();
    await page.getByText('These numbers could not be updated just now.').waitFor();
    expect(await page.getByText('Nothing here yet').count()).toBe(0);
    await shot('home-failed');
    back();
    await button('Try again').click();
    await page.getByRole('main').getByText('plan.txt').waitFor();
    await expect.poll(() => page.getByText('could not be').count()).toBe(1); // Only the backup, which is asked when the page opens
    await open('/home');
    await page.getByRole('main').getByText('plan.txt').waitFor();
    expect(await page.getByText('could not be').count()).toBe(0);
  });

  it('no list calls itself empty after an error', async () => {
    const lists: Array<[string, RegExp, string]> = [
      ['/trash', /\/trash/, 'The trash is empty.'],
      ['/files', /\/files/, 'This folder is empty'],
      ['/shared', /\/shares/, 'Nothing'],
      ['/admin/workspaces', /\/admin\/workspaces/, 'There are no workspaces.'],
      ['/admin/people', /\/admin\/users/, 'Nobody matches.'],
      ['/admin/audit', /\/admin\/audit/, 'Nothing matches.'],
      ['/settings/devices', /\/devices/, 'No devices to show.'],
      ['/settings/devices', /\/devices/, 'No other browser or device is signed in.'],
      ['/settings/security/passkeys', /\/passkeys/, 'No passkeys yet.'],
      ['/settings/release', /\/roadmap/, 'Nothing'],
      ['/settings/workspaces', /\/spaces/, 'You are in no workspace yet.']
    ];
    for (const [address, request, empty] of lists) {
      const back = web.fail(request);
      await open(address);
      await page.getByRole('main').getByText(/could not be loaded/).first().waitFor();
      expect(await page.getByRole('main').getByText(empty).count(), address).toBe(0);
      expect(await page.getByText('Loading…', { exact: true }).count(), address).toBe(0);
      if (address === '/trash') await shot('trash-failed');
      back();
    }
    const back = web.fail(/\/shares/);
    await open('/files');
    await button('Share plan.txt').click();
    await page.getByText('This could not be loaded. Close it and try again.').waitFor();
    expect(await page.getByText('Not shared with anybody yet.').count()).toBe(0);
    back();
    await open('/trash');
    await page.getByText('The trash is empty.').waitFor();
  });

  it('the trash asks for a folder when the old one is gone', async () => {
    const folder = async (name: string, parentId: string | null = null) => String((await call(admin, 'post', '/files/folders', { parentId, name }).expect(201)).body.id);
    const old = await folder('Old');
    const other = await folder('Other');
    const inside = await folder('Inside', other);
    const file = await put(admin, 'letter.txt', 'dear all', { parentId: old });
    await put(admin, 'letter.txt', 'another letter', { parentId: inside });
    for (const id of [file.id, old]) await call(admin, 'delete', `/files/${id}`).expect(204);
    await open('/trash');
    await button('Restore letter.txt').click();
    const dialog = page.getByRole('dialog', { name: 'Restore “letter.txt”' });
    await dialog.getByText('The folder it was in is not there any more. Choose another one. It was in “/Old”.').waitFor();
    await dialog.getByRole('button', { name: 'Other' }).click();
    await dialog.getByText('My files / Other').waitFor();
    await shot('restore-elsewhere');
    await dialog.getByRole('button', { name: 'Up' }).click();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await dialog.waitFor({ state: 'detached' });
    await button('Restore letter.txt').click(); // Nothing has happened to it
    await dialog.getByRole('button', { name: 'Other' }).click();
    await dialog.getByRole('button', { name: 'Inside' }).click();
    await dialog.getByText('My files / Other / Inside').waitFor();
    await dialog.getByRole('button', { name: 'Restore here' }).click();
    await page.getByText('“letter.txt” is restored to “My files / Other / Inside” as “letter (2).txt”.').waitFor();
    await expect.poll(() => button('Restore letter.txt').count()).toBe(0);
    await button('Restore Old').click(); // Its place is there, so nobody is asked
    await page.getByText('“Old” is restored.').waitFor();
  });

  it('Home tells when the database is older than the files', async () => {
    await server.storage.pool.query(`INSERT INTO leftovers (hash, stamp) SELECT 'x' || i, 's' FROM generate_series(1, 21) i`);
    await open('/home');
    await page.getByText('21 files on the disk are not known to the database.').waitFor();
    await shot('home-unknown-files');
    await server.storage.pool.query('DELETE FROM leftovers');
  });

  it('the setup says the truth about the backup', async () => {
    const steps = page.getByRole('list', { name: 'Steps' }).getByRole('listitem');
    const finish = async () => {
      await open('/admin/setup');
      await page.getByRole('heading', { name: 'Finish' }).waitFor();
    };
    await server.storage.pool.query(`INSERT INTO settings (key, value) VALUES ('setup', '{"done":["machine","address","storage"],"reach":"private"}') ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    await finish();
    await page.getByText('It stores only a small amount until its daily backup works.').waitFor();
    expect(await steps.filter({ hasText: 'Backup' }).innerText()).not.toContain('✓');
    expect(await page.getByRole('link', { name: 'Set up the backup' }).count()).toBe(1);
    // As after the first good night and its restore test
    const now = new Date().toISOString();
    for (const [key, value] of Object.entries({
      backup_schedule: { enabled: true, hour: 2, timeZone: 'UTC', since: now },
      backup_key: { current: { number: 1 } },
      backup_target: 'disk',
      restore_tested: { at: now, ok: true, text: null }
    })) await server.storage.pool.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [key, JSON.stringify(value)]);
    await server.storage.pool.query(`INSERT INTO backups (name, key_number, created_at, files, bytes, seconds, unreadable) VALUES ('one', 1, NOW() - INTERVAL '1 hour', 1, 1, 1, 0)`);
    await finish();
    await page.getByText('Your server is ready.', { exact: true }).waitFor();
    expect(await steps.filter({ hasText: 'Backup' }).innerText()).toContain('✓');
    expect(await page.getByRole('link', { name: 'Set up the backup' }).count()).toBe(0);
    await button('Back').click();
    await page.getByText('A daily backup works and was restored once as a test. There is no limit.').waitFor();
  });
});
