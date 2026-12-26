import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

describe('Tags in the browser', () => {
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
    await upload(['invoice.txt', 'letter.txt', 'photo.txt'].map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(name) })));
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await server?.close();
    expect(problems).toEqual([]);
  });

  const tick = (name: string) => page.getByRole('checkbox', { name: `Select ${name}`, exact: true });
  const dialog = () => page.getByRole('dialog');
  const box = (name: string) => dialog().getByRole('checkbox', { name, exact: true });
  const row = (name: string) => page.locator('tbody tr').filter({ has: link(name) });
  const tagsOf = (name: string) => row(name).locator('.tag').allTextContents();
  const clear = async () => {
    await button('Clear selection').click();
    await button('Clear selection').waitFor({ state: 'detached' });
  };

  it('puts new tags on several files at once', async () => {
    await tick('invoice.txt').check();
    await tick('letter.txt').check();
    await button('Tags').click();
    await dialog().getByText('There are no tags here yet').waitFor();
    await page.getByLabel('New tag').fill('Client');
    await page.keyboard.press('Enter');
    expect(await box('Client').isChecked()).toBe(true);
    await page.getByLabel('New tag').fill('To sign'); // Without pressing the button beside it
    await shot('tag-dialog');
    await button('Save').click();
    await dialog().waitFor({ state: 'detached' });
    await expect.poll(() => tagsOf('invoice.txt')).toEqual(['Tag Client', 'Tag To sign']);
    expect(await tagsOf('photo.txt')).toEqual([]);
  });

  it('shows what only some of them have, and leaves that alone', async () => {
    await clear();
    await tick('letter.txt').check();
    await button('Tags').click();
    await box('To sign').uncheck();
    await button('Save').click();
    await expect.poll(() => tagsOf('letter.txt')).toEqual(['Tag Client']);
    await tick('invoice.txt').check();
    await tick('photo.txt').check();
    await button('Tags').click();
    await box('To sign').waitFor();
    expect(await box('To sign').evaluate((e: HTMLInputElement) => e.indeterminate)).toBe(true);
    await box('Client').click();
    await button('Save').click();
    await expect.poll(() => tagsOf('photo.txt')).toEqual(['Tag Client']);
    expect(await tagsOf('invoice.txt')).toEqual(['Tag Client', 'Tag To sign']);
    await shot('tags-list');
    await clear();
  });

  it('keeps what was typed before the tags were there, and gives the focus back', async () => {
    const open = web.hold(/\/api\/v1\/tags$/);
    await tick('photo.txt').check();
    await button('Tags').click();
    await page.getByLabel('New tag').fill('Quick');
    await page.keyboard.press('Enter');
    await page.getByLabel('New tag').fill('CLIENT');
    await page.keyboard.press('Enter');
    open();
    await box('Client').waitFor();
    expect(await Promise.all(['Quick', 'Client'].map((n) => box(n).isChecked()))).toEqual([true, true]);
    expect(await box('CLIENT').count()).toBe(0);
    await button('Save').click();
    await expect.poll(() => tagsOf('photo.txt')).toEqual(['Tag Client', 'Tag Quick']);
    expect(await page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Tags');
    // Somebody else deletes one while this box is open
    await button('Tags').click();
    await box('Quick').uncheck();
    await box('Quick').check();
    await server.storage.pool.query(`DELETE FROM tags WHERE name = 'Quick'`);
    await button('Save').click();
    await page.getByText('This tag does not exist any more.').waitFor();
    await box('Quick').waitFor({ state: 'detached' });
    await button('Save').click();
    await dialog().waitFor({ state: 'detached' });
    await clear();
  });

  it('changes them beside the details, and shows them in the grid', async () => {
    await button('Details of photo.txt').click();
    await button('Change tags').click();
    await box('Client').uncheck();
    await button('Save').click();
    await button('Add tags').waitFor();
    await button('Close details').click();
    await button('Grid').click();
    await expect.poll(() => cards().filter({ has: link('invoice.txt') }).locator('.tag').count()).toBe(2);
    await shot('tags-grid');
    await button('List').click();
  });

  it('finds everything with a tag, and manages them', async () => {
    await link('Favourites').click();
    await link('Client, 2').click();
    const hits = page.getByRole('list', { name: 'Items with this tag' }).getByRole('listitem');
    await expect.poll(() => hits.locator('strong').allInnerTexts().then((a) => a.sort())).toEqual(['invoice.txt', 'letter.txt']);
    await shot('tags-page');
    await page.reload();
    await expect.poll(() => hits.count()).toBe(2);
    await button('Manage tags').click();
    await button('Rename To sign').click();
    await page.getByLabel('New name for To sign').fill('client');
    await button('Save').click();
    await page.getByText('There is a tag "Client" already.').waitFor();
    await page.getByLabel('New name for To sign').fill('Signed');
    await button('Save').click();
    await button('Rename Signed').waitFor();
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Rename Signed');
    await button('Delete Client').click();
    await page.getByText('Delete “Client” from 2 items?').waitFor();
    await shot('tags-manage');
    await button('Delete tag').click();
    await button('Delete Client').waitFor({ state: 'detached' });
    await button('Done').click();
    await page.getByText('Nothing has this tag.').waitFor();
    await link('All favourites').click();
    await page.getByText('Nothing here yet').waitFor();
    await page.getByRole('searchbox').fill('txt');
    await page.keyboard.press('Enter');
    await page.getByLabel('Tag', { exact: true }).selectOption('Signed');
    await page.getByText('One item you can open').waitFor();
    await page.setViewportSize({ width: 360, height: 760 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await link('invoice.txt').waitFor();
    await page.setViewportSize({ width: 1440, height: 900 });
  });
});
