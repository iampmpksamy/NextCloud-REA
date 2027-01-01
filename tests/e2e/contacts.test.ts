import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ContactDetails } from '@dainas/shared-types';
import { call } from '../helpers/machine';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

describe('Contacts in the browser', () => {
  let server: TestServer;
  let web: TestWeb;
  let browser: Browser;
  let page: Page;
  let tom: Person;
  let book: string;
  const problems: string[] = [];
  const shot = async (name: string, on = page) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await on.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string | RegExp, on = page) => on.getByRole('button', { name, exact: typeof name === 'string' });
  const list = (on = page) => on.getByRole('list', { name: 'Contacts' }).getByRole('link');
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const title = (name: string, on = page) => on.getByRole('heading', { name, exact: true });

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
    tom = await server.signIn('tom');
    book = (await call(tom, 'get', '/address-books').expect(200)).body.items[0].id;
    for (const [given, family, job] of [['Tom', 'Okafor', 'Surveyor'], ['Paulo', 'Reis', 'Finance'], ['Zoë', 'Koval', 'Legal']]) await call(tom, 'post', '/contacts', { bookId: book, given, family, job }).expect(201);
    page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-GB' })).newPage();
    page.setDefaultTimeout(8000);
    page.on('console', (m) => void (/Content Security Policy/i.test(m.text()) && problems.push(m.text())));
    page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(`${web.url}/contacts`);
    await page.getByLabel('Username').fill('tom');
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await button('Sign in').click();
    await title('Contacts').waitFor();
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await server?.close();
    expect(problems).toEqual([]);
  });

  it('adds somebody, and the list follows', async () => {
    await button('New contact').click();
    await field('First name').fill('Lena');
    await field('Last name').fill('Sato');
    await field('Company').fill('Studio North');
    await field('Job').fill('Architect');
    await field('Mail address 1').fill('lena@example.com');
    await field('Phone number 1').fill('+44 7700 900123');
    await button('Add address').click();
    await field('Street and number').fill('12 Harbour Lane');
    await field('City').fill('Bristol');
    await field('Day').fill('4');
    await field('Month').selectOption('May');
    await field('Website').fill('javascript:alert(1)');
    await shot('contact-edit');
    await button('Save').click();
    await title('Lena Sato').waitFor();
    for (const t of ['Work email', 'Mobile', '4 May', '12 Harbour Lane, Bristol']) await page.getByText(t, { exact: true }).waitFor();
    expect(await page.getByRole('link', { name: '+44 7700 900123' }).getAttribute('href')).toBe('tel:+447700900123');
    expect(await page.getByRole('link', { name: 'javascript' }).count()).toBe(0);
    expect(await list().locator('strong').allTextContents()).toEqual(['Lena Sato', 'Paulo Reis', 'Tom Okafor', 'Zoë Koval']);
    await shot('contacts');
  });

  it('finds by any word, number and without accents', async () => {
    for (const [words, name] of [['zoe', 'Zoë Koval'], ['arch north', 'Lena Sato'], ['7700900', 'Lena Sato']]) {
      await field('Search contacts').fill(words!);
      await expect.poll(() => list().locator('strong').allTextContents()).toEqual([name]);
    }
    await field('Search contacts').fill('nobody');
    await page.getByText('Nobody fits these words.').waitFor();
    await field('Search contacts').fill('');
  });

  it('does not write over what somebody else has changed', async () => {
    await list().filter({ hasText: 'Tom Okafor' }).click();
    await title('Tom Okafor').waitFor();
    await button('Edit').click();
    await field('Job').fill('Mine');
    const { items } = (await call(tom, 'get', '/contacts').expect(200)).body;
    const c = (await call(tom, 'get', `/contacts/${items.find((i: { name: string }) => i.name === 'Tom Okafor').id}`).expect(200)).body as ContactDetails;
    await call(tom, 'put', `/contacts/${c.id}`, { bookId: book, given: 'Tom', family: 'Okafor', job: 'Theirs', version: c.version }).expect(200);
    await button('Save').click();
    await button('Show the new state').click();
    await expect.poll(() => field('Job').inputValue()).toBe('Theirs');
    await button('Cancel').click();
    await title('Tom Okafor').waitFor();
  });

  it('deletes after a question', async () => {
    await button('Delete').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await expect.poll(() => list().count()).toBe(3);
    await page.getByText('Choose somebody from the list.').waitFor();
  });

  it('shows the list or the card on a phone', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await list().first().click();
    await title('Lena Sato').waitFor();
    expect(await title('Contacts').isVisible()).toBe(false);
    await shot('contact-phone');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await button('All contacts').click();
    await title('Contacts').waitFor();
  });
});
