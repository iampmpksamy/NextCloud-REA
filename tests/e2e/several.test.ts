import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

/** A real picture, made here. */
function png(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    sum.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const line = Buffer.concat([Buffer.from([0]), ...Array.from({ length: width }, (_, x) => Buffer.from([20, 90 + (x % 120), 190]))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array<Buffer>(height).fill(line)))), chunk('IEND', Buffer.alloc(0))]);
}

describe('Several files, search and the viewer in the browser', () => {
  let server: TestServer;
  let web: TestWeb;
  let browser: Browser;
  let page: Page;
  const problems: string[] = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-several-'));
  const local = (name: string, content: string | Buffer) => {
    const file = path.join(tmp, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };
  const shot = async (name: string, on = page) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await on.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string | RegExp, on = page) => on.getByRole('button', { name, exact: typeof name === 'string' });
  const link = (name: string, on = page) => on.getByRole('link', { name, exact: true });
  const tick = (name: string, on = page) => on.getByRole('checkbox', { name, exact: true });
  const crumb = (name: string) => page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name, exact: true }).click();
  const newFolder = async (name: string) => {
    await button('New folder').click();
    await page.getByLabel('Name', { exact: true }).fill(name);
    await button('Create').click();
    await link(name).waitFor();
  };
  const signIn = async (username: string, to = browser): Promise<Page> => {
    const p = await (await to.newContext({ viewport: { width: 1366, height: 820 } })).newPage();
    p.setDefaultTimeout(8000);
    p.on('console', (m) => {
      if (/Content Security Policy/i.test(m.text())) problems.push(m.text());
    });
    p.on('pageerror', (e) => problems.push(e.message));
    await p.goto(`${web.url}/files`);
    await p.getByLabel('Username').fill(username);
    await p.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await button('Sign in', p).click();
    await button('New folder', p).waitFor();
    return p;
  };
  const unpacked = async (on: Page, click: () => Promise<void>) => {
    const [d] = await Promise.all([on.waitForEvent('download'), click()]);
    const list = execFileSync('unzip', ['-Z1', await d.path()]).toString().trim().split('\n').sort();
    return { name: d.suggestedFilename(), list };
  };
  const fits = (on = page) => on.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
    page = await signIn('tom');
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await server?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    expect(problems).toEqual([]);
  });

  it('uploads a whole folder, and goes on in one that is there', async () => {
    local('trip/day 1/a.txt', 'a');
    local('trip/day 1/b.txt', 'b');
    local('trip/day 2/c.txt', 'c');
    await page.getByLabel('Choose a folder to upload').setInputFiles(path.join(tmp, 'trip'));
    await page.getByText('3 of 3').waitFor();
    await link('trip').click();
    await link('day 1').click();
    await link('b.txt').waitFor();
    await crumb('Files');

    local('trip/day 1/a.txt', 'a, changed');
    local('trip/day 1/b.txt', 'b, changed');
    local('trip/new.txt', 'new');
    await button('Clear').click();
    await page.getByLabel('Choose a folder to upload').setInputFiles(path.join(tmp, 'trip'));
    await page.getByRole('dialog', { name: 'This name is already used' }).waitFor();
    await page.getByLabel('Do the same for all others that are already there').check();
    await shot('taken-for-all');
    await button('Replace').click();
    await page.getByText('4 of 4').waitFor();
    const { rows } = await server.storage.pool.query(`SELECT n.name, v.size::int FROM nodes n LEFT JOIN versions v ON v.id = n.version_id WHERE n.trashed_at IS NULL ORDER BY n.name`);
    expect(rows).toEqual([
      { name: 'a.txt', size: 10 }, { name: 'b.txt', size: 10 }, { name: 'c.txt', size: 1 }, { name: 'day 1', size: null }, { name: 'day 2', size: null }, { name: 'new.txt', size: 3 }, { name: 'trip', size: null }
    ]);
    await button('Clear').click();
  });

  it('takes folders that are dropped, also empty ones', async () => {
    local('dropped/inside/x.txt', 'x');
    fs.mkdirSync(path.join(tmp, 'dropped/empty/deeper'), { recursive: true });
    const cdp = await page.context().newCDPSession(page);
    const data = { items: [], files: [path.join(tmp, 'dropped'), local('single.txt', 'one')], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', { type, x: 700, y: 400, data });
    await link('single.txt').waitFor();
    await link('dropped').click();
    await link('inside').waitFor();
    await link('empty').click();
    await link('deeper').waitFor();
    await crumb('Files');
    await button('Clear').click();
  });

  it('selects with the mouse and the keyboard, and Escape lets go', async () => {
    await tick('Select dropped').check();
    await tick('Select single.txt').click({ modifiers: ['Shift'] });
    await page.getByText('3 items selected').waitFor({ state: 'attached' });
    await shot('selection');
    expect(await fits()).toBe(true);
    await page.keyboard.press('Escape');
    expect(await page.getByRole('toolbar').count()).toBe(0);
    await tick('Select all').focus();
    await page.keyboard.press('Space');
    await page.getByText('3 selected', { exact: true }).waitFor();
    await button('Clear selection').click();
  });

  it('copies and moves several, and asks before anything is replaced', async () => {
    await newFolder('Archive');
    for (const n of ['Select single.txt', 'Select trip']) await tick(n).check();
    await button('Move or copy').click();
    await button('Copy').click();
    await button('Archive').click();
    await page.getByText('To: My files / Archive').waitFor();
    await shot('copy-dialog');
    await button('Copy here').click();
    await page.getByText('2 items copied to “Archive”.').waitFor();
    await link('trip').waitFor();

    for (const n of ['Select single.txt', 'Select dropped']) await tick(n).check();
    await button('Move or copy').click();
    await button('Archive').click();
    // While it runs, the box can be neither closed nor pointed at another place
    const answer = web.hold(/files\/batch/);
    await button('Move here').click();
    await page.getByText('Working…').waitFor();
    for (const n of ['Cancel', 'Up', 'Copy']) expect(await button(n).isDisabled(), n).toBe(true);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.getByText('Working…').waitFor();
    answer();
    await page.getByText('“single.txt” is already there.').waitFor();
    await shot('move-taken');
    await button('Keep both').click();
    await page.getByText('2 items moved to “Archive”.').waitFor();
    await link('single.txt').waitFor({ state: 'detached' });
    await link('Archive').click();
    for (const n of ['dropped', 'single.txt', 'single (2).txt', 'trip']) await link(n).waitFor();
  });

  it('downloads a folder, or a selection, as one ZIP file', async () => {
    const folder = await unpacked(page, () => button('Download trip').click());
    expect(folder).toEqual({ name: 'trip.zip', list: ['trip/', 'trip/day 1/', 'trip/day 1/a.txt', 'trip/day 1/b.txt', 'trip/day 2/', 'trip/day 2/c.txt', 'trip/new.txt'] });
    for (const n of ['Select single.txt', 'Select single (2).txt']) await tick(n).check();
    expect(await unpacked(page, () => page.getByRole('toolbar').getByRole('button', { name: 'Download' }).click())).toEqual({ name: 'Files.zip', list: ['single (2).txt', 'single.txt'] });
    await button('Delete').click();
    await page.getByText('2 items are in the trash.').waitFor();
    await crumb('Files');
  });

  it('shows pictures and text, goes from one to the next, and never runs what is inside', async () => {
    await newFolder('Show');
    await link('Show').click();
    await page.getByLabel('Choose files to upload').setInputFiles([
      local('1 picture.png', png(640, 400)), local('2 page.html', '<script>document.title = "taken over"</script><b>bold</b>'), local('3 drawing.svg', '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="90"><script>document.title = "taken over"</script><circle cx="45" cy="45" r="40"/></svg>'),
      local('4 broken.jpg', 'no picture'), local('5 data.bin', Buffer.alloc(20)), local('6 empty.txt', '')
    ]);
    await page.getByText('6 of 6').waitFor();
    await button('Clear').click();
    await link('1 picture.png').click();
    const viewer = page.getByRole('dialog');
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>('dialog img')?.naturalWidth === 640);
    await shot('viewer-picture');
    expect(page.url()).toContain('open=');
    await page.keyboard.press('ArrowRight');
    await viewer.getByText('<b>bold</b>').waitFor();
    await shot('viewer-text');
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>('dialog img')?.naturalWidth === 90);
    await page.keyboard.press('ArrowRight');
    await viewer.getByText('Your browser cannot show this file.').waitFor();
    await page.keyboard.press('ArrowRight');
    await viewer.getByText('This kind of file cannot be shown here.').waitFor();
    await viewer.getByRole('link', { name: 'Download' }).waitFor();
    await page.keyboard.press('ArrowRight');
    await viewer.getByText('6 of 6').waitFor();
    await button('Next file').click();
    await viewer.getByText('1 of 6').waitFor();
    expect(await page.title()).not.toBe('taken over');
    // Can be opened again from its address, and Escape goes back to the list
    await page.reload();
    await viewer.getByText('1 of 6').waitFor();
    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'detached' });
    await page.waitForURL((u) => !u.search.includes('open='));
    await page.setViewportSize({ width: 375, height: 700 });
    expect(await fits()).toBe(true);
    await page.locator('#primary-sidebar').waitFor({ state: 'hidden' });
    await link('1 picture.png').scrollIntoViewIfNeeded().catch(() => undefined);
    await shot('files-phone');
    await link('1 picture.png').click();
    await viewer.getByText('1 picture.png').first().waitFor();
    await shot('viewer-phone');
    await page.goBack();
    await viewer.waitFor({ state: 'detached' });
    await page.setViewportSize({ width: 1366, height: 820 });
  });

  it('finds by name, with filters that stand in the address', async () => {
    await page.getByRole('searchbox', { name: 'Search files' }).fill('txt');
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { name: 'Results for “txt”' }).waitFor();
    await page.getByRole('listitem').first().waitFor();
    await page.getByRole('searchbox', { name: 'Search files' }).fill('picture');
    await page.keyboard.press('Enter');
    await page.getByText('One item you can open').waitFor();
    await page.getByLabel('Type').selectOption('Pictures');
    await page.waitForURL(/type=image/);
    await link('1 picture.png').waitFor();
    await shot('search');
    await page.reload();
    await link('1 picture.png').click();
    await page.waitForFunction(() => document.querySelector<HTMLImageElement>('dialog img')?.naturalWidth === 640);
    await page.keyboard.press('Escape');
    await page.getByRole('navigation', { name: 'Folder path' }).getByRole('link', { name: 'Show' }).waitFor();
    await page.goto(`${web.url}/search?q=nowhere`);
    await page.getByText('Nothing was found in the names, or in texts, PDF and Office files.').waitFor();
    // As the worker does it
    await server.storage.pool.query(`UPDATE texts SET read_at = NOW(), words = array_to_tsvector(ARRAY['nowhere', 'else']) WHERE hash = (SELECT v.blob_hash FROM nodes n JOIN versions v ON v.id = n.version_id WHERE n.name = 'new.txt' LIMIT 1)`);
    await page.reload();
    await page.getByRole('list', { name: 'Results' }).getByText('In the text.').first().waitFor();
    await page.getByText('New files are still being read').waitFor();
    await shot('search-inside');
    await page.setViewportSize({ width: 375, height: 700 });
    expect(await fits()).toBe(true);
    await shot('search-phone');
    await page.setViewportSize({ width: 1366, height: 820 });
  });

  it('lets somebody take a copy of what was shared for viewing', async () => {
    const send = (url: string, body: object) => page.evaluate(async ([u, b]) => {
      const { csrfToken } = await (await fetch('/api/v1/auth/session')).json();
      const res = await fetch(`/api/v1${u}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken }, body: b });
      return res.json();
    }, [url, JSON.stringify(body)] as const);
    const id = async (sql: string) => String((await server.storage.pool.query(sql)).rows[0].id);
    const show = await id(`SELECT id FROM nodes WHERE name = 'Show'`);
    await send('/shares', { kind: 'person', itemId: show, userId: await id(`SELECT id FROM users WHERE username = 'lena'`), rights: 'view' });
    const lena = await signIn('lena');
    await lena.goto(`${web.url}/shared/${show}`);
    await tick('Select 1 picture.png', lena).check();
    expect(await button('Delete', lena).count()).toBe(0);
    await button('Copy', lena).click();
    await button('My files', lena).click();
    await button('Copy here', lena).click();
    await lena.getByText('1 item copied to “My files”.').waitFor();
    await lena.goto(`${web.url}/files`);
    await link('1 picture.png', lena).waitFor();

    const { token } = (await send('/shares', { kind: 'link', itemId: show, expiresAt: new Date(Date.now() + 86_400_000).toISOString() })) as { token: string };
    const guest = await (await browser.newContext({ viewport: { width: 1366, height: 820 } })).newPage();
    guest.setDefaultTimeout(8000);
    guest.on('console', (m) => /Content Security Policy/i.test(m.text()) && problems.push(m.text()));
    await guest.goto(`${web.url}/s/${token}`);
    await link('Download this folder', guest).waitFor();
    await shot('public-folder', guest);
    await button('1 picture.png', guest).click();
    await guest.waitForFunction(() => document.querySelector<HTMLImageElement>('dialog img')?.naturalWidth === 640);
    await guest.keyboard.press('Escape');
    expect((await unpacked(guest, () => link('Download this folder', guest).click())).list).toContain('Show/1 picture.png');
  });
});
