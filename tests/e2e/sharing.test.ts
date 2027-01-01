import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

describe('Versions and sharing in the browser', () => {
  let server: TestServer;
  let web: TestWeb;
  let browser: Browser;
  let tom: Page;
  const problems: string[] = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-share-'));
  const file = (name: string, content: string) => {
    fs.writeFileSync(path.join(tmp, name), content);
    return path.join(tmp, name);
  };
  const shot = async (page: Page, name: string) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name, exact: typeof name === 'string' });
  const visit = async (username?: string): Promise<Page> => {
    const page = await (await browser.newContext({ viewport: { width: 1366, height: 820 } })).newPage();
    page.setDefaultTimeout(8000);
    page.on('console', (m) => {
      if (/Content Security Policy/i.test(m.text())) problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
    if (username) {
      await page.goto(`${web.url}/files`);
      await page.getByLabel('Username').fill(username);
      await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await button(page, 'Sign in').click();
      await page.getByRole('button', { name: 'New folder' }).waitFor();
    }
    return page;
  };
  const upload = async (page: Page, from: string, replace = false) => {
    await page.getByLabel('Choose files to upload').setInputFiles(from);
    if (replace) await button(page, 'Replace').click();
  };
  const downloaded = async (page: Page, name: string) => {
    const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: `Download ${name}` }).click()]);
    return fs.readFileSync(await d.path(), 'utf8');
  };

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
    tom = await visit('tom');
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await server?.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    expect(problems).toEqual([]);
  });

  it('shows older versions, downloads one, and brings it back', async () => {
    const plan = file('plan.txt', 'first plan');
    await upload(tom, plan);
    await tom.getByRole('link', { name: 'plan.txt', exact: true }).waitFor();
    file('plan.txt', 'the second plan');
    await upload(tom, plan, true);
    await tom.getByRole('cell', { name: '15 B' }).waitFor();

    await button(tom, 'Details of plan.txt').click();
    await tom.getByRole('tab', { name: 'Versions' }).click();
    const rows = tom.getByRole('list', { name: 'Versions' }).getByRole('listitem');
    await expect.poll(() => rows.count()).toBe(2);
    expect(await rows.nth(0).innerText()).toMatch(/You, 15 B[\s\S]*Current/);
    await shot(tom, 'versions');
    const [d] = await Promise.all([tom.waitForEvent('download'), rows.nth(1).getByRole('link').click()]);
    expect(fs.readFileSync(await d.path(), 'utf8')).toBe('first plan');
    await rows.nth(1).getByRole('button', { name: /Restore/ }).click();
    await tom.getByText('is current again').waitFor();
    await expect.poll(() => rows.count()).toBe(3);
    // Closing gives the focus back to where it was opened
    await tom.keyboard.press('Escape');
    await tom.getByRole('complementary', { name: 'Details' }).waitFor({ state: 'detached' });
    expect(await tom.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Details of plan.txt');
    expect(await downloaded(tom, 'plan.txt')).toBe('first plan');
  });

  it('shares a folder with somebody, who can only look until that is changed', async () => {
    await button(tom, 'New folder').click();
    await tom.getByLabel('Name', { exact: true }).fill('Holiday');
    await button(tom, 'Create').click();
    await tom.getByRole('link', { name: 'Holiday' }).click();
    await tom.getByText('This folder is empty').waitFor();
    await upload(tom, file('beach.txt', 'sand'));
    await tom.getByRole('link', { name: 'beach.txt', exact: true }).waitFor();
    await tom.getByRole('link', { name: 'Files' }).first().click();
    await button(tom, 'Share Holiday').click();
    const dialog = tom.getByRole('dialog', { name: 'Share “Holiday”' });
    await dialog.getByText('Not shared with anybody yet.').waitFor();
    await dialog.getByLabel('Name or workspace').fill('nobody here');
    await dialog.getByText('Nobody found').waitFor();
    await dialog.getByLabel('Name or workspace').fill('len');
    await dialog.getByRole('button', { name: /lena/ }).click();
    await dialog.getByText('Shared with lena.').waitFor();
    await shot(tom, 'share-people');
    await button(tom, 'Done').click();
    await tom.getByRole('cell', { name: '1 person' }).waitFor();

    const lena = await visit('lena');
    await lena.getByRole('link', { name: 'Shared' }).click();
    await lena.getByText('from tom · can view').waitFor();
    await shot(lena, 'shared-with-me');
    await lena.getByRole('link', { name: 'Holiday' }).click();
    await lena.getByText('Shared by tom. You can look and download.').waitFor();
    expect(await downloaded(lena, 'beach.txt')).toBe('sand');
    for (const name of ['New folder', 'Rename beach.txt', 'Share beach.txt', 'Delete beach.txt']) expect(await button(lena, name).count(), name).toBe(0);

    await button(tom, 'Share Holiday').click();
    await dialog.getByLabel('Permission of lena').selectOption('edit');
    await dialog.getByText('Saved.').waitFor();
    await button(tom, 'Done').click();
    await lena.reload();
    await upload(lena, file('from lena.txt', 'hello tom'));
    await lena.getByRole('link', { name: 'from lena.txt', exact: true }).waitFor();
    await shot(lena, 'shared-folder');
    await tom.getByRole('link', { name: 'Holiday' }).click();
    await tom.getByRole('link', { name: 'from lena.txt', exact: true }).waitFor();
    await tom.getByRole('link', { name: 'Files' }).first().click();

    // One file, for writing
    await button(tom, 'Share plan.txt').click();
    const single = tom.getByRole('dialog', { name: 'Share “plan.txt”' });
    await single.getByLabel('Permission', { exact: true }).selectOption('edit');
    await single.getByLabel('Name or workspace').fill('lena');
    await single.getByRole('button', { name: /lena/ }).click();
    await single.getByText('Shared with lena.').waitFor();
    await button(tom, 'Done').click();
    await lena.goto(`${web.url}/shared`);
    await lena.getByLabel('Choose the new version of plan.txt').setInputFiles(file('something else.txt', 'written by lena'));
    await lena.getByText('15 B · from tom').waitFor();
    expect(await downloaded(lena, 'plan.txt')).toBe('written by lena');
    await button(lena, 'Leave plan.txt').click();
    const leaving = lena.getByRole('dialog', { name: 'Leave “plan.txt”?' });
    await leaving.getByRole('button', { name: 'Cancel' }).click();
    await leaving.waitFor({ state: 'detached' });
    await lena.reload();
    await button(lena, 'Leave plan.txt').click(); // Still there
    await leaving.getByRole('button', { name: 'Leave' }).click();
    await lena.getByText('is no longer in your list').waitFor();
    await lena.context().close();
  });

  it('makes a public link that opens without an account, asks for its password, and stops at once', async () => {
    await tom.goto(`${web.url}/files`);
    await button(tom, 'Share Holiday').click();
    const dialog = tom.getByRole('dialog', { name: 'Share “Holiday”' });
    await dialog.getByRole('switch').check();
    await dialog.getByText('Your server requires a date, at most 90 days from now').waitFor();
    expect(await dialog.getByLabel('Expires').inputValue()).toMatch(/^\d{4}-\d\d-\d\d$/);
    await dialog.getByLabel('Password').fill('sunny beach');
    await button(tom, 'Create link').click();
    const address = await dialog.getByLabel('Link', { exact: true }).inputValue();
    expect(address).toMatch(new RegExp(`^${web.url}/s/[\\w-]{32}$`));
    await shot(tom, 'share-link');
    await button(tom, 'Done').click();
    await tom.getByRole('cell', { name: '1 person, Link' }).waitFor();

    const guest = await visit();
    await guest.goto(address);
    await guest.getByRole('heading', { name: 'This link has a password' }).waitFor();
    expect(await guest.locator('body').innerText()).not.toMatch(/Holiday|tom/);
    await guest.getByLabel('Password').fill('wrong one');
    await button(guest, 'Open').click();
    await guest.getByText('This password is not right.').waitFor();
    await guest.getByLabel('Password').fill('sunny beach');
    await button(guest, 'Open').click();
    await guest.getByRole('heading', { name: 'Holiday' }).waitFor();
    expect(await downloaded(guest, 'beach.txt')).toBe('sand');
    expect(await guest.getByRole('navigation').count()).toBe(0); // Nothing of the rest of the server
    expect(await guest.getByRole('button', { name: /Account menu/ }).count()).toBe(0);
    await shot(guest, 'public-link');
    await guest.setViewportSize({ width: 375, height: 700 });
    expect(await guest.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await tom.goto(`${web.url}/shared?view=links`);
    await tom.getByText('with a password').waitFor();
    await shot(tom, 'shared-links');
    await button(tom, 'Stop sharing Holiday by link').click();
    const stopping = tom.getByRole('dialog', { name: 'Stop sharing?' });
    await stopping.getByText('It cannot be brought back').waitFor();
    await shot(tom, 'stop-sharing');
    await stopping.getByRole('button', { name: 'Stop sharing' }).click();
    await tom.getByText('no longer works').waitFor();
    await guest.reload();
    await guest.getByRole('heading', { name: 'This link does not work' }).waitFor();
    await guest.context().close();
  });

  it('asks before the switch turns a link off, and confirms the person before a new one', async () => {
    await tom.goto(`${web.url}/files`);
    await button(tom, 'Share plan.txt').click();
    const dialog = tom.getByRole('dialog', { name: 'Share “plan.txt”' });
    await dialog.getByRole('switch').check();
    await button(tom, 'Create link').click();
    const first = await dialog.getByLabel('Link', { exact: true }).inputValue();
    await button(tom, 'Done').click();
    const works = async (address: string) => (await fetch(address.replace('/s/', '/api/v1/public/'))).status;
    expect(await works(first)).toBe(200);

    await server.storage.pool.query(`UPDATE sessions SET confirmed_at = NOW() - INTERVAL '11 minutes'`);
    await button(tom, 'Share plan.txt').click();
    await button(tom, 'New link').click();
    const renewing = tom.getByRole('dialog', { name: 'Make a new link?' });
    await renewing.getByRole('button', { name: 'New link' }).click();
    const who = tom.getByRole('dialog', { name: 'Confirm it is you' });
    await who.waitFor();
    await tom.keyboard.press('Escape');
    await renewing.getByRole('alert').waitFor();
    expect(await works(first)).toBe(200); // Nothing has ended without a new one
    await renewing.getByRole('button', { name: 'New link' }).click();
    await who.getByLabel('Password').fill(PASSWORD);
    await who.getByRole('button', { name: 'Confirm' }).click();
    await dialog.getByText('The new link is ready').waitFor();
    const second = await dialog.getByLabel('Link', { exact: true }).inputValue();
    expect([await works(first), await works(second)]).toEqual([404, 200]);

    await dialog.getByRole('switch').click();
    const stopping = tom.getByRole('dialog', { name: 'Stop sharing?' });
    await stopping.getByRole('button', { name: 'Cancel' }).click();
    expect(await dialog.getByRole('switch').isChecked()).toBe(true);
    await dialog.getByRole('switch').click();
    await stopping.getByRole('button', { name: 'Stop sharing' }).click();
    await dialog.getByText('The link no longer works.').waitFor();
    expect(await dialog.getByRole('switch').isChecked()).toBe(false);
    expect(await works(second)).toBe(404);
  });

  it('says so when a choice about the look could not be saved', async () => {
    const said = 'it could not be saved to your account';
    await tom.goto(`${web.url}/settings/appearance`);
    const works = web.fail(/account\/preferences/);
    await tom.getByRole('radio', { name: /^Compact/ }).click();
    await tom.getByText(said).waitFor();
    works();
    await button(tom, 'Save again').click();
    await tom.getByText(said).waitFor({ state: 'detached' });
    await tom.reload();
    expect(await tom.getByRole('radio', { name: /^Compact/ }).getAttribute('aria-checked')).toBe('true');
  });

  it('follows the rules an administrator sets', async () => {
    const admin = await visit('admin');
    await admin.goto(`${web.url}/admin/sharing`);
    await admin.getByLabel('Links need a password').check();
    await button(admin, 'Save').click();
    await admin.getByText('Saved.').waitFor();
    await shot(admin, 'sharing-rules');
    await tom.goto(`${web.url}/files`);
    await button(tom, 'Share plan.txt').click();
    const dialog = tom.getByRole('dialog', { name: 'Share “plan.txt”' });
    await dialog.getByRole('switch').check();
    await dialog.getByText('Required by your server').waitFor();
    await button(tom, 'Create link').click();
    expect(await dialog.getByLabel('Password').evaluate((e: HTMLInputElement) => e.validity.valueMissing)).toBe(true); // Refused before anything is sent
    await button(tom, 'Done').click();
    await admin.getByLabel('People may make links').uncheck();
    await button(admin, 'Save').click();
    await admin.getByText('All existing links stop at once').waitFor();
    await tom.reload();
    await button(tom, 'Share plan.txt').click();
    await dialog.getByText('Turned off on this server').waitFor();
    await admin.context().close();
  });

  it('finds an item by an address that fits wherever it lies, for the app and for file managers', async () => {
    const all = await tom.evaluate(async () => (await (await fetch('/api/v1/files')).json()).items as Array<{ id: string; name: string }>);
    const id = (name: string) => all.find((i) => i.name === name)!.id;
    const inside = await tom.evaluate(async (folder) => (await (await fetch(`/api/v1/files?folder=${folder}`)).json()).items[0].id as string, id('Holiday'));
    await tom.goto(`${web.url}/item/${id('plan.txt')}?show=versions`);
    await tom.getByRole('list', { name: 'Versions' }).getByRole('listitem').first().waitFor();
    expect(new URL(tom.url()).pathname + new URL(tom.url()).search).toBe('/files');
    await tom.goto(`${web.url}/item/${id('plan.txt')}?show=share`);
    await tom.getByRole('dialog', { name: 'Share “plan.txt”' }).waitFor();
    await tom.goto(`${web.url}/item/${id('Holiday')}`);
    await tom.waitForURL(`**/files/${id('Holiday')}`);
    await tom.goto(`${web.url}/item/${inside}`);
    await tom.getByRole('dialog', { name: /beach.txt/ }).getByText('sand').waitFor();
    await tom.goto(`${web.url}/item/00000000-0000-4000-8000-000000000000`);
    await tom.getByRole('alert').waitFor();

    // The same address for somebody it is shared with, and nothing for somebody else
    const lena = await visit('lena');
    await lena.goto(`${web.url}/item/${inside}?show=share`);
    await lena.getByText('can only be shared by its owner').waitFor();
    expect(new URL(lena.url()).pathname).toBe(`/shared/${id('Holiday')}`);
    await lena.goto(`${web.url}/item/${id('plan.txt')}?show=versions`);
    await lena.getByRole('alert').waitFor();
    expect(await lena.getByText('plan.txt').count()).toBe(0);
    // Only the file itself is shared, so there is no folder that could be opened
    await tom.goto(`${web.url}/item/${id('plan.txt')}?show=share`);
    const single = tom.getByRole('dialog', { name: 'Share “plan.txt”' });
    await single.getByLabel('Name or workspace').fill('lena');
    await single.getByRole('button', { name: /lena/ }).click();
    await single.getByText('Shared with lena.').waitFor();
    await lena.goto(`${web.url}/item/${id('plan.txt')}?show=share`);
    await lena.getByText('can only be shared by them').waitFor();
    await lena.getByRole('list', { name: 'Shared items' }).getByText('plan.txt').waitFor();
    await lena.context().close();
  });

  it('fits on a phone', async () => {
    await tom.setViewportSize({ width: 375, height: 700 });
    for (const url of ['/files', '/shared', '/shared?view=by-me']) {
      await tom.goto(`${web.url}${url}`);
      await tom.waitForLoadState('networkidle');
      expect(await tom.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), url).toBe(true);
    }
    await tom.goto(`${web.url}/files`);
    await button(tom, 'Share Holiday').click();
    await tom.getByRole('dialog').getByText('lena').first().waitFor();
    await shot(tom, 'share-phone');
    expect(await tom.getByRole('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth)).toBe(true);
  });
});
