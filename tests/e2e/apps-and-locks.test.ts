import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, put } from '../helpers/machine';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { root, startWeb, type TestWeb } from '../helpers/web';

describe('Other apps and locked files in the browser', () => {
  let server: TestServer;
  let web: TestWeb;
  let browser: Browser;
  let port: number;
  let lena: Person;
  let space: string;
  const problems: string[] = [];
  const button = (p: Page, name: string | RegExp) => p.getByRole('button', { name, exact: typeof name === 'string' });
  const shot = async (page: Page, name: string) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const visit = async (username: string) => {
    const page = await (await browser.newContext({ viewport: { width: 1366, height: 820 } })).newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(`${web.url}/files`);
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await button(page, 'Sign in').click();
    await button(page, 'New folder').waitFor();
    return page;
  };
  const accessible = async (p: Page) => {
    await p.evaluate(fs.readFileSync(path.join(root, 'node_modules/axe-core/axe.min.js'), 'utf8')).catch(() => undefined);
    const found = await p.evaluate(async () => {
      const { axe } = window as unknown as { axe: { run(): Promise<{ violations: Array<{ id: string }> }> } };
      return (await axe.run()).violations.map((v) => v.id);
    });
    expect(found).toEqual([]);
  };

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    await server.app.listen(0, '127.0.0.1');
    port = (server.app.getHttpServer().address() as AddressInfo).port;
    web = await startWeb(port);
    browser = await chromium.launch();
    const tom = await server.signIn('tom');
    lena = await server.signIn('lena');
    space = String((await call(tom, 'post', '/workspaces', { name: 'Studio', kind: 'family' }).expect(201)).body.id);
    await server.storage.pool.query("INSERT INTO memberships (space_id, user_id, role) VALUES ($1, $2, 'member')", [space, lena.id]);
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await server?.close();
  });

  it('makes an app password that is shown once, works, and stops when it is removed', async () => {
    const p = await visit('tom');
    await p.goto(`${web.url}/settings/account`);
    await p.getByRole('link', { name: 'Other apps' }).click();
    await p.getByText('No app passwords yet.').waitFor();
    expect(await p.locator('#dav-address').textContent()).toBe(`${web.url}/dav/files`);
    await button(p, 'New app password').click();
    await p.getByLabel('Name', { exact: true }).fill('Finder on MacBook');
    await button(p, 'Create').click();
    const password = (await p.locator('#app-password').textContent())!;
    await shot(p, 'other-apps');
    const open = () =>
      fetch(`http://127.0.0.1:${port}/dav/files/`, { method: 'PROPFIND', headers: { Depth: '0', Authorization: `Basic ${Buffer.from(`tom:${password}`).toString('base64')}` } }).then((r) => r.status);
    expect(await open()).toBe(207);
    await accessible(p);
    await p.reload();
    await p.getByText('Finder on MacBook').waitFor();
    expect(await p.locator('#app-password').count()).toBe(0);
    await p.getByText(/last used Today/i).waitFor();
    await button(p, 'Remove Finder on MacBook').click();
    await button(p, 'Remove').click();
    await p.getByText('“Finder on MacBook” is removed.').waitFor();
    expect(await open()).toBe(401);
    await p.context().close();
  });

  it('says who changes a file, and lets a manager end that with a reason', async () => {
    const file = await put(lena, 'budget.txt', 'numbers', { spaceId: space });
    await call(lena, 'put', `/files/${file.id}/lock`, { minutes: 30 }).expect(200);
    const p = await visit('tom');
    await p.goto(`${web.url}/w/${space}/files`);
    await button(p, 'Delete budget.txt').click();
    await p.getByText(/lena is changing "budget.txt"/).waitFor();
    await button(p, 'Locked: budget.txt').click();
    await p.getByText('lena is changing this file.').waitFor();
    await shot(p, 'locked-file');
    await accessible(p);
    // A copy goes on without the original
    await button(p, 'Make a copy').click();
    await button(p, 'Copy here').click();
    await p.getByRole('link', { name: 'budget (2).txt', exact: true }).waitFor();

    await button(p, 'Locked: budget.txt').click();
    expect(await button(p, 'End the lock').isDisabled()).toBe(true);
    await p.getByLabel('Why').fill('Lena is on holiday');
    await button(p, 'End the lock').click();
    await p.getByText('“budget.txt” is not locked any more.').waitFor();
    expect(await button(p, 'Locked: budget.txt').count()).toBe(0);

    const l = await visit('lena');
    await button(l, /^Notifications/).click();
    await l.getByText('tom ended your lock on budget.txt').waitFor();
    await l.getByText('“Lena is on holiday”').waitFor();
    expect(problems).toEqual([]);
  });

  it('gives a member no way to end the lock of somebody else, and everybody a way to end the own one', async () => {
    const tom = await server.signIn('tom');
    const file = await put(tom, 'mine.txt', 'x', { spaceId: space });
    await call(tom, 'put', `/files/${file.id}/lock`, { minutes: 30 }).expect(200);
    const l = await visit('lena');
    await l.goto(`${web.url}/w/${space}/files`);
    await button(l, 'Locked: mine.txt').click();
    await l.getByText('tom is changing this file.').waitFor();
    expect(await button(l, 'End the lock').count()).toBe(0);
    const p = await visit('tom');
    await p.goto(`${web.url}/w/${space}/files`);
    await button(p, 'Locked: mine.txt').click();
    await button(p, 'End my lock').click();
    await p.getByText('“mine.txt” is not locked any more.').waitFor();
  });
});
