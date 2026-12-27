import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PASSWORD, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

describe('More pages when something goes wrong', () => {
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
  const api = (p: Page, url: string) => p.evaluate(async (u) => (await fetch(`/api/v1${u}`)).json(), url);
  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    browser = await chromium.launch();
  });
  afterEach(() => web.release());
  afterAll(async () => { await browser?.close(); await web?.close(); await server?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

  it('two quick clicks make one workspace', async () => {
    const p = await visit('admin');
    await p.goto(`${web.url}/settings/workspaces`);
    await button(p, 'New workspace').click();
    await p.locator('#workspace-name').fill('Twice');
    web.slow(/\/workspaces$/, 400);
    await button(p, 'Create workspace').dblclick();
    await p.waitForTimeout(2000);
    const all = (await api(p, '/spaces')).items.filter((s: { name: string }) => s.name === 'Twice').length;
    expect(all).toBe(1);
  });

  it('a limit that is no number is not saved as no limit', async () => {
    const p = await visit('admin');
    await p.goto(`${web.url}/admin/people`);
    await p.getByRole('link', { name: 'Edit lena' }).click();
    await p.locator('#person-quota').fill('5');
    await button(p, 'Save').click();
    await p.getByText('Saved.').waitFor();
    await p.locator('#person-quota').click();
    await p.keyboard.press('End');
    await p.keyboard.type('e'); 
    await button(p, 'Save').click();
    await p.getByText('needs a number').waitFor();
    expect((await api(p, '/admin/users')).items.find((u: { username: string }) => u.username === 'lena').quotaBytes).toBe(5e9);
  });

  it('an end date without days is not saved as no end date', async () => {
    const p = await visit('admin');
    await p.goto(`${web.url}/admin/sharing`);
    await p.getByLabel('Longest time, in days').fill('');
    await button(p, 'Save').click();
    await p.getByText('needs a whole number').waitFor();
    expect((await api(p, '/shares/policy')).maxDays).not.toBeNull();
  });

  it('one lost answer does not end the watching of a backup', async () => {
    const p = await visit('admin');
    let n = 0;
    await p.route(/admin\/backups$/, async (r) => { n += 1;
    const real = await (await r.fetch()).json();
    if (n === 3) return r.fulfill({ status: 502, body: 'bad gateway' });
      return r.fulfill({ json: { ...real, disk: { id: 'x' }, key: { number: 1, confirmed: true }, running: n < 6 ? { id: 'j', kind: 'create', state: 'running', progress: `step ${n}`, error: null } : null } }); });
    await p.goto(`${web.url}/admin/backup`);
    await expect.poll(() => n, { timeout: 15_000 }).toBeGreaterThan(5);
    await expect.poll(() => button(p, 'Back up now').isEnabled(), { timeout: 5000 }).toBe(true);
  });

  it('a workspace folder opened from Shared stays in its workspace', async () => {
    const p = await visit('tom');
    const ws = await p.evaluate(async () => { const s = await (await fetch('/api/v1/auth/session')).json(); return (await fetch('/api/v1/workspaces', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': s.csrfToken }, body: JSON.stringify({ name: 'Team19', kind: 'business' }) })).json(); });
    await p.goto(`${web.url}/w/${ws.id}/files`);
    await button(p, 'New folder').waitFor();
    await folder(p, 'Plans');
    await p.getByRole('link', { name: 'Plans', exact: true }).click();
    await p.getByText('This folder is empty').waitFor();
    await upload(p, 'p19.txt');
    await p.goto(`${web.url}/w/${ws.id}/files`);
    await button(p, 'Share Plans').click();
    await p.getByLabel('Name or workspace').fill('lena');
    await p.getByRole('button', { name: /lena/ }).first().click();
    await p.getByText('Shared with lena.').waitFor();
    await p.goto(`${web.url}/shared?view=by-me`);
    await p.getByRole('link', { name: 'Plans' }).click();
    await p.getByRole('link', { name: 'p19.txt', exact: true }).waitFor();
    await button(p, 'Select p19.txt').count();
    await p.getByLabel('Select p19.txt').check();
    await button(p, 'Tags').click();
    await p.getByLabel('New tag').fill('urgent');
    await button(p, 'Save').click();
    await p.waitForTimeout(800);
    expect((await api(p, '/tags')).items.map((t: { name: string; space: { kind: string } }) => `${t.name}:${t.space.kind}`)).toEqual(['urgent:business']);
    expect(p.url()).toContain(`/w/${ws.id}/files/`);
    expect(await p.getByRole('cell', { name: 'Only you' }).count()).toBe(0);
  });

  it('a public link shows the folder that was opened last, and survives a passing failure', async () => {
    const p = await visit('tom');
    await folder(p, 'Pub');
    await p.getByRole('link', { name: 'Pub', exact: true }).click();
    await p.getByText('This folder is empty').waitFor();
    await folder(p, 'slow one');
    await folder(p, 'quick one');
    const ids = Object.fromEntries((await api(p, `/files?folder=${p.url().split('/').at(-1)}`)).items.map((i: { name: string; id: string }) => [i.name, i.id]));
    await p.goto(`${web.url}/files`);
    await button(p, 'Share Pub').click();
    await p.getByRole('switch').check();
    await p.waitForTimeout(300); 
    if (!(await p.locator('#link-end').inputValue())) await p.locator('#link-end').fill(new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10));
    await button(p, 'Create link').click();
    const address = await p.getByLabel('Link', { exact: true }).inputValue();
    const g = await visit();
    await g.goto(address);
    await button(g, 'slow one').waitFor();
    web.slow(new RegExp(`folder=${ids['slow one']}`), 1200);
    await button(g, 'slow one').click();
    await button(g, 'quick one').click();
    await g.waitForTimeout(500);
    const soon = await g.getByRole('navigation').innerText();
    await g.waitForTimeout(1500);
    expect(soon).toContain('quick one');
    expect(await g.getByRole('navigation').innerText()).toBe(soon);
    web.release();
    web.fail(/\/public\/[^/]+\/files$/);
    await g.reload();
    await g.waitForTimeout(800);
    await g.getByText('Something went wrong.').waitFor();
    expect(await g.getByText('This link does not work').count()).toBe(0);
  });

  it('closing the question to sign in pauses the uploads', async () => {
    const p = await visit('tom');
    await p.context().clearCookies();
    await p.getByLabel('Choose files to upload').setInputFiles([1, 2, 3, 4, 5, 6].map((n) => file(`s${n}.txt`, `session ${n}`)));
    const box = p.getByRole('dialog', { name: 'Your session ended' });
    let times = 0;
    while (times < 10 && (await box.waitFor({ timeout: 2500 }).then(() => true, () => false))) {
      times += 1;
      await p.keyboard.press('Escape');
      await p.waitForTimeout(150);
    }
    expect(times).toBe(1);
  });

  it('a half sent upload is still there after signing in again', async () => {
    const p = await visit('tom');
    let first = true;
    const big = path.join(tmp, 'big10.bin');
    fs.writeFileSync(big, Buffer.alloc(20 * 1024 * 1024, 7));
    await p.route(/uploads\/[^/]+\?offset=8388608/, async (r) => {
      if (!first) return r.continue();
      first = false;
      await p.context().clearCookies();
      await r.continue({ headers: { ...r.request().headers(), cookie: '' } });
    });
    await p.getByLabel('Choose files to upload').setInputFiles(big);
    const box = p.getByRole('dialog', { name: 'Your session ended' });
    await box.waitFor({ timeout: 40_000 }); // After the first 8 MB
    const before = (await server.storage.pool.query('SELECT count(*)::int AS n FROM uploads')).rows[0].n;
    await p.keyboard.press('Escape');
    await box.waitFor({ state: 'hidden' });
    await p.waitForTimeout(700);
    expect(await box.isVisible()).toBe(false);
    await p.getByRole('link', { name: 'Home', exact: true }).click();
    await box.waitFor();
    await box.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await button(p, 'Sign in again').click();
    await p.waitForTimeout(1500);
    const after = (await server.storage.pool.query('SELECT count(*)::int AS n FROM uploads')).rows[0].n;
    expect(after).toBe(before);
    await p.getByRole('region', { name: 'Uploads' }).getByRole('button', { name: /^(Go on|Resume|Continue)/ }).first().click();
    await expect.poll(async () => (await server.storage.pool.query("SELECT count(*)::int AS n FROM nodes WHERE name = 'big10.bin'")).rows[0].n, { timeout: 40_000 }).toBe(1);
  }, 100_000);

  it('older entries of the log come once', async () => {
    const p = await visit('admin');
    await server.storage.pool.query("INSERT INTO audit_events (action, target) SELECT 'sign_out', 'n' || g FROM generate_series(1, 250) g");
    await p.goto(`${web.url}/admin/audit`);
    await button(p, 'Show older').waitFor();
    web.slow(/admin\/audit/, 400);
    await button(p, 'Show older').dblclick();
    await p.waitForTimeout(2000);
    const rows = await p.locator('.rows > li').allInnerTexts();
    const named = rows.map((r) => /n\d+/.exec(r)?.[0]).filter(Boolean);
    expect(named.length).toBe(new Set(named).size);
  });

  it('leaving while a workspace folder loads is not undone', async () => {
    const p = await visit('tom');
    const id = await p.evaluate(async () => {
      const t = (await (await fetch('/api/v1/auth/session')).json()).csrfToken;
      const post = async (u: string, b: object) => (await fetch('/api/v1' + u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': t }, body: JSON.stringify(b) })).json();
      const w = await post('/workspaces', { name: 'Club', kind: 'family' });
      return (await post('/files/folders', { spaceId: w.id, parentId: null, name: 'Inside' })).id;
    });
    const open = web.hold(new RegExp(`files\\?.*${id}`));
    await p.goto(`${web.url}/files/${id}`);
    await p.waitForTimeout(800);
    await p.getByRole('link', { name: 'Trash' }).first().click();
    await p.waitForURL(/trash/);
    open();
    await p.waitForTimeout(1500);
    expect(p.url()).toMatch(/trash/);
  });
});
