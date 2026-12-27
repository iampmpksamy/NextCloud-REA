import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { INestApplicationContext } from '@nestjs/common';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../apps/api/src/config';
import { AuthService } from '../../apps/api/src/modules/auth/auth.controller';
import { WorkerService } from '../../apps/api/src/modules/backup/worker.service';
import { createWorker } from '../../apps/api/src/worker';
import { PASSWORD, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

interface Machine {
  server: TestServer;
  web: TestWeb;
  stop(): Promise<void>;
}

describe('Backup and restore in the browser', () => {
  let disk: string;
  let browser: Browser;
  const machines: Machine[] = [];
  const problems: string[] = [];
  let key = '';

  const machine = async (people?: string[]): Promise<Machine> => {
    const server = await startServer(people ? { people } : {});
    await server.app.listen(0, '127.0.0.1');
    const web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    const app: INestApplicationContext = await createWorker(loadConfig({ nodeEnv: 'test', databaseUrl: server.storage.databaseUrl, dataDir: server.storage.dataDir }));
    const worker = app.get(WorkerService);
    const running = worker.run(() => Promise.resolve());
    const m: Machine = {
      server,
      web,
      async stop() {
        worker.stop();
        await running;
        await app.close();
        await web.close();
        await server.close();
      }
    };
    machines.push(m);
    return m;
  };
  const visit = async (address: string): Promise<Page> => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    page.on('console', (m) => {
      if (/Content Security Policy/i.test(m.text())) problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(address);
    return page;
  };
  const shot = async (page: Page, name: string) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
  };
  const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
  const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });
  const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });

  beforeAll(async () => {
    disk = await fs.mkdtemp(path.join(os.tmpdir(), 'dainas-disk-'));
    process.env['BACKUP_FOLDER'] = disk;
    process.env['BACKUP_ON_SAME_DISK'] = 'true';
    browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
  });
  afterAll(async () => {
    await browser?.close();
    await Promise.all(machines.map((m) => m.stop()));
    await fs.rm(disk, { recursive: true, force: true });
    expect(problems).toEqual([]);
  });

  it('sets up disk, key and time, and makes the first backup', async () => {
    const { web } = await machine(['meera', 'tom']);
    const page = await visit(`${web.url}/sign-in`);
    await field(page, 'Username').fill('meera');
    await field(page, 'Password').fill(PASSWORD);
    await button(page, 'Sign in').click();
    await heading(page, 'Hello, meera').waitFor();
    await page.goto(`${web.url}/files`);
    await page.getByLabel('Choose files to upload').setInputFiles({ name: 'kept.txt', mimeType: 'text/plain', buffer: Buffer.from('kept') });
    await page.getByRole('link', { name: 'kept.txt', exact: true }).waitFor();

    await page.goto(`${web.url}/admin/backup`);
    await heading(page, 'There is no backup yet').waitFor();
    expect(await button(page, 'Back up now').isDisabled()).toBe(true);
    await page.getByRole('link', { name: 'Set up the backup' }).click();
    expect(await button(page, 'Make the recovery key').isDisabled()).toBe(true);
    await button(page, 'Use this disk').click();
    await page.getByText('This disk is used for backups now.').waitFor();
    await button(page, 'Make the recovery key').click();
    key = (await page.locator('#recovery-key').innerText()).trim();
    expect(key).toMatch(/^([A-Z0-9]{4}-){5}[A-Z0-9]{4}$/);
    expect(await button(page, 'Turn the daily backup on').isDisabled()).toBe(true);
    await shot(page, 'backup-key');
    await field(page, 'Type the last group to show that you saved it').fill('AAAA');
    await button(page, 'I have saved it').click();
    await page.getByText('This is not the last group').waitFor();
    await field(page, 'Type the last group to show that you saved it').fill(key.slice(-4));
    await button(page, 'I have saved it').click();
    await page.getByText('The recovery key is confirmed.').waitFor();
    expect(await page.locator('#recovery-key').count()).toBe(0);
    await field(page, 'Time').selectOption({ label: '03:00' });
    await button(page, 'Turn the daily backup on').click();
    await page.getByText('The daily backup is on.').waitFor();

    await page.getByRole('link', { name: 'Back to Backup' }).click();
    await button(page, 'Back up now').click();
    const list = page.getByRole('list', { name: 'Backups' });
    await list.getByText('Complete').waitFor();
    await list.getByRole('button', { name: /^Check the backup/ }).click();
    await list.getByText('· checked').waitFor();
    await shot(page, 'backup');

    // The worker begins a check by itself in the moment before somebody presses the button
    const { pool } = machines[0]!.server.storage;
    const active = async () => (await pool.query(`SELECT 1 FROM jobs WHERE state IN ('queued', 'running')`)).rowCount;
    await expect.poll(async () => (await pool.query(`SELECT 1 FROM jobs WHERE kind = 'test_copy' AND state = 'done'`)).rowCount, { timeout: 30_000 }).toBe(1);
    await expect.poll(active, { timeout: 30_000 }).toBe(0);
    await pool.query('UPDATE backups SET checked_at = NULL');
    await page.reload();
    await list.getByRole('button', { name: /^Check the backup/ }).waitFor();
    expect(await list.getByText('· checked').count()).toBe(0);
    await pool.query(`INSERT INTO jobs (kind, state, started_at) VALUES ('check', 'running', NOW())`);
    await list.getByRole('button', { name: /^Check the backup/ }).click();
    await page.getByText('This is running already.').waitFor();
    await page.getByText('Reading a backup again').waitFor();
    await pool.query('UPDATE backups SET checked_at = NOW()');
    await pool.query(`UPDATE jobs SET state = 'done', finished_at = NOW() WHERE state = 'running'`);
    await list.getByText('· checked').waitFor();
    await page.getByText('This is running already.').waitFor({ state: 'hidden' });

    await page.setViewportSize({ width: 360, height: 740 });
    for (const address of ['/admin/backup', '/admin/backup/settings']) {
      await page.goto(web.url + address);
      await page.locator('h1').waitFor();
      expect(await page.evaluate(() => document.documentElement.scrollWidth), address).toBeLessThanOrEqual(360);
    }
    await page.context().close();
  });

  it('goes back to that state on the running server, and shows first what would be gone', async () => {
    const { web } = machines[0]!;
    const page = await visit(`${web.url}/sign-in`);
    await field(page, 'Username').fill('meera');
    await field(page, 'Password').fill(PASSWORD);
    await button(page, 'Sign in').click();
    await heading(page, 'Hello, meera').waitFor();
    await page.goto(`${web.url}/files`);
    await page.getByLabel('Choose files to upload').setInputFiles({ name: 'later.txt', mimeType: 'text/plain', buffer: Buffer.from('later') });
    await page.getByRole('link', { name: 'later.txt', exact: true }).waitFor();
    await page.goto(`${web.url}/admin/backup`);
    const restore = page.getByRole('list', { name: 'Backups' }).getByRole('button', { name: /^Restore the backup/ });
    await expect.poll(() => restore.isEnabled(), { timeout: 15_000 }).toBe(true); // The first restore test runs by itself
    await page.getByText('Passed. Repeated every month').waitFor();
    await restore.click();
    await page.getByText('Check passed: 1 file, every checksum matches').waitFor({ timeout: 15_000 });
    await page.getByText('1 file or folder by 1 person').waitFor();
    await button(page, 'Show the change').click();
    await page.getByRole('list', { name: 'Changes since the backup' }).getByText('later.txt').waitFor();
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download the list').click()]);
    expect(await fs.readFile(await download.path(), 'utf8')).toContain('"meera","","later.txt","New"');
    expect(await button(page, 'Replace the server').isDisabled()).toBe(true);
    await shot(page, 'copy');
    const copyAddress = page.url();
    await field(page, 'Type the server name to confirm').fill(await page.locator('#server-name-hint').innerText());
    await button(page, 'Replace the server').click();
    const again = page.getByRole('dialog');
    await again.getByLabel('Password', { exact: true }).fill(PASSWORD, { timeout: 15_000 });
    await shot(page, 'copy-sign-in');
    await again.getByRole('button', { name: 'Sign in again' }).click();
    await page.getByText('is still kept, and needs space').waitFor({ timeout: 15_000 });
    await shot(page, 'backup-replaced');
    await page.goto(`${web.url}/files`);
    await page.getByRole('link', { name: 'kept.txt', exact: true }).waitFor();
    expect(await page.getByRole('link', { name: 'later.txt', exact: true }).count()).toBe(0);
    await page.goto(`${web.url}/admin/backup/restores/replaced`);
    await button(page, 'Put it back').waitFor();
    await shot(page, 'replaced');
    await page.setViewportSize({ width: 360, height: 740 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth), copyAddress).toBeLessThanOrEqual(360);
    await shot(page, 'replaced-phone');
    await button(page, 'Delete it').click();
    await button(page, 'Delete now').click();
    await heading(page, 'Backup and restore').waitFor({ timeout: 15_000 });
    await expect.poll(() => page.getByText('is still kept').count()).toBe(0);
    await page.context().close();
  });

  it('brings everything onto a new machine, and asks who may still come in', async () => {
    const { web, server } = await machine();
    const page = await visit(web.url);
    await page.getByRole('link', { name: 'Restore from a backup instead' }).click();
    const code = () => (server.app.get(AuthService) as unknown as { setupCode: string }).setupCode;
    await field(page, 'Setup code of this machine').fill(code());
    await button(page, 'Look for backups').click();
    await page.getByLabel('Recovery key 1').fill('AAAA-BBBB');
    await shot(page, 'restore-choose');
    await button(page, 'Check and restore').click();
    await page.getByRole('alert').getByText('check for a typing mistake').waitFor();
    await page.getByLabel('Recovery key 1').fill(key.toLowerCase());
    await button(page, 'Check and restore').click();
    await heading(page, 'Who may still have access?').waitFor({ timeout: 20_000 });
    await shot(page, 'restore-access');

    // Somebody else at that moment
    const other = await visit(`${web.url}/files`);
    await other.getByText('is not open yet').waitFor();
    await shot(other, 'restore-other-browser');
    await other.context().close();

    await page.reload(); // This browser goes on where it was
    await heading(page, 'Who may still have access?').waitFor();
    await page.getByLabel('Keep tom').uncheck();
    expect(await page.getByLabel('Keep meera').isDisabled()).toBe(true);
    await field(page, 'New password for this account').fill('after the restore');
    await button(page, 'Open the server').click();
    await field(page, 'Username').fill('meera');
    await field(page, 'Password').fill('after the restore');
    await button(page, 'Sign in').click();
    await heading(page, 'Hello, meera').waitFor();
    await page.goto(`${web.url}/files`);
    await page.getByRole('link', { name: 'kept.txt', exact: true }).waitFor();
    const { rows } = await server.storage.pool.query(`SELECT disabled_at IS NOT NULL AS off FROM users WHERE username = 'tom'`);
    expect(rows[0].off).toBe(true);
    await page.context().close();
  });
});
