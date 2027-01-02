import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { call, put } from '../helpers/machine';
import { startServices, type TestServices } from '../helpers/services';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

describe('Talk in the browser', () => {
  let server: TestServer;
  let services: TestServices;
  let web: TestWeb;
  let browser: Browser;
  let tom: Page;
  let lena: Page;
  let person: Person;
  const problems: string[] = [];
  const shot = async (name: string, on: Page) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await on.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string, on: Page) => on.getByRole('button', { name, exact: true });
  const field = (on: Page) => on.locator('textarea');
  const log = (on: Page) => on.getByRole('log');
  const texts = (on: Page) => on.locator('[role=log] .text').allInnerTexts();
  const say = async (text: string, on: Page) => {
    await field(on).fill(text);
    await field(on).press('Enter');
  };
  const signIn = async (who: string, viewport = { width: 1440, height: 900 }, timezoneId = 'UTC') => {
    const p = await (await browser.newContext({ viewport, timezoneId, locale: 'en-GB' })).newPage();
    p.setDefaultTimeout(8000);
    p.on('console', (m) => void (/Content Security Policy/i.test(m.text()) && problems.push(m.text())));
    p.on('pageerror', (e) => problems.push(e.message));
    await p.goto(`${web.url}/talk`);
    await p.getByLabel('Username').fill(who);
    await p.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    await p.getByRole('heading', { name: 'Talk', exact: true }).waitFor();
    return p;
  };
  const choose = async (name: string, on: Page) => {
    await on.getByLabel('Person').fill(name);
    await on.getByRole('list', { name: 'Found' }).getByRole('button', { name }).click();
  };
  const entry = (name: string, on: Page) => on.getByRole('navigation', { name: 'Conversations' }).getByRole('link', { name: new RegExp(`^${name} `) });

  beforeAll(async () => {
    server = await startServer({ people: ['tom', 'lena', 'mira'] });
    services = await startServices(server);
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port, '127.0.0.1', 0, services.port);
    browser = await chromium.launch();
    person = await server.signIn('tom');
    [tom, lena] = [await signIn('tom'), await signIn('lena')];
  }, 90_000);
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await services?.close();
    await server?.close();
    expect(problems).toEqual([]);
  });

  it('carries a message to the other person at once, and says when it was read', async () => {
    await button('New', tom).click();
    await choose('lena', tom);
    await button('Start', tom).click();
    await say('The survey is in https://example.org/plan. Can you check page 3?', tom);
    await expect.poll(() => texts(tom)).toEqual(['The survey is in https://example.org/plan. Can you check page 3?']);
    await log(tom).getByText('Sent', { exact: true }).waitFor();
    const link = log(tom).getByRole('link', { name: 'https://example.org/plan' });
    expect([await link.getAttribute('href'), await link.getAttribute('rel')]).toEqual(['https://example.org/plan', 'noopener noreferrer']);
    // Without loading anything anew, also on another page
    await entry('tom', lena).getByText('1 new').waitFor();
    await lena.getByRole('link', { name: 'Talk 1 new' }).waitFor();
    await entry('tom', lena).click();
    await expect.poll(() => texts(lena)).toHaveLength(1);
    await log(tom).getByText('Read', { exact: true }).waitFor();
    await expect.poll(() => lena.getByText(/\d+ new/).count()).toBe(0);
    await field(lena).fill('Looking now.');
    await field(lena).press('Shift+Enter');
    await field(lena).pressSequentially('<b>The road</b> is missing.');
    // Whoever is writing keeps the focus and the text when something arrives
    await say('Thank you', tom);
    await expect.poll(() => texts(lena)).toHaveLength(2);
    expect([await field(lena).inputValue(), await field(lena).evaluate((e) => e === document.activeElement)]).toEqual(['Looking now.\n<b>The road</b> is missing.', true]);
    await button('Send', lena).click();
    await expect.poll(() => texts(tom)).toEqual([expect.any(String), 'Thank you', 'Looking now.\n<b>The road</b> is missing.']);
    await shot('talk', tom);
  });

  it('keeps a message that could not be sent, and sends it once', async () => {
    const open = web.fail(/\/messages$/);
    await say('Lost on the way', tom);
    await tom.getByText('Not sent.').waitFor();
    await shot('talk-not-sent', tom);
    // Also when the page is loaded anew
    open();
    const held = web.fail(/\/talk\/rooms\/[^/]+\/messages$/, 503);
    await tom.reload();
    await tom.getByText('Loading…').or(tom.getByRole('button', { name: 'Try again' })).first().waitFor();
    held();
    await tom.reload();
    await expect.poll(() => texts(tom).then((t) => t.at(-1)), { timeout: 10_000 }).toBe('Lost on the way');
    await expect.poll(() => texts(lena).then((t) => t.filter((x) => x === 'Lost on the way').length)).toBe(1);
    await expect.poll(() => tom.getByText('Not sent.').count()).toBe(0);
    // It arrived, and only the answer was lost
    const find = web.lose(/\/messages$/);
    await say('Only the answer was lost', tom);
    await expect.poll(() => texts(lena).then((t) => t.at(-1))).toBe('Only the answer was lost');
    find();
    await expect.poll(() => texts(tom).then((t) => t.filter((x) => x === 'Only the answer was lost').length)).toBe(1);
    await expect.poll(() => tom.getByText('Not sent.').count()).toBe(0);
  });

  it('sends in the order in which it was written, as soon as the server answers', async () => {
    // The line stays open meanwhile
    const open = web.fail(/\/messages$/, 503);
    await say('First of three', tom);
    await tom.getByText('Not sent.').first().waitFor();
    await say('Second of three', tom);
    await expect.poll(() => tom.getByText('Not sent.').count()).toBe(2);
    await say('Thrown away', tom);
    await expect.poll(() => tom.getByText('Not sent.').count()).toBe(3);
    await button('Discard', tom).last().click();
    await expect.poll(() => tom.getByText('Thrown away').count()).toBe(0);
    await button('Try again', tom).last().click();
    open();
    await expect.poll(() => texts(lena).then((t) => t.slice(-2)), { timeout: 12_000 }).toEqual(['First of three', 'Second of three']);
    await expect.poll(() => tom.getByText('Not sent.').count()).toBe(0);
    // Tried again while another one is on its way
    const fail = web.fail(/\/messages$/, 503);
    await say('Before', tom);
    await tom.getByText('Not sent.').waitFor();
    const held = web.hold(/\/messages$/);
    await button('Try again', tom).click();
    await say('After', tom);
    fail();
    held();
    await expect.poll(() => texts(lena).then((t) => t.slice(-2)), { timeout: 12_000 }).toEqual(['Before', 'After']);
    await expect.poll(() => tom.getByText('Sending…').count()).toBe(0);
    web.release();
  });

  it('deletes what was thrown away, if it had arrived all the same', async () => {
    // Without the line, which would tell that it has
    const closed = web.fail(/talk\/(ticket|signaling)/);
    web.cut();
    const find = web.lose(/\/messages$/);
    await say('Regretted', tom);
    const stored = async () => (await server.storage.pool.query("SELECT 1 FROM talk_messages WHERE text = 'Regretted'")).rowCount;
    await expect.poll(stored).toBe(1);
    await button('Discard', tom).click();
    find();
    await expect.poll(stored, { timeout: 12_000 }).toBe(0);
    closed();
    await expect.poll(() => log(lena).getByText('Message deleted').count(), { timeout: 15_000 }).toBe(1);
    expect(await log(tom).getByText('Regretted').count()).toBe(0);
  });

  it('notices a line that died without a word', async () => {
    const p = await (await browser.newContext({ storageState: await lena.context().storageState() })).newPage();
    await p.clock.install();
    await p.goto(lena.url());
    await field(p).waitFor();
    await say('Heard', tom);
    await log(p).getByText('Heard').waitFor();
    web.cut(true);
    await say('Not heard', tom);
    await p.waitForTimeout(500);
    expect(await log(p).getByText('Not heard').count()).toBe(0);
    await p.clock.fastForward(75_000);
    await log(p).getByText('Not heard').waitFor();
    await p.context().close();
    web.cut();
    for (const on of [tom, lena]) await log(on).getByText('Not heard').waitFor();
  });

  it('finds what was written while the line was gone', async () => {
    const room = tom.url().split('/').at(-1)!;
    const closed = web.fail(/talk\/(ticket|signaling)/);
    web.cut();
    const before = await texts(lena);
    const post = (text: string) => call(person, 'get', '/auth/session').then(() => tom.evaluate(async ([id, t]) => {
      const { csrfToken } = await (await fetch('/api/v1/auth/session')).json();
      return (await fetch(`/api/v1/talk/rooms/${id}/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken }, body: JSON.stringify({ id: crypto.randomUUID(), text: t }) })).status;
    }, [room, text] as const));
    for (const n of [1, 2, 3]) expect(await post(`While away ${n}`)).toBe(201);
    expect(await texts(lena)).toEqual(before);
    closed();
    await expect.poll(() => texts(lena), { timeout: 15_000 }).toEqual([...before, 'While away 1', 'While away 2', 'While away 3']);
    await expect.poll(() => texts(tom), { timeout: 15_000 }).toEqual(await texts(lena));
  });

  it('sends files that the others can then open', async () => {
    await put(person, 'plan.txt', 'The road is 4.5 m wide');
    await button('Attach from my files', tom).click();
    await tom.getByLabel('plan.txt').check();
    await button('Attach', tom).click();
    await tom.getByText('Everybody in this conversation will be able to open it.').waitFor();
    await tom.locator('input[type=file]').setInputFiles({ name: 'photo.txt', mimeType: 'text/plain', buffer: Buffer.from('from the computer') });
    await tom.getByRole('list', { name: 'Files to send' }).getByText('photo.txt').waitFor();
    await shot('talk-files', tom);
    await field(tom).press('Enter');
    await log(lena).getByRole('button', { name: 'photo.txt' }).waitFor();
    await log(lena).getByRole('button', { name: 'plan.txt' }).click();
    await lena.getByText('The road is 4.5 m wide').waitFor();
    await button('Close', lena).click();
    // What is not shared any more does not open, whatever the message says
    const plan = (await server.storage.pool.query("DELETE FROM shares h USING nodes n WHERE n.id = h.node_id AND n.name = 'plan.txt'")).rowCount;
    expect(plan).toBe(1);
    await log(lena).getByRole('button', { name: 'plan.txt' }).click();
    await lena.getByText('“plan.txt” is not there any more, or it is not shared with you.').waitFor();
  });

  it('deletes a message for both', async () => {
    await say('A mistake', tom);
    await log(lena).getByText('A mistake').waitFor();
    await tom.getByRole('button', { name: /^Delete message of/ }).last().click();
    await button('Delete', tom).click();
    await expect.poll(() => log(lena).getByText('Message deleted').count()).toBe(2);
    await expect.poll(() => log(tom).getByText('A mistake').count()).toBe(0);
    expect(await lena.getByRole('button', { name: /^Delete message of/ }).count()).toBe((await texts(lena)).filter((t) => t.startsWith('Looking')).length);
  });

  it('makes a group, and changes who is in it', async () => {
    await button('New', tom).click();
    await choose('lena', tom);
    await choose('mira', tom);
    await tom.getByLabel('Name of the group').fill('Project team');
    await shot('talk-new', tom);
    await button('Make group', tom).click();
    await tom.getByText('3 people, 2 online').waitFor();
    await say('Hello both', tom);
    await entry('Project team', lena).getByText('1 new').waitFor();
    await entry('Project team', lena).click();
    await log(tom).getByText('Read by lena').waitFor();
    await button('People', tom).click();
    await shot('talk-people', tom);
    await button('Remove mira', tom).click();
    await button('Remove', tom).click();
    await expect.poll(() => button('Remove mira', tom).count()).toBe(0);
    await button('Rename', tom).click();
    await tom.getByLabel('Name', { exact: true }).fill('Access road');
    await button('Save', tom).click();
    await lena.getByRole('heading', { name: 'Access road' }).waitFor();
    await log(lena).getByText('tom removed mira').waitFor();
    await button('Remove lena', tom).click();
    await button('Remove', tom).click();
    await lena.getByText('You are not in this conversation any more, or it was deleted.').waitFor();
    await expect.poll(() => entry('Access road', lena).count()).toBe(0);
    await button('Leave', tom).click();
    await button('Leave', tom).click();
    await expect.poll(() => tom.url()).toBe(`${web.url}/talk`);
    await expect.poll(() => entry('Access road', tom).count()).toBe(0);
  });

  it('leaves somebody who reads older messages where they are', async () => {
    const [{ id, clock }] = (await server.storage.pool.query("SELECT id, clock FROM talk_rooms WHERE pair IS NOT NULL")).rows;
    await server.storage.pool.query("INSERT INTO talk_messages (room_id, number, mark, id, kind, user_id, text) SELECT $1, $2::bigint + n, $2::bigint + n, gen_random_uuid(), 'text', $3, 'Line ' || n FROM generate_series(1, 120) n", [id, clock, person.id]);
    await server.storage.pool.query('UPDATE talk_rooms SET clock = clock + 120 WHERE id = $1', [id]);
    await lena.goto(`${web.url}/talk/${id}`);
    await log(lena).getByText('Line 120').waitFor();
    await button('Show older messages', lena).click();
    await expect.poll(() => texts(lena).then((t) => t.length)).toBe(100);
    await log(lena).evaluate((e) => (e.scrollTop = 200));
    await tom.goto(`${web.url}/talk/${id}`);
    await log(tom).getByText('Line 120').waitFor();
    await say('The newest', tom);
    await button('New messages', lena).waitFor();
    expect(await log(lena).evaluate((e) => e.scrollTop)).toBe(200);
    await log(tom).getByText('Sent', { exact: true }).waitFor();
    await button('New messages', lena).click();
    await log(tom).getByText('Read', { exact: true }).waitFor();
  });

  it('puts a conversation of two away until the next message', async () => {
    await button('Hide', lena).click();
    await expect.poll(() => lena.url()).toBe(`${web.url}/talk`);
    await expect.poll(() => entry('tom', lena).count()).toBe(0);
    await say('Back again', tom);
    await entry('tom', lena).getByText('1 new').waitFor();
  });

  it('plans a meeting that everybody can put into their calendar', async () => {
    for (const [on, name] of [[tom, 'lena'], [lena, 'tom']] as const) {
      await on.goto(`${web.url}/talk`);
      await entry(name, on).click();
    }
    await button('Plan a meeting', tom).click();
    const box = tom.getByRole('dialog', { name: 'Plan a meeting' });
    const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    await box.getByLabel('Title').fill('Drawing review');
    await box.getByLabel('Ends').fill(`${day}T10:30`);
    await box.getByLabel('Starts').fill(`${day}T10:00`);
    await box.getByLabel('Ends').fill(`${day}T09:00`);
    await button('Plan meeting', tom).click();
    await box.getByText('The end is before the start.').waitFor();
    await box.getByLabel('Ends').fill(`${day}T10:45`);
    await shot('talk-plan', tom);
    await button('Plan meeting', tom).click();
    await expect.poll(() => box.count()).toBe(0);
    // His own calendar was asked for in the dialog
    await button('In your calendar', tom).waitFor();
    const next = lena.getByRole('region', { name: 'Next meeting' });
    await next.getByText('Drawing review').waitFor();
    expect(await next.locator('small').innerText()).toMatch(/^\w{3},? \d+ \w+, 10:00 to 10:45$/);
    await button('Add to my calendar', lena).click();
    await button('In your calendar', lena).waitFor();
    await shot('talk-meeting', lena);
    const events = (await server.storage.pool.query('SELECT data FROM entries')).rows.map((r) => String(r.data).replace(/\r?\n /g, '')).filter((d) => d.includes('Drawing review') && d.includes(new URL(lena.url()).pathname));
    expect(events).toHaveLength(2);

    await tom.getByRole('button', { name: 'Cancel the meeting Drawing review' }).click();
    await button('Cancel meeting', tom).click();
    await expect.poll(() => next.count()).toBe(0);
    await log(lena).getByText('Meeting cancelled').waitFor();
    await log(lena).getByText(/^tom cancelled the meeting “Drawing review”, .*10:00 to 10:45/).waitFor();
  });

  it('puts every meeting into a calendar at the right time, and only once', async () => {
    const berlin = await signIn('lena', undefined, 'Europe/Berlin');
    await entry('tom', berlin).click();
    // The night when the clocks go back: 01:30 in UTC is the second half past two in Berlin
    const last = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 9, 31));
    last.setUTCDate(31 - last.getUTCDay());
    const night = last.toISOString().slice(0, 10);
    const day = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    const box = tom.getByRole('dialog', { name: 'Plan a meeting' });
    for (const [title, start, end] of [['Soon', `${day}T10:00`, `${day}T10:45`], ['At night', `${night}T01:30`, `${night}T02:15`]] as const) {
      await button('Plan a meeting', tom).click();
      await box.getByLabel('Title').fill(title);
      await box.getByLabel('Starts').fill('');
      await button('Plan meeting', tom).click();
      await box.getByText('Enter when it starts and ends.').waitFor();
      await box.getByLabel('Starts').fill(start);
      await box.getByLabel('Ends').fill(end);
      await box.getByLabel('Put it into my calendar').uncheck();
      await button('Plan meeting', tom).click();
      await expect.poll(() => box.count()).toBe(0);
    }
    const next = berlin.getByRole('region', { name: 'Next meeting' });
    const hours = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
    await next.getByText(`${hours.format(new Date(`${day}T10:00Z`))} to ${hours.format(new Date(`${day}T10:45Z`))}`).waitFor();
    const events = async (title: string) => (await server.storage.pool.query('SELECT data FROM entries')).rows.map((r) => String(r.data).replace(/\r?\n /g, '')).filter((d) => d.includes(`SUMMARY:${title}`));
    for (let i = 0; i < 2; i += 1) {
      await button('Add to my calendar', berlin).click();
      await button('In your calendar', berlin).waitFor();
      await button('Add to my calendar: At night', berlin).click();
      await button('In your calendar: At night', berlin).waitFor();
      // The page does not know it any more, and finds it in the calendar
      await berlin.reload();
      await next.waitFor();
    }
    const plain = (at: string) => at.replace(/[-:]/g, '');
    const [soon, more] = await events('Soon');
    expect(more).toBeUndefined();
    expect(soon).toContain(`DTSTART;TZID=Europe/Berlin:${plain(day)}T${plain(hours.format(new Date(`${day}T10:00Z`)))}00`);
    const late = await events('At night');
    expect(late).toHaveLength(1);
    expect(late[0]).toContain(`DTSTART:${plain(night)}T013000Z`);
    expect(late[0]).toContain(`DTEND:${plain(night)}T021500Z`);
    await shot('talk-meetings', berlin);
    // The first one is cancelled, so the other one comes to the top
    await tom.getByRole('button', { name: 'Cancel the meeting Soon' }).click();
    await button('Cancel meeting', tom).click();
    await next.getByText('At night').waitFor();
    await berlin.setViewportSize({ width: 390, height: 844 });
    expect(await berlin.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot('talk-meetings-phone', berlin);
    await berlin.context().close();
  });

  it('fits a phone', async () => {
    const phone = await signIn('lena', { width: 390, height: 844 });
    await entry('tom', phone).click();
    await field(phone).waitFor();
    expect(await entry('tom', phone).isVisible()).toBe(false);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot('talk-phone', phone);
    await phone.getByRole('link', { name: 'All conversations' }).click();
    await entry('tom', phone).waitFor();
    await phone.context().close();
  });
});
