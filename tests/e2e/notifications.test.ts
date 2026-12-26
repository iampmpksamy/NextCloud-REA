import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, put } from '../helpers/machine';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

describe('Notifications in the browser', () => {
  let server: TestServer;
  let web: TestWeb;
  let browser: Browser;
  let page: Page;
  let tom: Person;
  let lena: Person;
  const shot = async (name: string) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const panel = () => page.getByRole('dialog', { name: 'Notifications' });
  const focused = () => page.evaluate(() => document.activeElement?.id);

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    [tom, lena] = [await server.signIn('tom'), await server.signIn('lena')];
    browser = await chromium.launch();
    page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
    page.setDefaultTimeout(8000);
    await page.goto(`${web.url}/sign-in`);
    await page.getByLabel('Username').fill('lena');
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('heading', { name: 'Hello, lena' }).waitFor();
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await server?.close();
  });

  it('arrive behind the bell, and lead to the place', async () => {
    await button('Notifications').click();
    await panel().getByText('There is nothing new.').waitFor();
    expect(await focused()).toBe('notifications-title');
    await page.keyboard.press('Escape');
    await panel().waitFor({ state: 'detached' });
    expect(await focused()).toBe('bell');

    const folder = (await call(tom, 'post', '/files/folders', { parentId: null, name: 'Holiday' }).expect(201)).body.id;
    await put(tom, 'inside.txt', 'x', { parentId: folder });
    for (const name of ['first.txt', 'letter.txt']) await call(tom, 'post', '/shares', { kind: 'person', itemId: (await put(tom, name, name)).id, userId: lena.id, rights: 'view' }).expect(201);
    await call(tom, 'post', '/shares', { kind: 'person', itemId: folder, userId: lena.id, rights: 'edit' }).expect(201);
    const team = (await call(tom, 'post', '/workspaces', { name: 'Team', kind: 'business' }).expect(201)).body.id;
    await call(tom, 'post', `/workspaces/${team}/members`, { username: 'lena', role: 'member' }).expect(201);
    await page.reload();
    await button('Notifications, 4 unread').click();
    await panel().getByText('4 unread').waitFor();
    expect(await panel().getByRole('listitem').getByText('New', { exact: true }).count()).toBe(4); // In words, not only a dot
    await shot('notifications');

    await button('tom shared letter.txt').click();
    await page.waitForURL(/\/shared\?view=with-me&item=/);
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toContain('letter.txt');
    await shot('notification-target');
    await button('Notifications, 3 unread').click();
    await button('tom shared Holiday').click();
    await page.getByRole('link', { name: 'inside.txt' }).or(page.getByText('inside.txt')).first().waitFor();
    await button('Notifications, 2 unread').click();
    await button('tom added you to Team').click();
    await page.waitForURL(new RegExp(`/w/${team}/files`));
  });

  it('are marked as read and removed, and what is gone says so', async () => {
    await button('Notifications, 1 unread').click();
    await button('Mark all read').click();
    await panel().getByText('Nothing unread').waitFor();
    expect(await focused()).toBe('notifications-title');
    await button('Remove: tom added you to Team').click();
    await expect.poll(() => panel().getByRole('listitem').count()).toBe(3);
    expect(await focused()).toBe('notifications-title');
    // Ends while the list is open
    const { items } = (await call(tom, 'get', '/shares?view=by-me').expect(200)).body as { items: Array<{ id: string; item: { name: string } }> };
    await call(tom, 'delete', `/shares/${items.find((s) => s.item.name === 'first.txt')!.id}`).expect(204);
    await button('tom shared first.txt').click();
    await page.getByText('This is not shared with you any more.').waitFor();
    await button('Notifications').click();
    await button('tom shared letter.txt').click();
    await page.getByText('This is not shared with you any more.').waitFor({ state: 'detached' });
    // Own shares never stand under "With me", where the button means something else
    await call(lena, 'post', '/shares', { kind: 'person', itemId: (await put(lena, 'my own.txt', 'x')).id, userId: tom.id, rights: 'view' }).expect(201);
    await page.getByRole('link', { name: 'By me' }).click();
    await page.getByRole('main').getByText('my own.txt').waitFor();
    const broken = web.fail(/\/shares$/);
    await button('Notifications').click();
    await button('tom shared letter.txt').click();
    await page.getByRole('main').getByText('This could not be loaded.').waitFor();
    expect(await page.getByRole('main').getByText('my own.txt').count()).toBe(0);
    broken();
    const back = web.fail(/\/notifications/);
    await button('Notifications').click();
    await panel().getByRole('alert').waitFor();
    back();
    await panel().getByRole('button', { name: 'Try again' }).click();
    await panel().getByRole('alert').waitFor({ state: 'detached' });
    await page.getByRole('main').click({ position: { x: 5, y: 5 } });
    await panel().waitFor({ state: 'detached' });
  });

  it('are chosen in the settings', async () => {
    await button('Notifications').click();
    await panel().getByRole('link', { name: 'Notification settings' }).click();
    const box = page.getByRole('switch', { name: 'Files shared with me, in the app' });
    await box.waitFor();
    await page.getByText('This server cannot send mail yet. An administrator can set it up.').waitFor();
    expect(await page.getByText('Backup problems').count()).toBe(0);
    expect(await box.isChecked()).toBe(true);
    const saved = page.waitForResponse((r) => r.request().method() === 'PUT');
    await box.focus();
    await page.keyboard.press('Space');
    await saved;
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Files shared with me, in the app');
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    await page.waitForLoadState('networkidle');
    await page.reload();
    await expect.poll(() => box.isChecked()).toBe(false);
    const back = web.fail(/\/notifications\/settings/);
    await box.click();
    await page.getByText('Something went wrong.').waitFor();
    expect(await box.isChecked()).toBe(false); // As it is stored
    back();
    await shot('notification-settings');
  });

  it('fit on a phone, and work with a dark page', async () => {
    await call(tom, 'post', '/shares', { kind: 'person', itemId: (await put(tom, `${'a very long name '.repeat(8)}.txt`, 'x')).id, userId: lena.id, rights: 'view' }).expect(201);
    await call(lena, 'put', '/notifications/settings', { kind: 'share', inApp: true, mail: false }).expect(200);
    await call(tom, 'post', '/shares', { kind: 'person', itemId: (await put(tom, `${'another long name '.repeat(8)}.txt`, 'x')).id, userId: lena.id, rights: 'view' }).expect(201);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`${web.url}/settings/notifications`);
    await page.getByRole('switch').first().waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await button('Notifications, 1 unread').click();
    await panel().getByText(/another long name/).first().waitFor();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    const { width } = (await panel().boundingBox())!;
    expect(width).toBeLessThanOrEqual(360);
    await shot('notifications-phone');
  });
});
