import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

const picture = (color: string) => sharp({ create: { width: 800, height: 600, channels: 3, background: color } }).jpeg().toBuffer();

describe('Grid, small pictures and favourites in the browser', () => {
  let server: TestServer;
  let web: TestWeb;
  let browser: Browser;
  let page: Page;
  const problems: string[] = [];
  const shot = async (name: string, on = page) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await on.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string | RegExp, on = page) => on.getByRole('button', { name, exact: typeof name === 'string' });
  const link = (name: string, on = page) => on.getByRole('link', { name, exact: true });
  const cards = (on = page) => on.getByRole('list', { name: 'Files and folders' }).getByRole('listitem');
  const names = (on = page) => cards(on).locator('.title').allInnerTexts();
  /** Really decoded by the browser, not only a place for it. */
  const shown = (name: string, on = page) =>
    cards(on).filter({ has: link(name, on) }).locator('img').evaluateAll((all) => all.map((i) => (i as HTMLImageElement).naturalWidth));
  const upload = async (files: Array<{ name: string; mimeType: string; buffer: Buffer }>) => {
    await page.getByLabel('Choose files to upload').setInputFiles(files);
    await page.getByText(`${files.length} of ${files.length}`).waitFor();
    await button('Clear').click();
  };
  const signIn = async (viewport = { width: 1440, height: 900 }): Promise<Page> => {
    const p = await (await browser.newContext({ viewport })).newPage();
    p.setDefaultTimeout(8000);
    p.on('console', (m) => {
      if (/Content Security Policy/i.test(m.text())) problems.push(m.text());
    });
    p.on('pageerror', (e) => problems.push(e.message));
    await p.goto(`${web.url}/files`);
    await p.getByLabel('Username').fill('tom');
    await p.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await button('Sign in', p).click();
    await button('New folder', p).waitFor();
    return p;
  };
  const jpg = async (name: string, color: string) => ({ name, mimeType: 'image/jpeg', buffer: await picture(color) });

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
    page = await signIn();
    await button('New folder').click();
    await page.getByLabel('Name', { exact: true }).fill('Projects');
    await button('Create').click();
    await link('Projects').waitFor();
    await upload([await jpg('beach.jpg', '#2a9d8f'), await jpg('Sunset with a very long name that does not fit.jpg', '#e76f51'), { name: 'broken.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('no picture') }, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') }]);
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await server?.close();
    expect(problems).toEqual([]);
  });

  it('shows the same order as the list, with pictures, and icons where there is none', async () => {
    await link('notes.txt').waitFor();
    const order = await page.locator('tbody .name').allInnerTexts();
    expect(order).toHaveLength(5);
    await button('Grid').click();
    await cards().first().waitFor();
    expect(await names()).toEqual(order);
    await expect.poll(() => shown('beach.jpg')).toEqual([512]);
    await expect.poll(() => shown('broken.jpg')).toEqual([]);
    expect(await shown('notes.txt')).toEqual([]);
    await shot('grid');
    // Kept for the account, not for the browser
    const other = await signIn();
    await cards(other).first().waitFor();
    await other.context().close();
  });

  it('keeps the selection between grid and list, and offers everything for one item', async () => {
    const tick = (name: string) => page.getByRole('checkbox', { name: `Select ${name}`, exact: true });
    await tick('beach.jpg').check();
    await tick('notes.txt').click({ modifiers: ['Shift'] });
    await page.getByText('3 selected', { exact: true }).first().waitFor();
    expect(await button('Rename').count()).toBe(0);
    await button('List').click();
    expect(await tick('broken.jpg').isChecked()).toBe(true);
    await button('Grid').click();
    await cards().first().waitFor();
    await page.keyboard.press('Escape');
    await tick('notes.txt').focus();
    await page.keyboard.press('Space');
    await shot('grid-selected');
    await button('Rename').click();
    await page.getByLabel('Name', { exact: true }).fill('minutes.txt');
    await page.getByRole('dialog').getByRole('button', { name: 'Rename' }).click();
    await link('minutes.txt').waitFor();
    await button('Clear selection').click();
    await button('Details of beach.jpg').click();
    await page.getByRole('complementary', { name: 'Details' }).waitFor();
    await shot('grid-details');
    await button('Close details').click();
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Details of beach.jpg');
    await link('beach.jpg').click();
    await page.getByRole('dialog', { name: 'File beach.jpg' }).waitFor();
    await page.keyboard.press('Escape');
  });

  it('shows the new picture after the content was replaced', async () => {
    const before = await cards().filter({ has: link('beach.jpg') }).locator('img').getAttribute('src');
    await page.getByLabel('Choose files to upload').setInputFiles([await jpg('beach.jpg', '#264653')]);
    await button('Replace').click();
    await expect.poll(() => cards().filter({ has: link('beach.jpg') }).locator('img').getAttribute('src')).not.toBe(before);
    await expect.poll(() => shown('beach.jpg')).toEqual([512]);
    await button('Clear').click();
  });

  it('marks favourites with a star and finds them on their page', async () => {
    const star = (name: string) => button(`Favourite ${name}`);
    await star('beach.jpg').click();
    await star('Projects').focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => star('Projects').getAttribute('aria-pressed')).toBe('true');
    await link('Favourites').click();
    const rows = page.getByRole('list', { name: 'Favourites' }).getByRole('listitem');
    await expect.poll(() => rows.locator('strong').allInnerTexts()).toEqual(['Projects', 'beach.jpg']);
    await shot('favourites');
    await star('Projects').click();
    await expect.poll(() => star('Projects').getAttribute('aria-pressed')).toBe('false');
    await link('beach.jpg').click();
    await page.getByRole('dialog', { name: 'File beach.jpg' }).waitFor();
    await page.keyboard.press('Escape');
    await link('Favourites').click();
    await expect.poll(() => rows.count()).toBe(1);
    await star('beach.jpg').click();
    await page.getByRole('searchbox').fill('beach');
    await page.keyboard.press('Enter');
    await page.getByRole('list', { name: 'Results' }).waitFor();
    expect(await star('beach.jpg').getAttribute('aria-pressed')).toBe('false');
    await link('Favourites').click();
    await page.getByText('Nothing here yet').waitFor();
  });

  it('loads only the pictures that are in sight, and fits on a phone', async () => {
    await server.storage.pool.query(
      `WITH one AS (SELECT n.*, v.blob_hash, v.size, v.mime_type FROM nodes n JOIN versions v ON v.id = n.version_id WHERE n.name = 'beach.jpg'),
         made AS (INSERT INTO nodes (id, space_id, name, name_key, kind, version_id, revision) SELECT md5('n' || i)::uuid, space_id, 'p' || i || '.jpg', 'p' || i || '.jpg', 'file', md5('v' || i)::uuid, 1 FROM one, generate_series(1, 2000) i)
       INSERT INTO versions (id, node_id, blob_hash, size, mime_type) SELECT md5('v' || i)::uuid, md5('n' || i)::uuid, blob_hash, size, mime_type FROM one, generate_series(1, 2000) i`
    );
    await server.storage.pool.query('UPDATE spaces s SET used_bytes = (SELECT COALESCE(SUM(v.size), 0) FROM versions v JOIN nodes n ON n.id = v.node_id WHERE n.space_id = s.id)');
    const phone = await signIn({ width: 390, height: 844 });
    let asked = 0;
    phone.on('request', (r) => void (asked += /\/preview/.test(r.url()) ? 1 : 0));
    const from = Date.now();
    await phone.reload();
    await cards(phone).first().waitFor();
    await expect.poll(() => shown('beach.jpg', phone), { timeout: 5000 }).toEqual([512]);
    expect(Date.now() - from).toBeLessThan(6000);
    expect(await cards(phone).count()).toBe(2005);
    expect(asked).toBeLessThan(150);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot('grid-phone', phone);
    await phone.context().close();
  });

  it('opens an item by a click on its picture', async () => {
    await link('Files').click();
    await cards().filter({ has: link('beach.jpg') }).locator('app-thumb').click({ force: true });
    await page.getByRole('dialog', { name: 'File beach.jpg' }).waitFor();
    await page.keyboard.press('Escape');
  });

  it('goes back to the list, where the names stay readable at every width', async () => {
    await button('List').click();
    await page.getByRole('table').waitFor();
    for (const details of [false, true]) {
      if (details) await button('Details of beach.jpg').click();
      for (const width of [1440, 1280, 1100, 1024, 900, 768, 700, 640, 600, 390, 320]) {
        await page.setViewportSize({ width, height: 900 });
        const room = await page.locator('tbody .name').first().evaluate((e) => e.clientWidth);
        expect([width, details, room >= 170, room]).toEqual([width, details, true, room]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      }
      await page.setViewportSize({ width: 768, height: 900 });
      await shot(`list-768-${details}`);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await button('Close details').click();
    await shot('list-with-stars');
  });
});
