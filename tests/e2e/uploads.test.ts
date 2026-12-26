import crypto from 'node:crypto';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PASSWORD, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

const sha = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex');
const PIECE = 8 * 1024 * 1024;

describe('Uploads in the browser', () => {
  let server: TestServer;
  let web: TestWeb;
  let browser: Browser;
  let page: Page;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-up-'));
  const local = (name: string, data: Buffer) => {
    const file = path.join(tmp, name);
    fs.writeFileSync(file, data);
    return file;
  };
  const shot = async (name: string) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const panel = () => page.getByRole('region', { name: 'Uploads' });
  const choose = (...files: string[]) => page.getByLabel('Choose files to upload').setInputFiles(files);
  const stored = async (name: string) => (await server.storage.pool.query(`SELECT v.blob_hash AS hash FROM nodes n JOIN versions v ON v.id = n.version_id WHERE n.name = $1`, [name])).rows.map((r) => r.hash as string);
  const arrived = async (name: string) => Number((await server.storage.pool.query('SELECT received FROM uploads WHERE name = $1 AND result IS NULL', [name])).rows[0]?.received ?? -1);
  const sent: Array<{ name: string; offset: number }> = [];

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    browser = await chromium.launch();
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.setDefaultTimeout(8000);
    page.on('dialog', (d) => void d.accept()); // "Leave the page?"
    page.on('request', (r) => {
      const m = /offset=(\d+)/.exec(r.url());
      if (m && r.method() === 'PUT') sent.push({ name: r.url(), offset: Number(m[1]) });
    });
    await page.goto(`${web.url}/sign-in`);
    await page.getByLabel('Username').fill('tom');
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { name: 'Hello, tom' }).waitFor();
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await server?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  beforeEach(async () => {
    web.release(); // Whatever a failed test has left
    sent.length = 0;
    await page.goto(`${web.url}/files`);
    await button('New folder').waitFor();
  });

  it('can be paused, and go on where they stopped', async () => {
    const data = crypto.randomBytes(3 * PIECE + 17);
    const go = web.hold(new RegExp(`offset=${2 * PIECE}`));
    await choose(local('film.bin', data));
    await expect.poll(() => arrived('film.bin')).toBe(2 * PIECE);
    await panel().getByText('16.8 MB of 25 MB').or(panel().getByText('17 MB of 25 MB')).waitFor();
    await button('Pause film.bin').click();
    await panel().getByText('Paused at 66%').waitFor();
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Continue film.bin');
    await expect.poll(() => panel().getByRole('status').innerText()).toBe('Uploads are paused.');
    await shot('upload-paused');
    go();
    await page.waitForTimeout(300);
    expect(await stored('film.bin')).toEqual([]);
    await button('Continue film.bin').click();
    await panel().getByText('Uploaded', { exact: true }).waitFor();
    expect(await stored('film.bin')).toEqual([sha(data)]);
    expect(sent.map((s) => s.offset).filter((o) => o < 2 * PIECE)).toEqual([0, PIECE]); // Nothing twice
    await button('Clear').click();
  });

  it('can be tried again after an error, without sending everything', async () => {
    const data = crypto.randomBytes(2 * PIECE + 5);
    const back = web.fail(/\/uploads\/[^/]+\/complete/, 507);
    await choose(local('report.bin', data), local('second.txt', Buffer.from('second')));
    await expect.poll(() => button(/^Try again/).count()).toBe(2);
    await panel().getByText('Something went wrong.').first().waitFor();
    back();
    await expect.poll(() => panel().getByRole('status').innerText()).toContain('2 failed.');
    await shot('upload-failed');
    sent.length = 0;
    await button('Try all again').click();
    await expect.poll(() => panel().getByText('Uploaded', { exact: true }).count()).toBe(2);
    expect(await stored('report.bin')).toEqual([sha(data)]);
    expect(sent).toEqual([]); // All bytes were there
    await panel().getByRole('link', { name: 'Show the folder of report.bin' }).waitFor();
    await button('Make the uploads small').click();
    await expect.poll(() => panel().getByText('report.bin').count()).toBe(0);
    await button('Show the uploads').click();
    await button('Clear').click();
    await panel().waitFor({ state: 'detached' });
  });

  it('wait while the server is away, instead of failing one after the other', async () => {
    const back = web.fail(/\/(uploads|health)/, 502);
    const files = Array.from({ length: 12 }, (_, i) => local(`many ${i}.txt`, Buffer.from(`number ${i}`)));
    await choose(...files);
    await panel().getByText('The server cannot be reached. The uploads go on when it is back.').waitFor({ timeout: 45_000 });
    expect(await button(/^Try again/).count()).toBe(0);
    await shot('upload-away');
    back();
    await panel().getByText('12 of 12').waitFor({ timeout: 45_000 });
    await expect.poll(() => panel().getByText('Uploaded', { exact: true }).count()).toBe(12);
    expect((await server.storage.pool.query(`SELECT 1 FROM nodes WHERE name LIKE 'many %'`)).rowCount).toBe(12);
    await button('Clear').click();
  }, 100_000);

  it('never store a mixture when the file is changed during a pause', async () => {
    const [old, now] = [crypto.randomBytes(3 * PIECE), crypto.randomBytes(3 * PIECE)];
    const file = local('changing.bin', old);
    const date = new Date('2026-01-02T03:04:05Z');
    fs.utimesSync(file, date, date);
    web.hold(new RegExp(`offset=${2 * PIECE}`));
    await choose(file);
    await expect.poll(() => arrived('changing.bin')).toBe(2 * PIECE);
    await button('Pause changing.bin').click();
    fs.writeFileSync(file, now);
    fs.utimesSync(file, date, date); // So that the browser does not notice
    web.release();
    await button('Continue changing.bin').click();
    await panel().getByText('The file was damaged on the way, or changed on your device meanwhile. Send it again.').waitFor();
    expect(await stored('changing.bin')).toEqual([]);
    await button('Try again: changing.bin').click();
    await panel().getByText('Uploaded', { exact: true }).waitFor();
    expect(await stored('changing.bin')).toEqual([sha(now)]);
    await button('Clear').click();
  });

  it('go on after a reload with the same file, and with no other', async () => {
    const data = crypto.randomBytes(3 * PIECE);
    const film = local('holiday.bin', data);
    web.hold(new RegExp(`offset=${2 * PIECE}`));
    await choose(film);
    await expect.poll(() => arrived('holiday.bin')).toBe(2 * PIECE);
    await page.reload();
    await panel().getByText('Not finished').waitFor();
    await panel().getByText(/66% of 25 MB arrived, for “My files”/).waitFor();
    await shot('upload-unfinished');
    const again = page.getByLabel('File to go on with holiday.bin');
    await again.setInputFiles(local('other.bin', Buffer.from('other')));
    await panel().getByText('This is “other.bin”. Choose “holiday.bin”.').waitFor();
    const changed = path.join(tmp, 'changed');
    fs.mkdirSync(changed);
    fs.writeFileSync(path.join(changed, 'holiday.bin'), crypto.randomBytes(3 * PIECE));
    fs.utimesSync(path.join(changed, 'holiday.bin'), new Date(), new Date(Date.now() - 86_400_000));
    await again.setInputFiles(path.join(changed, 'holiday.bin'));
    await panel().getByText('“holiday.bin” was changed since. Upload it as a new file.').waitFor();
    sent.length = 0;
    web.release();
    await again.setInputFiles(film);
    await panel().getByText('Uploaded', { exact: true }).waitFor();
    expect(sent.filter((s) => s.offset < 2 * PIECE)).toEqual([]);
    expect(await stored('holiday.bin')).toEqual([sha(data)]);
    await page.getByRole('link', { name: 'holiday.bin', exact: true }).waitFor(); // The list knows it too
    expect(await panel().getByText('Not finished').count()).toBe(0);
    await button('Clear').click();
  });

  it('go on by themselves when the same file is chosen again, end for good when given up, and can wait', async () => {
    const data = crypto.randomBytes(2 * PIECE);
    const file = local('again.bin', data);
    web.hold(new RegExp(`offset=${PIECE}`));
    await choose(file);
    await expect.poll(() => arrived('again.bin')).toBe(PIECE);
    await page.reload();
    await panel().getByText('Not finished').waitFor();
    sent.length = 0;
    web.release();
    await choose(file);
    await panel().getByText('Uploaded', { exact: true }).waitFor();
    // Something of the old page may still have arrived. In any case not from the beginning.
    expect(sent.filter((s) => s.offset < PIECE)).toEqual([]);
    expect(await stored('again.bin')).toEqual([sha(data)]);

    // The same file in two folders: the one that was clicked counts
    const twice = local('twice.bin', crypto.randomBytes(2 * PIECE));
    await button('New folder').click();
    await page.getByLabel('Name', { exact: true }).fill('Sub');
    await button('Create').click();
    web.hold(new RegExp(`offset=${PIECE}`));
    for (const place of ['top', 'Sub']) {
      if (place === 'Sub') await page.getByRole('link', { name: 'Sub', exact: true }).click();
      await page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name: place === 'top' ? 'Files' : 'Sub' }).waitFor();
      await choose(twice);
      await expect.poll(async () => (await server.storage.pool.query(`SELECT 1 FROM uploads WHERE name = 'twice.bin' AND received = $1`, [PIECE])).rowCount).toBe(place === 'top' ? 1 : 2);
      await page.reload();
      await panel().getByText('Not finished').waitFor();
    }
    web.release();
    const row = panel().locator('.transfer').filter({ hasText: 'for “My files”' });
    await row.getByLabel('File to go on with twice.bin').setInputFiles(twice);
    await panel().getByText('Uploaded', { exact: true }).waitFor();
    expect((await server.storage.pool.query(`SELECT parent_id FROM nodes WHERE name = 'twice.bin'`)).rows).toEqual([{ parent_id: null }]);
    // The other one was finished elsewhere, and the file deleted: the list of this page is old
    await server.storage.pool.query(`UPDATE uploads SET result = '{}' WHERE name = 'twice.bin' AND result IS NULL`);
    await page.getByLabel('File to go on with twice.bin').setInputFiles(twice);
    await expect.poll(() => panel().getByText('Uploaded', { exact: true }).count()).toBe(2);
    expect(await stored('twice.bin')).toHaveLength(2);
    await button('Clear').click();
    await page.goto(`${web.url}/files`);

    for (const [name, end] of [['given up.bin', 'give up'], ['later.bin', 'later']] as const) {
      web.hold(new RegExp(`offset=${PIECE}`));
      await choose(local(name, crypto.randomBytes(2 * PIECE)));
      await expect.poll(() => arrived(name)).toBe(PIECE);
      await page.reload();
      await panel().getByText(name).waitFor();
      if (end === 'give up') await button(`Give up ${name}`).click();
      else await button('Not now').click();
      await panel().waitFor({ state: 'detached' });
      await page.reload();
      await button('New folder').waitFor();
      await page.waitForLoadState('networkidle');
      expect(await panel().count()).toBe(0);
      expect(await arrived(name)).toBe(end === 'give up' ? -1 : PIECE);
      web.release();
    }
  });

  it('leave nothing on the server when a paused one is cancelled, and tell how long it takes', async () => {
    const slow = web.slow(/\/uploads\/[^/]+\?offset=/, 1200);
    await choose(local('slow.bin', crypto.randomBytes(8 * PIECE)));
    await panel().getByText(/about \d+ seconds left/).waitFor({ timeout: 15_000 });
    await shot('upload-running');
    await page.setViewportSize({ width: 360, height: 740 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await page.setViewportSize({ width: 1280, height: 800 });
    await button('Pause slow.bin').click();
    await panel().getByText(/Paused at/).waitFor();
    slow();
    const id = (await server.storage.pool.query(`SELECT id FROM uploads WHERE name = 'slow.bin'`)).rows[0].id as string;
    await button('Cancel slow.bin').click();
    await expect.poll(() => arrived('slow.bin')).toBe(-1);
    await expect.poll(async () => (await fs.promises.readdir(path.join(server.storage.dataDir, 'uploads'))).includes(id)).toBe(false);
  }, 40_000);
});
