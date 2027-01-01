import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call } from '../helpers/machine';
import { startServices, type TestServices } from '../helpers/services';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { startOfficeFront, startWeb, type TestWeb } from '../helpers/web';

/** A real Collabora, see tests/helpers/collabora.sh */
const office = process.env['TEST_OFFICE_URL'];
if (!office) console.warn('The office server is not tested: TEST_OFFICE_URL is not set.');

describe.skipIf(!office)('Documents in the browser', () => {
  let server: TestServer;
  let services: TestServices;
  let front: Awaited<ReturnType<typeof startOfficeFront>>;
  let web: TestWeb;
  let browser: Browser;
  let page: Page;
  let tom: Person;
  let lena: Person;
  const problems: string[] = [];
  const shot = async (name: string, on = page) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await on.screenshot({ path: path.join(dir, `office-${name}.png`) });
  };
  const signIn = async (who: string) => {
    const p = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-GB' })).newPage();
    p.setDefaultTimeout(20_000);
    p.on('pageerror', (e) => problems.push(e.message));
    await p.goto(`${web.url}/files`);
    await p.getByLabel('Username').fill(who);
    await p.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    await p.getByRole('navigation', { name: 'Folder path' }).waitFor();
    return p;
  };
  const status = (on = page) => on.getByRole('dialog').getByRole('status');
  const ready = (on = page) => status(on).getByText('All changes saved').waitFor({ timeout: 40_000 });
  const type = async (text: string, on = page) => {
    await on.frameLocator('iframe[title="Editor"]').locator('#document-canvas').click({ position: { x: 400, y: 200 } });
    await on.keyboard.type(text, { delay: 20 });
  };
  /** The text of a document as it lies in Files now */
  const stored = async (id: string, part = 'word/document.xml') => {
    const data = (await tom.agent.get(`/api/v1/files/${id}/content`).buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (d: Buffer) => parts.push(d));
      res.on('end', () => done(null, Buffer.concat(parts)));
    })).body as Buffer;
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-doc-')), 'x.docx');
    fs.writeFileSync(file, data);
    return data.length ? execFileSync('unzip', ['-p', file, part]).toString().replace(/<[^>]+>/g, '') : '';
  };

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    front = await startOfficeFront(office!, 13100);
    services = await startServices(server, { port: 13100, office: { url: office!, address: front.url } });
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port, '127.0.0.1', 0, services.port, front.url);
    browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
    [tom, lena] = [await server.signIn('tom'), await server.signIn('lena')];
    page = await signIn('tom');
  }, 90_000);
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await front?.close();
    await services?.close();
    await server?.close();
  });

  const create = async (kind: string, name: string) => {
    await page.getByRole('button', { name: 'New document' }).click();
    await page.getByLabel('Kind').selectOption({ label: kind });
    await page.getByRole('textbox', { name: 'Name' }).fill(name);
    await page.getByRole('button', { name: 'Create' }).click();
  };
  const back = async (on = page) => {
    await on.getByRole('button', { name: 'Back' }).click();
    await on.getByRole('dialog').waitFor({ state: 'detached' });
  };
  const idOf = async (name: string) => ((await call(tom, 'get', '/files').expect(200)).body.items as Array<{ id: string; name: string }>).find((i) => i.name === name)!.id;

  it('makes a new document, changes it and stores it when the person leaves', async () => {
    await create('Text document (Word)', 'Plan');
    await ready();
    await shot('open');
    // Only what is ours: the editor is a page of somebody else
    await page.evaluate(fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8'));
    const found = await page.evaluate(() => (window as unknown as { axe: { run(o: object): Promise<{ violations: Array<{ id: string; nodes: unknown[] }> }> } }).axe.run({ iframes: false, runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } } as object));
    expect(found.violations.map((v) => v.id)).toEqual([]);
    await type('Access road proposal');
    await status().getByText('Not saved yet').waitFor();
    await shot('typed');
    await back();
    expect(await stored(await idOf('Plan.docx'))).toContain('Access road proposal');
    // And from the list
    await page.getByRole('link', { name: 'Plan.docx', exact: true }).click();
    await ready();
    await back();
  }, 120_000);

  it('does not make a document without a name, or a second one with the same', async () => {
    await create('Text document (Word)', ' ');
    await page.getByRole('alert').getByText('Give it a name').waitFor();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await create('Text document (Word)', 'plan.docx');
    await page.getByRole('alert').getByText('is already here').waitFor();
    await page.getByRole('button', { name: 'Cancel' }).click();
  }, 30_000);

  it.each([['Spreadsheet (Excel)', 'Costs.xlsx', 'xl/workbook.xml'], ['Presentation (PowerPoint)', 'Pitch.pptx', 'ppt/presentation.xml']])('makes a %s', async (kind, name, part) => {
    await create(kind, name);
    await ready();
    await shot(name);
    await type('12');
    await page.keyboard.press(name.endsWith('xlsx') ? 'Enter' : 'Escape');
    if (name.endsWith('xlsx')) {
      await status().getByText('Not saved yet').waitFor();
      await back();
      expect(await stored(await idOf(name), part)).toBeDefined();
    } else await back();
  }, 60_000);

  it('lets two people work in it together, and shows who is there', async () => {
    const id = await idOf('Plan.docx');
    await call(tom, 'post', '/shares', { kind: 'person', itemId: id, userId: lena.id, rights: 'edit' }).expect(201);
    const other = await signIn('lena');
    await page.getByRole('link', { name: 'Plan.docx', exact: true }).click();
    await ready();
    await other.goto(`${web.url}/office/${id}`);
    await ready(other);
    await page.getByRole('list', { name: 'Here now' }).getByText('lena', { exact: false }).first().waitFor();
    await shot('together');
    await type('Lena was here. ', other);
    await status(page).getByText('Not saved yet').waitFor();
    await back(other).catch(() => undefined);
    await back();
    expect(await stored(id)).toContain('Lena was here.');
    await other.context().close();
  }, 120_000);

  it('only shows it to somebody who may not change it', async () => {
    const id = await idOf('Costs.xlsx');
    await call(tom, 'post', '/shares', { kind: 'person', itemId: id, userId: lena.id, rights: 'view' }).expect(201);
    const other = await signIn('lena');
    await other.goto(`${web.url}/office/${id}`);
    await status(other).getByText('Only for viewing').waitFor();
    await page.getByRole('link', { name: 'Costs.xlsx', exact: true }).click();
    await ready();
    await type('34');
    await page.keyboard.press('Enter');
    await status().getByText('Not saved yet').waitFor();
    // Nothing of theirs can be lost, so nothing holds them
    expect(await status(other).innerText()).toBe('Only for viewing');
    await back(other);
    await back();
    await other.goto(`${web.url}/office/${id}`);
    await status(other).getByText('Only for viewing').waitFor();
    await shot('view', other);
    await other.context().close();
  }, 60_000);

  it('ends the work of somebody who has lost the file, while others go on', async () => {
    const id = await idOf('Plan.docx');
    const other = await signIn('lena');
    await other.goto(`${web.url}/office/${id}`);
    await ready(other);
    await page.getByRole('link', { name: 'Plan.docx', exact: true }).click();
    await ready();
    const here = page.getByRole('list', { name: 'Here now' }).getByRole('listitem');
    await expect.poll(() => here.count()).toBe(2);
    const [share] = (await call(tom, 'get', `/shares?item=${id}`).expect(200)).body.items as Array<{ id: string }>;
    await call(tom, 'delete', `/shares/${share!.id}`).expect(204);
    await expect.poll(() => here.count(), { timeout: 15_000 }).toBe(1);
    await type('Only Tom. ');
    await status().getByText('Not saved yet').waitFor();
    await shot('thrown-out', other);
    await back();
    expect(await stored(id)).toContain('Only Tom.');
    await other.context().close();
  }, 90_000);

  it('follows when somebody may only look from now on', async () => {
    const id = await idOf('Plan.docx');
    const { id: share } = (await call(tom, 'post', '/shares', { kind: 'person', itemId: id, userId: lena.id, rights: 'edit' }).expect(201)).body;
    const other = await signIn('lena');
    await other.goto(`${web.url}/office/${id}`);
    await ready(other);
    await call(tom, 'patch', `/shares/${share}`, { rights: 'view' }).expect(200);
    await status(other).getByText('Only for viewing').waitFor({ timeout: 40_000 });
    await other.context().close();
  }, 90_000);

  it('keeps what somebody writes while our part is started again', async () => {
    const id = await idOf('Plan.docx');
    await page.getByRole('link', { name: 'Plan.docx', exact: true }).click();
    await ready();
    await type('Written before the update. ');
    await status().getByText('Not saved yet').waitFor();
    await services.close();
    await new Promise((r) => setTimeout(r, 8000));
    services = await startServices(server, { port: 13100, office: { url: office!, address: front.url } });
    await expect.poll(() => stored(id), { timeout: 60_000, interval: 1000 }).toContain('Written before the update.');
    await page.reload();
    await ready();
    await back();
  }, 150_000);

  it('says when the last changes could not be stored', async () => {
    await page.getByRole('link', { name: 'Plan.docx', exact: true }).click();
    await ready();
    await type('Lost words');
    await status().getByText('Not saved yet').waitFor();
    // Our part that takes the file from the editor is gone
    await services.close();
    await page.getByRole('button', { name: 'Back' }).click();
    await page.getByRole('alert').getByText('could not be saved').waitFor({ timeout: 30_000 });
    await shot('unsaved');
    // Three times Escape closes a dialog in Chromium, but not this one
    await page.getByRole('button', { name: 'Back' }).focus();
    for (let i = 0; i < 4; i++) await page.keyboard.press('Escape');
    await page.getByRole('dialog', { name: 'Document Plan.docx' }).waitFor();
    await page.getByRole('button', { name: 'Leave without them' }).click();
    await page.getByRole('navigation', { name: 'Folder path' }).waitFor();
    expect(problems).toEqual([]);
  }, 90_000);
});
