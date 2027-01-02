import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, names, put } from '../helpers/machine';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

describe('Choosing between two versions in the browser', () => {
  let server: TestServer;
  let web: TestWeb;
  let browser: Browser;
  let tom: Person;
  let p: Page;
  const problems: string[] = [];
  const button = (name: string | RegExp) => p.getByRole('button', { name, exact: typeof name === 'string' });
  const link = (name: string) => p.getByRole('link', { name, exact: true });
  const SECOND = 'plan (conflicted copy OFFICE-PC 2026-12-28 101500).txt';
  const shot = async (name: string) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await p.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
  };
  const pair = async (where: string) => {
    const parentId = String((await call(tom, 'post', '/files/folders', { parentId: null, name: where }).expect(201)).body.id);
    const original = await put(tom, 'plan.txt', 'from the server', { parentId });
    return { parentId, original, copy: await put(tom, SECOND, 'from the device!', { parentId }) };
  };

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    browser = await chromium.launch();
    tom = await server.signIn('tom');
    p = await (await browser.newContext({ viewport: { width: 1366, height: 820 } })).newPage();
    p.setDefaultTimeout(8000);
    p.on('pageerror', (e) => problems.push(e.message));
    await p.goto(`${web.url}/home`);
    await p.getByLabel('Username').fill('tom');
    await p.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await button('Sign in').click();
    await p.getByRole('heading', { name: 'Hello, tom' }).waitFor();
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await server?.close();
  });

  it('shows both, chooses nothing by itself, and keeps the other one as an older version', async () => {
    const { parentId, original } = await pair('Garden');
    await p.reload();
    await p.getByText('1 file was changed in two places at once').waitFor();
    await link('Compare').click();
    await link('Compare the versions of plan.txt').click();
    await p.getByRole('heading', { name: 'Choose a version' }).waitFor();
    expect(await p.getByRole('region').allInnerTexts()).toEqual([expect.stringMatching(/^From OFFICE-PC[^]*tom[^]*16 B/), expect.stringMatching(/^On the server[^]*tom[^]*15 B/)]);
    expect(await p.getByRole('radio', { checked: true }).count()).toBe(0);
    expect(await button('Apply').isDisabled()).toBe(true);
    await shot('conflict-choose');
    await button('Open this version: From OFFICE-PC').click();
    await p.getByText('from the device!').waitFor();
    await p.keyboard.press('ArrowRight');
    await p.getByText('from the server', { exact: true }).waitFor();
    await p.keyboard.press('Escape');

    await p.getByRole('radio', { name: /^Keep the version from OFFICE-PC/ }).check();
    await button('Apply').click();
    await p.getByRole('heading', { name: 'Your choice is saved' }).waitFor();
    await shot('conflict-done');
    await link('Back to the folder').click();
    await link('plan.txt').waitFor();
    expect(p.url()).toContain(`/files/${parentId}`);
    expect(await names(tom, `?folder=${parentId}`)).toEqual(['plan.txt']);
    expect((await call(tom, 'get', `/files/${original.id}/content`).expect(200)).text).toBe('from the device!');
    expect((await call(tom, 'get', `/files/${original.id}/versions`).expect(200)).body.items).toHaveLength(2);
  });

  it('is opened from the list, and compares again when one version has changed', async () => {
    const { parentId, original } = await pair('House');
    await p.goto(`${web.url}/files/${parentId}`);
    await link(`Compare versions: ${SECOND}`).click();
    await p.getByRole('radio', { name: /^Keep both/ }).check();
    await put(tom, 'plan.txt', 'newer than that one', { parentId, replaces: original.versionId });
    await button('Apply').click();
    await p.getByText('One of the versions has just changed. Compare them again.').waitFor();
    await p.getByRole('region', { name: 'On the server' }).getByText('19 B').waitFor();
    expect(await button('Apply').isDisabled()).toBe(true);
    await p.getByRole('radio', { name: /^Keep both/ }).check();
    await button('Apply').click();
    await p.getByRole('heading', { name: 'Both versions are kept' }).waitFor();
    expect(await p.getByRole('list', { name: 'Files kept' }).innerText()).toContain(SECOND);
    await link('Back to the folder').click();
    await link('plan.txt').waitFor();
    expect(await link(`Compare versions: ${SECOND}`).count()).toBe(0);
    await p.goto(`${web.url}/files/conflicts`);
    await p.getByText('Nothing to decide.').waitFor();
    expect(problems).toEqual([]);
  });
});
