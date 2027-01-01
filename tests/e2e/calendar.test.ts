import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CreateEvent, EventDetails, EventList } from '@dainas/shared-types';
import { call } from '../helpers/machine';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

const ZONE = 'Asia/Kolkata';
const WEEK = '2027-02-03'; // A Wednesday

describe('Calendar and tasks in the browser', () => {
  let server: TestServer;
  let web: TestWeb;
  let browser: Browser;
  let page: Page;
  let tom: Person;
  let personal: string;
  let team: string;
  const problems: string[] = [];
  const shot = async (name: string, on = page) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await on.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string | RegExp, on = page) => on.getByRole('button', { name, exact: typeof name === 'string' });
  const dialog = () => page.getByRole('dialog');
  const field = (name: string) => dialog().getByLabel(name, { exact: true });
  const closed = () => dialog().waitFor({ state: 'detached' });
  const signIn = async (viewport = { width: 1440, height: 900 }, timezoneId = ZONE): Promise<Page> => {
    const p = await (await browser.newContext({ viewport, timezoneId, locale: 'en-GB' })).newPage();
    p.setDefaultTimeout(8000);
    p.on('console', (m) => {
      if (/Content Security Policy/i.test(m.text())) problems.push(m.text());
    });
    p.on('pageerror', (e) => problems.push(e.message));
    await p.goto(`${web.url}/calendar?view=week&day=${WEEK}`);
    await p.getByLabel('Username').fill('tom');
    await p.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await button('Sign in', p).click();
    await p.getByRole('checkbox', { name: /Personal/ }).waitFor();
    return p;
  };
  const event = (e: Partial<CreateEvent>): CreateEvent => ({ calendarId: personal, title: 'Event', allDay: false, start: '2027-02-01T09:00', end: '2027-02-01T10:30', timeZone: ZONE, ...e });
  const make = async (e: Partial<CreateEvent>) => (await call(tom, 'post', '/events', event(e)).expect(201)).body as EventDetails;
  const stored = async (title: string, from = '2027-02-01', to = '2027-03-10') => {
    const { items } = (await call(tom, 'get', `/events?from=${from}T00:00:00Z&to=${to}T00:00:00Z&zone=${ZONE}`).expect(200)).body as EventList;
    return items.filter((i) => i.title === title);
  };
  const details = async (title: string): Promise<EventDetails> => {
    const e = (await stored(title))[0]!;
    return (await call(tom, 'get', `/events/${e.id}?zone=${ZONE}${e.occurrence ? `&occurrence=${e.occurrence}` : ''}`).expect(200)).body;
  };
  const go = async (view: string, day = WEEK) => {
    await page.goto(`${web.url}/calendar?view=${view}&day=${day}`);
    await page.getByRole('checkbox', { name: /Personal/ }).waitFor();
  };

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
    tom = await server.signIn('tom');
    await server.storage.pool.query(`UPDATE users SET email = 'tom@example.com' WHERE username = 'tom'`);
    personal = (await call(tom, 'get', '/calendars').expect(200)).body.items[0].id;
    const space = (await call(tom, 'post', '/workspaces', { name: 'Project', kind: 'business' }).expect(201)).body.id;
    team = (await call(tom, 'post', '/calendars', { name: 'Project team', spaceId: space, colour: 'green' }).expect(201)).body.id;
    await make({ title: 'Site visit', location: 'North gate' });
    await make({ title: 'Drawings', calendarId: team, start: '2027-02-02T11:00', end: '2027-02-02T12:00' });
    await make({ title: 'Call', start: '2027-02-02T11:30', end: '2027-02-02T12:30' });
    await make({ title: 'Stand-up', start: '2027-02-01T08:30', end: '2027-02-01T08:45', repeat: { every: 'week', days: [1, 4], count: 6 } });
    await make({ title: 'Trade fair', allDay: true, start: '2027-02-03', end: '2027-02-05', timeZone: null });
    page = await signIn();
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await server?.close();
    expect(problems).toEqual([]);
  });

  it('shows the same events as week, day, month and list', async () => {
    await page.getByRole('heading', { name: 'February 2027' }).waitFor();
    await page.getByText('Times shown in Kolkata (GMT+5:30)').waitFor();
    const monday = page.getByRole('list', { name: 'Monday 1 February' });
    await button(/Site visit/).waitFor();
    expect(await monday.getByRole('button').count()).toBe(2);
    // Two at the same time stand beside each other
    const [a, b] = [await button(/Drawings/).boundingBox(), await button(/^Call/).boundingBox()];
    expect(a!.x + a!.width).toBeLessThanOrEqual(b!.x);
    expect(await button('Trade fair').count()).toBe(3);
    await shot('cal-week');

    await button('Month').click();
    await page.getByRole('table', { name: 'February 2027' }).waitFor();
    await button(/Site visit/).waitFor();
    expect(await button(/Stand-up/).count()).toBe(6);
    await button('Monday 1 February, 2 events').waitFor();
    await shot('cal-month');
    await button('List').click();
    await page.getByRole('heading', { name: 'Monday 1 February' }).waitFor();
    for (const t of [/Site visit/, /Drawings/, /^11:30.*Call/]) expect(await button(t).count()).toBe(1);
    await shot('cal-list');
    await button('Day').click();
    await page.getByRole('heading', { name: /^Wednesday,? 3 February 2027$/ }).waitFor();
    await button('Later, by one day').click();
    await button(/Stand-up/).waitFor();
    expect(page.url()).toContain('day=2027-02-04');
    await page.goBack();
    await page.getByRole('heading', { name: /^Wednesday,? 3 February 2027$/ }).waitFor();
  });

  it('hides a calendar, and remembers it', async () => {
    await go('week');
    await button(/Drawings/).waitFor();
    await page.getByRole('checkbox', { name: /Project team/ }).uncheck();
    await button(/Drawings/).waitFor({ state: 'detached' });
    await page.reload();
    await button(/Site visit/).waitFor();
    expect(await button(/Drawings/).count()).toBe(0);
    await page.getByRole('checkbox', { name: /Project team/ }).check();
    await button(/Drawings/).waitFor();
  });

  it('makes an event that repeats, in another time zone', async () => {
    await button('New event').click();
    await field('Title').fill('Survey');
    await field('Starts').fill('2027-02-05T14:00');
    await expect.poll(() => field('Ends').inputValue()).toBe('2027-02-05T15:00');
    await field('Time zone').selectOption({ label: 'London (GMT+0)' });
    await field('Calendar').selectOption({ label: 'Project team (Project)' });
    await field('Repeat').check();
    await field('Every').fill('2');
    await field('Ends').last().selectOption('count');
    await field('Number of times').fill('3');
    await shot('cal-new');
    await button('Save').click();
    await closed();
    await button(/Survey/).waitFor();
    expect((await button(/Survey/).textContent())).toContain('19:30');
    expect((await stored('Survey')).map((e) => e.start)).toEqual(['2027-02-05T14:00:00.000Z', '2027-02-19T14:00:00.000Z', '2027-03-05T14:00:00.000Z']);
    expect(await details('Survey')).toMatchObject({ timeZone: 'Europe/London', calendarId: team, repeat: { every: 'week', interval: 2, days: [5], count: 3 } });
  });

  it('says what is wrong before anything is sent', async () => {
    await button('New event').click();
    await field('Starts').fill('2027-02-05T14:00');
    await field('Ends').fill('2027-02-05T13:00');
    await button('Save').click();
    await dialog().getByText('The end is before the start.').waitFor();
    expect(await field('Ends').evaluate((e) => e === document.activeElement)).toBe(true);
    await field('Guests').fill('nonsense');
    await button('Add').click();
    await dialog().getByText('This is no mail address.').waitFor();
    // What was typed does not go with one key
    await page.keyboard.press('Escape');
    await dialog().getByText('What you changed here is not saved.').waitFor();
    await shot('cal-unsaved');
    await button('Keep editing').click();
    expect(await field('Guests').inputValue()).toBe('nonsense');
    await page.keyboard.press('Escape');
    await button('Close without saving').click();
    await closed();
    await button('New event').click();
    await field('Title').waitFor();
    await page.keyboard.press('Escape');
    await closed();
  });

  it('keeps how long it is, on which day and at what time, while the start is changed', async () => {
    await button('New event').click();
    await field('Title').fill('Typed');
    await field('Starts').fill('2027-02-05T14:00');
    await field('Ends').fill('2027-02-05T16:30');
    await field('Repeat').check();
    // Between two dates that are typed with keys there is none
    await field('Starts').fill('');
    await field('Starts').fill('2027-02-06T10:00');
    await expect.poll(() => field('Ends').first().inputValue()).toBe('2027-02-06T12:30');
    await expect.poll(() => field('Sat').isChecked()).toBe(true);
    await expect.poll(() => field('Fri').isChecked()).toBe(false);
    await field('All day').check();
    await expect.poll(() => field('Ends').first().inputValue()).toBe('2027-02-06');
    await field('All day').uncheck();
    await expect.poll(() => field('Starts').inputValue()).toBe('2027-02-06T10:00');
    await expect.poll(() => field('Ends').first().inputValue()).toBe('2027-02-06T12:30');
    await button('Cancel').click();
    await closed();
  });

  it('shows the days of a rule as they will be stored', async () => {
    const e = await make({ title: 'Yoga', start: '2027-05-03T18:00', end: '2027-05-03T19:00', repeat: { every: 'week', days: [1, 3], count: 4 } });
    await go('week', '2027-05-03');
    await button(/Yoga/).first().click();
    await field('All dates').check();
    await field('Starts').fill('2027-05-04T18:00');
    const shown = [];
    for (const d of ['Mon', 'Tue', 'Wed', 'Thu']) shown.push(await field(d).isChecked());
    expect(shown).toEqual([false, true, false, true]);
    await button('Save').click();
    await closed();
    expect((await stored('Yoga', '2027-05-01', '2027-05-30')).map((x) => x.start.slice(0, 10))).toEqual(['2027-05-04', '2027-05-06', '2027-05-11', '2027-05-13']);
    await call(tom, 'delete', `/events/${e.id}`);
    await go('week');
  });

  it('changes one date or all, and deletes one', async () => {
    await go('week', '2027-02-08');
    await button(/Stand-up/).first().click();
    await field('Only this date').waitFor();
    await field('Title').fill('Stand-up, longer');
    await field('Ends').fill('2027-02-08T09:30');
    await button('Save').click();
    await closed();
    await button(/Stand-up, longer/).waitFor();
    expect((await stored('Stand-up')).length).toBe(5);

    await button(/^Stand-up \d/).or(button(/^Stand-up\d/)).click();
    await button('Delete').click();
    await dialog().getByText('This cannot be undone.').waitFor();
    await button('Delete').click();
    await closed();
    await expect.poll(async () => (await stored('Stand-up')).length).toBe(4);
  });

  it('never writes over what somebody else has changed', async () => {
    await go('week');
    await button(/Site visit/).click();
    await field('Title').fill('Mine');
    const now = await details('Site visit');
    await call(tom, 'put', `/events/${now.id}`, { ...event({ title: 'Theirs' }), repeat: 'keep', version: now.version }).expect(200);
    await button('Save').click();
    await dialog().getByText(/Somebody changed this event/).waitFor();
    expect((await stored('Theirs')).length).toBe(1);
    await shot('cal-conflict');
    await button('Show the new state').click();
    await expect.poll(() => field('Title').inputValue()).toBe('Theirs');
    await field('Title').fill('Agreed');
    const then = await details('Theirs');
    await call(tom, 'put', `/events/${then.id}`, { ...event({ title: 'Theirs again' }), repeat: 'keep', version: then.version }).expect(200);
    await button('Save').click();
    await button('Save mine instead').click();
    await closed();
    expect((await stored('Agreed')).length).toBe(1);
  });

  it('asks guests only when the person says so', async () => {
    await button(/Agreed/).click();
    await dialog().getByText('This server cannot send mail yet').waitFor();
    await field('Guests').fill('lena@example.com');
    await page.keyboard.press('Enter');
    await dialog().getByText('lena@example.com, no reply').waitFor();
    await button('Save').click();
    await closed();
    expect((await details('Agreed')).guests).toEqual([{ email: 'lena@example.com', name: '', answer: 'none' }]);
  });

  it('makes, renames and deletes a calendar', async () => {
    await button('Manage calendars').click();
    await button('New calendar').click();
    await field('Name').fill('Holidays');
    await field('orange').check();
    await button('Create').click();
    await button('Change Holidays').click();
    await field('Name').fill('Free days');
    await button('Save').click();
    await button('Delete Free days').waitFor();
    await shot('cal-manage');
    await button('Delete Free days').click();
    await button('Delete').click();
    await button('Delete Free days').waitFor({ state: 'detached' });
    await button('Close').click();
    await closed();
  });

  it('an event stays at its moment for somebody in another time zone', async () => {
    const p = await signIn(undefined, 'America/New_York');
    await p.getByText('Times shown in New York (GMT-5)').waitFor();
    expect(await button(/^Call/, p).textContent()).toContain('01:00');
    expect(await button('Trade fair', p).count()).toBe(3); // All day is the same date everywhere
    await p.context().close();
  });

  it('fits on a phone', async () => {
    const p = await signIn({ width: 390, height: 844 });
    for (const view of ['week', 'month', 'list', 'day']) {
      await p.goto(`${web.url}/calendar?view=${view}&day=${WEEK}`);
      await p.getByRole('checkbox', { name: /Personal/ }).waitFor();
      await p.waitForLoadState('networkidle');
      await shot(`cal-phone-${view}`, p);
      expect(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await p.context().close();
  });

  it('tasks: by day, done and undone', async () => {
    const day = (n: number) => new Date(Date.now() + 5.5 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
    const task = (title: string, due: string | null, more = {}) => call(tom, 'post', '/tasks', { calendarId: personal, title, due, timeZone: ZONE, ...more }).expect(201);
    await task('Check page 3', day(-1), { priority: 'high' });
    await task('Book the hall', null);
    await task('Far away', day(40));
    await task('For the team', day(0), { calendarId: team });
    await page.goto(`${web.url}/tasks`);
    const today = page.getByRole('list', { name: 'Today', exact: true });
    await today.getByText('1 day late').waitFor();
    expect(await page.getByText('For the team').count()).toBe(0);

    await button('Add task').click();
    await field('What has to be done?').fill('Send the proposal');
    await field('Date').fill(day(0));
    await field('Time, if it matters').fill('23:58');
    await button('Add').click();
    await closed();
    await today.getByText('23:58').waitFor();
    await shot('tasks');

    await page.getByRole('checkbox', { name: 'Done: Send the proposal' }).click();
    await page.getByRole('list', { name: 'Done today' }).getByText('Send the proposal').waitFor();
    await button('Undo').click();
    await today.getByText('Send the proposal').waitFor();
    expect(await page.getByRole('checkbox', { name: 'Done: Send the proposal' }).isChecked()).toBe(false);

    await button('Send the proposal').click();
    expect(await field('Time, if it matters').inputValue()).toBe('23:58');
    await button('Delete').click();
    await button('Delete').click();
    await closed();
    expect(await page.getByText('Send the proposal').count()).toBe(0);
    await button('Team').click();
    await page.getByText('For the team').waitFor();
  });

  it('tasks: the keys go on with the next one, and nobody is written over', async () => {
    await button('My tasks').click();
    const box = (name: string) => page.getByRole('checkbox', { name: `Done: ${name}` });
    await box('Check page 3').focus();
    await page.keyboard.press('Space');
    await page.getByRole('list', { name: 'Done today' }).getByText('Check page 3').waitFor();
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Done: Far away');

    const theirs = async (title: string) => {
      const t = (await call(tom, 'get', `/tasks?zone=${ZONE}`).expect(200)).body.items.find((x: { title: string }) => /hall/.test(x.title));
      await call(tom, 'put', `/tasks/${t.id}`, { title, timeZone: ZONE, version: t.version }).expect(200);
    };
    await button('Book the hall').click();
    await field('What has to be done?').fill('Book the small hall');
    await theirs('Cancel the hall');
    await button('Save').click();
    await dialog().getByText(/Somebody changed this task/).waitFor();
    await button('Show the new state').click();
    await expect.poll(() => field('What has to be done?').inputValue()).toBe('Cancel the hall');
    await field('What has to be done?').fill('Book the small hall');
    await theirs('No hall');
    await button('Save').click();
    await button('Save mine instead').click();
    await closed();
    await button('Book the small hall').waitFor();

    // Changed somewhere else while this tab was not looked at
    await theirs('The hall is booked');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await button('The hall is booked').click();
    await field('Notes').fill('x');
    await page.keyboard.press('Escape');
    await button('Close without saving').click();
    await closed();
  });

  it('works in a browser that may keep nothing', async () => {
    const p = await signIn();
    await p.evaluate(() => (Storage.prototype.setItem = () => { throw new Error('full'); }));
    await button('Month', p).click();
    await expect.poll(() => p.url()).toContain('view=month');
    await p.context().close();
  });

  it('gives an app password for calendars', async () => {
    await page.goto(`${web.url}/settings/apps`);
    await page.locator('#work-address').getByText(`${web.url}/`, { exact: true }).waitFor();
    await button('New app password').click();
    await field('Name').fill('Phone');
    await field('Calendars, tasks and contacts').check();
    await button('Create').click();
    await closed();
    await page.getByText('May use your calendars, tasks and contacts.').waitFor();
    await shot('apps');
  });
});
