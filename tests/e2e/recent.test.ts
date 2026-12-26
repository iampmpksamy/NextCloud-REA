import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, put } from '../helpers/machine';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

describe('Recent files, details and the trash in the browser', () => {
  let server: TestServer;
  let web: TestWeb;
  let browser: Browser;
  let page: Page;
  let tom: Person;
  let lena: Person;
  let team: string;
  let plans: string;
  const shot = async (name: string) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const recent = () => page.getByRole('list', { name: 'Recent files' }).getByRole('listitem');
  const folder = async (p: Person, name: string, more: object = {}) => String((await call(p, 'post', '/files/folders', { parentId: null, name, ...more }).expect(201)).body.id);

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    [tom, lena] = [await server.signIn('tom'), await server.signIn('lena')];
    team = String((await call(lena, 'post', '/workspaces', { name: 'Team', kind: 'business' }).expect(201)).body.id);
    await call(lena, 'post', `/workspaces/${team}/members`, { username: 'tom', role: 'member' }).expect(201);
    plans = await folder(lena, 'Plans', { spaceId: team });
    await put(lena, 'agenda.txt', 'one, two, three', { parentId: plans });
    const letter = await put(lena, 'letter.bin', 'dear tom');
    await call(lena, 'post', '/shares', { kind: 'person', itemId: letter.id, userId: tom.id, rights: 'view' }).expect(201);
    await put(tom, 'mine.txt', 'mine');
    browser = await chromium.launch();
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.setDefaultTimeout(8000);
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
  });

  it('Home leads back to what was changed or shared last', async () => {
    await recent().nth(2).waitFor();
    const texts = await recent().allInnerTexts();
    expect(texts[0]).toMatch(/mine\.txt\s+You changed this, Today .*\s+My files/);
    expect(texts[1]).toMatch(/letter\.bin\s+lena shared this, Today .*\s+Shared by lena/);
    expect(texts[2]).toMatch(/agenda\.txt\s+lena changed this, Today .*\s+Team \/ Plans/);
    await shot('home-recent');
    await page.getByRole('link', { name: 'agenda.txt', exact: true }).click();
    await page.getByRole('dialog', { name: 'File agenda.txt' }).getByText('one, two, three').waitFor();
    await page.keyboard.press('Escape');
    expect(page.url()).toContain(`/w/${team}/files/${plans}`);
    await page.goto(`${web.url}/home`);
    await page.getByRole('link', { name: 'Folder of agenda.txt: Team / Plans' }).click();
    await page.waitForURL(`**/w/${team}/files/${plans}`);
  });

  it('details say who, where and how much', async () => {
    const box = await folder(tom, 'Holiday');
    const jpg = await sharp({ create: { width: 640, height: 400, channels: 3, background: '#2a9d8f' } }).jpeg().toBuffer();
    await page.goto(`${web.url}/files/${box}`);
    await page.getByLabel('Choose files to upload').setInputFiles({ name: 'beach.jpg', mimeType: 'image/jpeg', buffer: jpg });
    await button('Details of beach.jpg').click();
    const details = page.getByRole('complementary', { name: 'Details' });
    await details.getByText('My files / Holiday').waitFor();
    await details.getByText('by you').waitFor();
    await details.getByText('Only you').waitFor();
    await expect.poll(() => details.locator('img').evaluateAll((all) => all.map((i) => (i as HTMLImageElement).naturalWidth))).toEqual([512]);
    await shot('details-more');
    await page.goto(`${web.url}/files`);
    await button('Details of Holiday').click();
    await details.getByText(/^1 file, /).waitFor();
    await page.goto(`${web.url}/w/${team}/files/${plans}`);
    await button('Details of agenda.txt').click();
    await details.getByText('Workspace Team').waitFor();
    await details.getByText('by lena').waitFor();
    const back = web.fail(/\/details$/);
    await page.reload();
    await button('Details of agenda.txt').click();
    await details.getByText('This could not be loaded.').waitFor();
    back();
  });

  it('the trash says who, how long and how much, and all of it fits on a phone', async () => {
    const gone = await put(lena, 'old plan.txt', '12345', { spaceId: team });
    await call(tom, 'delete', `/files/${gone.id}`).expect(204);
    const older = await put(lena, 'older plan.txt', '123', { spaceId: team });
    await call(lena, 'delete', `/files/${older.id}`).expect(204);
    await server.storage.pool.query(`UPDATE nodes SET trashed_at = NOW() - INTERVAL '29 days 12 hours' WHERE id = $1`, [older.id]);
    await page.goto(`${web.url}/w/${team}/trash`);
    await page.getByText(/Deleted Today .* by you · 30 days left/).waitFor();
    await page.getByText(/by lena · less than a day left/).waitFor();
    await page.getByText('Until then they use storage: 8 B now.').waitFor();
    await shot('trash-more');
    // A folder from which something was deleted before
    const box = await folder(tom, 'Box');
    const early = await put(tom, 'early.txt', '12345', { parentId: box });
    await put(tom, 'late.txt', '123', { parentId: box });
    for (const id of [early.id, box]) await call(tom, 'delete', `/files/${id}`).expect(204);
    await page.goto(`${web.url}/trash`);
    await button('Delete Box for good').click();
    await page.getByText(/“Box” and one item that was deleted from it before, 8 B,\s+will be deleted for good/).waitFor();
    await button('Cancel').click();
    await page.setViewportSize({ width: 360, height: 740 });
    for (const address of [`/w/${team}/trash`, '/home']) {
      await page.goto(web.url + address);
      await page.getByRole('main').getByRole('listitem').first().waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth), address).toBeLessThanOrEqual(360);
    }
  });
});
