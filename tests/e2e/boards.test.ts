import fs from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keyOf, plusDays } from '../../apps/web/src/app/features/calendar/dates';
import { call } from '../helpers/machine';
import { startServices, type TestServices } from '../helpers/services';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

describe('Boards in the browser', () => {
  let server: TestServer;
  let services: TestServices;
  let web: TestWeb;
  let browser: Browser;
  let page: Page;
  let tom: Person;
  let team: string;
  const problems: string[] = [];
  const shot = async (name: string, on = page) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await on.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string, on = page) => on.getByRole('button', { name, exact: true });
  const list = (name: string, on = page) => on.locator('section.list').filter({ has: on.getByRole('heading', { name: new RegExp(`^${name} `) }) });
  const card = (title: string, on = page) => on.locator('.card').filter({ has: on.getByRole('button', { name: title }) }).first();
  const open = (title: string, on = page) => card(title, on).locator('.open');
  const layout = (on = page) => on.locator('section.list').evaluateAll((all) => Object.fromEntries(all.map((l) => [l.querySelector('h2')!.firstChild!.textContent!.trim(), [...l.querySelectorAll('.open')].map((c) => c.firstChild!.textContent!.trim())])));
  const shows = (what: object, on = page) => expect.poll(() => layout(on)).toMatchObject(what);
  /** What is stored, and not only shown */
  const stored = async (on = page) => {
    await on.waitForLoadState('networkidle');
    await on.reload();
    await on.locator('section.list').first().waitFor();
    return layout(on);
  };
  const signIn = async (who: string, url: string, viewport = { width: 1440, height: 900 }) => {
    const p = await (await browser.newContext({ viewport, locale: 'en-GB' })).newPage();
    p.setDefaultTimeout(8000);
    p.on('console', (m) => void (/Content Security Policy/i.test(m.text()) && problems.push(m.text())));
    p.on('pageerror', (e) => problems.push(e.message));
    await p.goto(`${web.url}${url}`);
    await p.getByLabel('Username').fill(who);
    await p.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    return p;
  };
  const add = async (to: string, title: string, on = page) => {
    await button(`Add card to ${to}`, on).click();
    await on.getByLabel('Title').fill(title);
    await button('Add', on).click();
    await open(title, on).waitFor();
  };

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    services = await startServices(server);
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port, '127.0.0.1', 0, services.port);
    browser = await chromium.launch();
    tom = await server.signIn('tom');
    team = (await call(tom, 'post', '/workspaces', { name: 'Studio', kind: 'business' }).expect(201)).body.id;
    await call(tom, 'post', `/workspaces/${team}/members`, { username: 'lena', role: 'member' }).expect(201);
    page = await signIn('tom', '/home');
  }, 60_000);
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await services?.close();
    await server?.close();
    expect(problems).toEqual([]);
  });

  it('makes a board for a workspace, and cards on it', async () => {
    await page.getByRole('link', { name: 'Boards', exact: true }).click();
    await page.getByText('No boards yet.').waitFor();
    await button('New board').click();
    await page.getByLabel('Name', { exact: true }).fill('Access road');
    await page.getByLabel('For whom').selectOption({ label: 'Everybody in Studio' });
    await button('Create').click();
    await page.getByRole('heading', { name: 'Access road' }).waitFor();
    await shows({ 'To do': [], Doing: [], Done: [] });
    for (const title of ['Order gate parts', 'Write safety plan', 'Print large plans']) await add('To do', title);
    // The keys go on with what was just made
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Print large plans');
    await open('Order gate parts').click();
    await page.getByLabel('Label').fill('Site');
    await page.getByLabel('Due').fill(plusDays(keyOf(new Date()), -1));
    await page.getByRole('checkbox', { name: 'lena' }).check();
    await page.getByLabel('Notes').fill('Two hinges');
    await shot('board-card');
    await button('Save').click();
    await card('Order gate parts').locator('.late').waitFor();
    await card('Order gate parts').getByRole('img', { name: 'lena' }).waitFor();
    await open('Order gate parts').click();
    expect([await page.getByLabel('Notes').inputValue(), await page.getByRole('checkbox', { name: 'lena' }).isChecked(), await page.getByRole('checkbox', { name: 'tom' }).isChecked()]).toEqual(['Two hinges', true, false]);
    await page.keyboard.press('Escape');
  }, 60_000);

  it('moves cards with the mouse', async () => {
    await card('Write safety plan').dragTo(list('Doing'));
    await shows({ 'To do': ['Order gate parts', 'Print large plans'], Doing: ['Write safety plan'] });
    await card('Print large plans').dragTo(card('Write safety plan'), { targetPosition: { x: 20, y: 4 } });
    await shows({ 'To do': ['Order gate parts'], Doing: ['Print large plans', 'Write safety plan'] });
    await shot('board');
    expect(await stored()).toEqual({ 'To do': ['Order gate parts'], Doing: ['Print large plans', 'Write safety plan'], Done: [] });
  }, 60_000);

  it('moves cards with the keyboard alone', async () => {
    await open('Print large plans').focus();
    await page.keyboard.press('Shift+ArrowDown');
    await shows({ Doing: ['Write safety plan', 'Print large plans'] });
    await page.keyboard.press('Shift+ArrowUp');
    await page.keyboard.press('Shift+ArrowRight');
    await shows({ Doing: ['Write safety plan'], Done: ['Print large plans'] });
    await page.getByText('“Print large plans” is in Done now, 1 of 1.').waitFor({ state: 'attached' });
    // Quickly one after the other, and nowhere further than the last list
    for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowLeft', 'ArrowLeft', 'ArrowDown']) {
      await page.keyboard.press(`Shift+${key}`);
      await expect.poll(() => page.evaluate(() => document.activeElement?.textContent?.trim())).toBe('Print large plans');
    }
    await shows({ 'To do': ['Order gate parts', 'Print large plans'], Doing: ['Write safety plan'], Done: [] });
    expect(await stored()).toEqual({ 'To do': ['Order gate parts', 'Print large plans'], Doing: ['Write safety plan'], Done: [] });
    // With the button, by its name
    await button('Move Print large plans').focus();
    await page.keyboard.press('Enter');
    await page.getByLabel('To the list').selectOption({ label: 'Doing' });
    await page.getByLabel('Place').selectOption({ label: '1, before “Write safety plan”' });
    await button('Move').click();
    await shows({ 'To do': ['Order gate parts'], Doing: ['Print large plans', 'Write safety plan'] });
  }, 60_000);

  it('puts a card back when it could not be stored', async () => {
    web.fail(/^\/api\/v1\/cards\//);
    await open('Write safety plan').focus();
    await page.keyboard.press('Shift+ArrowRight');
    await page.getByRole('alert').waitFor();
    await shows({ Doing: ['Print large plans', 'Write safety plan'], Done: [] });
    web.release();
    await button('Try again').click();
    await page.getByRole('alert').waitFor({ state: 'detached' });
    // Nothing of the server answers: what was not stored must not stay as if it were
    web.fail(/^\/api\/v1\/(cards|boards)\//);
    await open('Write safety plan').focus();
    await page.keyboard.press('Shift+ArrowRight');
    await page.getByRole('alert').waitFor();
    web.release();
    await button('Try again').click();
    await page.getByRole('alert').waitFor({ state: 'detached' });
    await shows({ Doing: ['Print large plans', 'Write safety plan'], Done: [] });
  }, 30_000);

  it('keeps the place of the keys, and what was typed', async () => {
    const at = () => page.evaluate(() => document.activeElement?.textContent?.trim());
    await open('Write safety plan').focus();
    await page.keyboard.press('Enter');
    await page.getByLabel('Title').waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(at).toBe('Write safety plan');
    await button('Move Write safety plan').click();
    await page.getByLabel('To the list').selectOption({ label: 'Done' });
    await button('Move').click();
    await expect.poll(at).toBe('Write safety plan');
    await page.keyboard.press('Shift+ArrowLeft');
    await shows({ Done: [] });
    // "Delete" and back again
    await page.keyboard.press('Enter');
    await page.getByLabel('Notes').fill('Long thought about');
    await button('Delete').click();
    await button('Back').click();
    expect(await page.getByLabel('Notes').inputValue()).toBe('Long thought about');
    await page.keyboard.press('Escape');
    await button('Close without saving').click();
  }, 30_000);

  it('changes only what was changed here in a list', async () => {
    const id = new URL(page.url()).pathname.split('/').pop()!;
    const other = await signIn('lena', `/boards/${id}`);
    await button('Change the list To do').click();
    await button('Change the list To do', other).click();
    await other.getByLabel('Name', { exact: true }).fill('Next');
    await button('Save', other).click();
    await shows({ Next: ['Order gate parts'] }, other);
    await page.getByLabel('What lies here is finished').check();
    await button('Save').click();
    await shows({ Next: ['Order gate parts'] });
    expect(Object.keys(await layout())).toEqual(['Next', 'Doing', 'Done']);
    await button('Change the list Next').click();
    await page.getByLabel('What lies here is finished').uncheck();
    await page.getByLabel('Name', { exact: true }).fill('To do');
    await button('Save').click();
    await shows({ 'To do': ['Order gate parts'] });
    await other.context().close();
  }, 30_000);

  it('shows what others do, and overwrites nothing of it', async () => {
    const other = await signIn('lena', new URL(page.url()).pathname);
    await open('Order gate parts', other).click();
    await open('Order gate parts').click();
    await page.getByLabel('Title').fill('Order the gate');
    await button('Save').click();
    await open('Order the gate').waitFor();
    await other.getByLabel('Notes').fill('Three hinges');
    await button('Save', other).click();
    await other.getByText('Somebody changed this card in the meantime.').waitFor();
    await button('Save mine instead', other).click();
    // Both changes are there
    await open('Order the gate', other).waitFor();
    await open('Order the gate', other).click();
    expect(await other.getByLabel('Notes').inputValue()).toBe('Three hinges');
    await other.keyboard.press('Escape');
    // Members change what is inside, not the board
    expect(await button('Rename or delete', other).count()).toBe(0);
    await add('Done', 'From Lena', other);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await shows({ Done: ['From Lena'] });
    await other.context().close();
  }, 60_000);

  it('asks before something typed gets lost, and before something is deleted', async () => {
    await open('From Lena').click();
    await page.getByLabel('Title').fill('Half');
    await page.keyboard.press('Escape');
    await button('Keep editing').click();
    await button('Delete').click();
    await page.getByText('“From Lena” will be gone for everybody.').waitFor();
    await button('Delete').click();
    await shows({ Done: [] });
    await button('Add list').click();
    await page.getByLabel('Name', { exact: true }).fill('Review');
    await button('Add').click();
    await shows({ Review: [] });
    await button('Change the list Review').click();
    await page.getByLabel('Place').selectOption({ label: 'Before “Done”' });
    await button('Save').click();
    await expect.poll(async () => Object.keys(await layout())).toEqual(['To do', 'Doing', 'Review', 'Done']);
    await button('Change the list Doing').click();
    await button('Delete').click();
    await page.getByText('“Doing” will be gone with the 2 cards in it.').waitFor();
    await button('Delete').click();
    await expect.poll(async () => Object.keys(await layout())).toEqual(['To do', 'Review', 'Done']);
  }, 60_000);

  it('works on a phone, and follows the rules for accessibility', async () => {
    const phone = await signIn('tom', new URL(page.url()).pathname, { width: 390, height: 844 });
    await open('Order the gate', phone).waitFor();
    await button('Move Order the gate', phone).click();
    await phone.getByLabel('To the list').selectOption({ label: 'Done' });
    await button('Move', phone).click();
    await shows({ Done: ['Order the gate'] }, phone);
    // Finished, so not late
    expect(await card('Order the gate', phone).locator('.late').count()).toBe(0);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot('board-phone', phone);
    const axe = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
    await button('Add card to Done', phone).click();
    for (const scheme of ['light', 'dark'] as const) {
      await phone.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await phone.evaluate(axe);
      const found = await phone.evaluate(() => (window as unknown as { axe: { run(o: object): Promise<{ violations: Array<{ id: string; nodes: Array<{ html: string }> }> }> } }).axe.run({ runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] } }));
      expect(found.violations.map((v) => [v.id, v.nodes[0]!.html])).toEqual([]);
    }
    await phone.context().close();
  }, 60_000);

  it('ends with its board', async () => {
    await button('Rename or delete').click();
    await page.getByLabel('Name', { exact: true }).fill('Gate');
    await button('Save').click();
    await page.getByRole('heading', { name: 'Gate' }).waitFor();
    await button('Rename or delete').click();
    await button('Delete').click();
    await button('Delete').click();
    await page.getByText('No boards yet.').waitFor();
    await page.goBack();
    await page.getByText('This board does not exist').waitFor();
    // Gone while somebody writes on a card
    await page.goto(`${web.url}/boards`);
    await button('New board').click();
    await page.getByLabel('Name', { exact: true }).fill('Short');
    await button('Create').click();
    await button('Add card to Doing').click();
    await page.getByLabel('Title').fill('Still here');
    await server.storage.pool.query('DELETE FROM boards');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.getByText('This board does not exist').waitFor();
    expect(await page.getByLabel('Title').inputValue()).toBe('Still here');
    await button('Add').click();
    await page.getByText('This board does not exist').waitFor();
  }, 30_000);
});
