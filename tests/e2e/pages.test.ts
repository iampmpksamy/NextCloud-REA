import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

describe('Pages when something goes wrong', () => {
  let server: TestServer; let web: TestWeb; let browser: Browser;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-pages-'));
  const file = (name: string, content: string) => { fs.writeFileSync(path.join(tmp, name), content); return path.join(tmp, name); };
  const button = (p: Page, name: string | RegExp) => p.getByRole('button', { name, exact: typeof name === 'string' });
  const signIn = async (page: Page, u: string) => {
    await page.getByLabel('Username').fill(u);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await button(page, 'Sign in').click();
  };
  const visit = async (u?: string) => {
    const page = await (await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1366, height: 820 } })).newPage();
    page.setDefaultTimeout(6000);
    if (u) { await page.goto(`${web.url}/files`); await signIn(page, u); await button(page, 'New folder').waitFor(); }
    return page;
  };
  const upload = async (p: Page, name: string, content = name) => {
    await p.getByLabel('Choose files to upload').setInputFiles(file(name, content));
    await p.getByRole('link', { name, exact: true }).waitFor();
  };
  const folder = async (p: Page, name: string) => {
    await button(p, 'New folder').click(); await p.getByLabel('Name', { exact: true }).fill(name); await button(p, 'Create').click();
    await p.getByRole('link', { name, exact: true }).waitFor();
  };
  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    browser = await chromium.launch();
  });
  afterEach(() => web.release());
  afterAll(async () => { await browser?.close(); await web?.close(); await server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('a failed delete says so', async () => {
    const p = await visit('tom');
    await upload(p, 'a1.txt');
    web.fail(/files\/batch/);
    await button(p, 'Delete a1.txt').click();
    await p.waitForTimeout(1500);
    expect(await p.locator('.alert-banner[data-tone=error]').allInnerTexts()).toEqual(['Something went wrong.']);
  });

  it('a failed search for people is not "Nobody found"', async () => {
    const p = await visit('tom');
    await upload(p, 'a2.txt');
    await button(p, 'Share a2.txt').click();
    await p.getByText('Not shared with anybody yet.').waitFor();
    web.fail(/sharees/);
    await p.getByLabel('Name or workspace').fill('lena');
    await p.waitForTimeout(1200);
    expect(await p.locator('#share-found').innerText()).not.toMatch(/Nobody found/);
  });

  it('a new link keeps the end date', async () => {
    const p = await visit('tom');
    await upload(p, 'a3.txt');
    await button(p, 'Share a3.txt').click();
    await p.getByRole('switch').check();
    const d = new Date(Date.now() + 5 * 86400000);
    const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    await p.getByLabel('Expires').fill(day);
    await button(p, 'Create link').click();
    await p.getByText('The link is ready.').waitFor();
    await button(p, 'Done').click();
    await button(p, 'Share a3.txt').click(); 
    await button(p, 'New link').waitFor();
    expect(await p.getByLabel('Expires').inputValue()).toBe(day);
    await button(p, 'New link').click();
    await p.getByRole('dialog', { name: 'Make a new link?' }).getByRole('button', { name: 'New link' }).click();
    await p.getByText('The new link is ready.').waitFor();
    expect(await p.getByLabel('Expires').inputValue()).toBe(day);
  });

  it('the back button in Shared shows the right list', async () => {
    const p = await visit('tom');
    await upload(p, 'a4.txt');
    await button(p, 'Share a4.txt').click();
    await p.getByLabel('Name or workspace').fill('lena');
    await p.getByRole('button', { name: /lena/ }).first().click();
    await p.getByText('Shared with lena.').waitFor();
    await button(p, 'Done').click();
    await p.getByRole('link', { name: 'Shared', exact: true }).click();
    await p.getByText('Nobody has shared anything with you.').waitFor();
    await p.getByRole('link', { name: 'By me' }).click();
    await p.getByRole('list', { name: 'Shared items' }).getByText('a4.txt').waitFor();
    await p.goBack();
    await p.waitForTimeout(1000);
    const list = p.getByRole('list', { name: 'Shared items' });
    await list.getByText('Nobody has shared anything with you.').waitFor();
    expect(await list.getByText('a4.txt').count()).toBe(0);
  });

  it('search words are gone after signing out', async () => {
    const p = await visit('tom');
    await p.getByLabel('Search files').fill('divorce lawyer');
    await p.keyboard.press('Enter');
    await p.getByText('Nothing was found').waitFor();
    await button(p, /Account menu/).click();
    await button(p, 'Sign out of this browser').click();
    await signIn(p, 'lena');
    await p.getByRole('heading', { name: 'Hello, lena' }).waitFor();
    expect(await p.getByLabel('Search files').inputValue()).toBe('');
  });

  it('something deleted for good is no error, also if the next request fails', async () => {
    const p = await visit('tom');
    await upload(p, 'a8.txt');
    await button(p, 'Delete a8.txt').click();
    await p.getByText('is in the trash').waitFor();
    await p.getByRole('link', { name: 'Trash', exact: true }).click();
    await button(p, 'Delete a8.txt for good').click();
    await p.getByLabel('Type DELETE').fill('DELETE');
    web.fail(/\/api\/v1\/account$/);
    await button(p, 'Delete for good').click();
    await p.waitForTimeout(800);
    expect(await p.locator('.alert-banner[data-tone=error]').count()).toBe(0);
  });

  it('the permission box shows what is so after a failure', async () => {
    const p = await visit('tom');
    await upload(p, 'a9.txt');
    await button(p, 'Share a9.txt').click();
    await p.getByLabel('Permission', { exact: true }).selectOption('edit');
    await p.getByLabel('Name or workspace').fill('lena');
    await p.getByRole('button', { name: /lena/ }).first().click();
    await p.getByText('Shared with lena.').waitFor();
    web.fail(/\/shares\/[0-9a-f-]{36}$/);
    await p.getByLabel('Permission of lena').selectOption('view');
    await p.getByText('Something went wrong.').waitFor();
    await p.waitForTimeout(300);
    expect(await p.getByLabel('Permission of lena').inputValue()).toBe('edit');
  });

  it('signing out waits for uploads', async () => {
    const p = await visit('tom');
    web.hold(/\/uploads/);
    await p.getByLabel('Choose files to upload').setInputFiles([1, 2, 3, 4, 5].map((n) => file(`q${n}.txt`, `queued ${n}`)));
    await p.waitForTimeout(500);
    await button(p, /Account menu/).click();
    await button(p, 'Sign out of this browser').click();
    await p.getByText('Wait until your uploads are finished').waitFor();
    web.release();
    await p.getByRole('link', { name: 'q5.txt', exact: true }).waitFor();
  });

  it('a page whose code is missing says so', async () => {
    const p = await visit('tom');
    await p.route('**/chunk-*.js', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' }));
    await p.getByRole('link', { name: 'Shared', exact: true }).click();
    await p.waitForTimeout(1500);
    await p.getByText('This page could not be loaded.').waitFor();
    await button(p, 'Load again').waitFor();
  });

  it('"for all others" ends with the files that were chosen together', async () => {
    const p = await visit('tom');
    await folder(p, 'A13');
    await folder(p, 'B13');
    await p.getByRole('link', { name: 'A13', exact: true }).click();
    await p.getByText('This folder is empty').waitFor();
    await upload(p, 'one.txt', 'old A one');
    await upload(p, 'big.txt', 'old A big');
    await p.goto(`${web.url}/files`);
    await p.getByRole('link', { name: 'B13', exact: true }).click();
    await p.getByText('This folder is empty').waitFor();
    await upload(p, 'report.txt', 'the old report in B');
    await p.goto(`${web.url}/files`);
    await p.getByRole('link', { name: 'A13', exact: true }).click();
    await p.getByRole('link', { name: 'one.txt', exact: true }).waitFor();
    file('one.txt', 'new one'); file('slow.txt', 'something slow to send');
    let go: () => void = () => undefined;
    const gate = new Promise<void>((r) => (go = r));
    await p.route(/uploads\/[^/]+\?offset/, async (r) => { if ((r.request().postDataBuffer()?.length ?? 0) === 22) await gate;
    await r.continue(); });
    await p.getByLabel('Choose files to upload').setInputFiles([path.join(tmp, 'one.txt'), path.join(tmp, 'slow.txt')]);
    await p.getByLabel('Do the same for all others').check();
    await button(p, 'Replace').click();
    await p.waitForTimeout(400);
    await p.getByRole('link', { name: 'Files', exact: true }).first().click();
    await p.getByRole('link', { name: 'B13', exact: true }).click();
    await p.getByRole('link', { name: 'report.txt', exact: true }).waitFor();
    await p.getByLabel('Choose files to upload').setInputFiles(file('report.txt', 'a different, new report'));
    await p.waitForTimeout(1500);
    const asked = await p.getByRole('dialog').count();
    go();
    expect(asked).toBe(1);
  });
});
