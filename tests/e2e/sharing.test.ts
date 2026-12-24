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
  const downloaded = async (page: Page, name: string | RegExp) => {
    const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name }).click()]);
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
    await tom.getByRole('link', { name: 'plan.txt' }).waitFor();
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
});
