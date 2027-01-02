import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EventDetails, EventEntry } from '@dainas/shared-types';
import { call } from '../helpers/machine';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

const ZONE = 'Europe/Berlin';
/** Mondays, and the clocks change on 25 October. */
const MONDAY = ['DTSTART;TZID=Europe/Berlin:20261019T090000', 'DTEND;TZID=Europe/Berlin:20261019T100000', 'SUMMARY:s'];

describe('What another program has written stays, whatever is changed in the browser', () => {
  let server: TestServer;
  let tom: Person;
  let base: string;
  let mine: string;
  let book: string;
  let key: string;
  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom'] });
    await server.app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(server.app.getHttpServer().address() as AddressInfo).port}`;
    tom = await server.signIn('tom');
    mine = (await call(tom, 'get', '/calendars').expect(200)).body.items[0].id;
    book = (await call(tom, 'get', '/address-books').expect(200)).body.items[0].id;
    key = (await call(tom, 'post', '/account/app-passwords', { name: 'Phone', opens: 'work' }).expect(201)).body.password;
  });
  afterAll(() => server.close());

  const store = async (at: string, body: string) => {
    const res = await fetch(`${base}/dav/${at}`, { method: 'PUT', body, headers: { Authorization: `Basic ${Buffer.from(`tom:${key}`).toString('base64')}` } });
    expect(res.status).toBe(201);
    return String((await server.storage.pool.query('SELECT id FROM entries WHERE name = $1', [at.split('/').pop()])).rows[0].id);
  };
  const part = (uid: string, lines: string[], kind = 'VEVENT') => `BEGIN:${kind}\r\nUID:${uid}\r\n${lines.join('\r\n')}\r\nEND:${kind}\r\n`;
  const put = (uid: string, parts: string) => store(`calendars/${mine}/${uid}.ics`, `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${parts}END:VCALENDAR\r\n`);
  const text = async (id: string) => String((await server.storage.pool.query('SELECT data FROM entries WHERE id = $1', [id])).rows[0].data).replace(/\r\n /g, '');
  const get = async (id: string, occurrence = '') => (await call(tom, 'get', `/events/${id}?${new URLSearchParams({ occurrence, zone: ZONE })}`).expect(200)).body as EventDetails;
  const list = async (id: string, from = '2026-10-01', to = '2027-03-01') =>
    ((await call(tom, 'get', `/events?${new URLSearchParams({ from: `${from}T00:00:00Z`, to: `${to}T00:00:00Z`, zone: ZONE })}`).expect(200)).body.items as EventEntry[]).filter((e) => e.id === id);
  const dates = async (id: string) => (await list(id)).map((e) => `${e.title} ${e.start.slice(5, 16)}`);
  const change = async (e: EventDetails, more: object) =>
    (await call(tom, 'put', `/events/${e.id}`, { calendarId: mine, title: e.title, location: e.location, notes: e.notes, allDay: e.allDay, start: e.localStart, end: e.localEnd, timeZone: e.timeZone, repeat: 'keep', version: e.version, viewZone: ZONE, occurrence: e.occurrence, ...more }).expect(200)).body as EventDetails;
  const add = async (more: object) => (await call(tom, 'post', '/events', { calendarId: mine, title: 's', allDay: false, start: '2026-10-19T09:00', end: '2026-10-19T10:00', timeZone: ZONE, ...more }).expect(201)).body.id as string;

  it('an afternoon becomes a whole day, and it is the same day', async () => {
    const e = await change(await get(await add({ start: '2027-02-10T14:00', end: '2027-02-10T15:00' })), { allDay: true, start: '2027-02-10', end: '2027-02-10', timeZone: null });
    expect([e.start, e.end]).toEqual(['2027-02-10', '2027-02-10']);
  });

  it('dates that were deleted or changed stay so when all are moved, also across summer time', async () => {
    const id = await put('moved', part('moved', [...MONDAY, 'RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE:20261026T080000Z']) +
      part('moved', ['RECURRENCE-ID:20261102T080000Z', 'DTSTART;TZID=Europe/Berlin:20261103T120000', 'DTEND;TZID=Europe/Berlin:20261103T130000', 'SUMMARY:own']));
    expect(await dates(id)).toEqual(['s 10-19T07:00', 'own 11-03T11:00', 's 11-09T08:00']);
    await change(await get(id), { start: '2026-10-19T10:00', end: '2026-10-19T11:00' });
    expect(await dates(id)).toEqual(['s 10-19T08:00', 'own 11-03T11:00', 's 11-09T09:00']);

    // The same with the browser alone: one date moved, then deleted
    const own = await add({ repeat: { every: 'week', days: [1], count: 3 } });
    const second = (await list(own))[1]!.occurrence!;
    await change(await get(own, second), { scope: 'this', start: '2026-10-27T09:00', end: '2026-10-27T10:00' });
    await call(tom, 'delete', `/events/${own}`, { version: (await get(own)).version, scope: 'this', occurrence: second, viewZone: ZONE }).expect(204);
    expect(await text(own)).toContain('EXDATE;TZID=Europe/Berlin:20261026T090000');
    await change(await get(own), { start: '2026-10-19T10:00', end: '2026-10-19T11:00' });
    expect(await dates(own)).toEqual(['s 10-19T08:00', 's 11-02T09:00']);

    const whole = await put('whole', part('whole', [...MONDAY, 'RRULE:FREQ=DAILY;COUNT=3', 'EXDATE;VALUE=DATE:20261020']));
    await change(await get(whole), { start: '2026-10-19T10:00', end: '2026-10-19T11:00' });
    expect(await dates(whole)).toEqual(['s 10-19T08:00', 's 10-21T08:00']);
  });

  it('another title takes no date away', async () => {
    const id = await put('both', part('both', [...MONDAY, 'RRULE:FREQ=DAILY;COUNT=3', 'EXDATE;TZID=Europe/Berlin:20261020T090000']) +
      part('both', ['RECURRENCE-ID;TZID=Europe/Berlin:20261020T090000', 'DTSTART;TZID=Europe/Berlin:20261020T120000', 'DTEND;TZID=Europe/Berlin:20261020T130000', 'SUMMARY:own']));
    await change(await get(id), { title: 'new' });
    expect(await dates(id)).toEqual(['new 10-19T07:00', 'own 10-20T10:00', 'new 10-21T07:00']);
  });

  it('all dates move to another day, and the rule goes along', async () => {
    const id = await add({ repeat: { every: 'week', days: [1], count: 3 } });
    // From the second one
    await change(await get(id, (await list(id))[1]!.occurrence!), { start: '2026-10-27T09:00', end: '2026-10-27T10:00' });
    expect(await dates(id)).toEqual(['s 10-20T07:00', 's 10-27T08:00', 's 11-03T08:00']);

    const two = await add({ repeat: { every: 'week', interval: 2, days: [0, 3], until: '2026-11-20' }, start: '2026-10-21T09:00', end: '2026-10-21T10:00' });
    const before = await list(two);
    await change(await get(two), { start: '2026-10-22T09:00', end: '2026-10-22T10:00' });
    const day = (e: EventEntry, by: number) => new Date(Date.parse(e.start.slice(0, 10)) + by * 86_400_000).toISOString().slice(0, 10);
    expect((await list(two)).map((e) => day(e, 0))).toEqual(before.map((e) => day(e, 1)));

    const month = await put('month', part('month', ['DTSTART;TZID=Europe/Berlin:20261123T090000', 'DURATION:PT1H', 'RRULE:FREQ=MONTHLY;BYMONTHDAY=23', 'SUMMARY:s']));
    await change(await get(month), { start: '2026-11-24T09:00', end: '2026-11-24T10:00' });
    expect(await dates(month)).toEqual(['s 11-24T08:00', 's 12-24T08:00', 's 01-24T08:00', 's 02-24T08:00']);
  });

  it('long notes, notes in another form, a place in two lines and a zone of its own', async () => {
    const id = await put('long', part('long', [...MONDAY, `DESCRIPTION:${'n'.repeat(30_000)}`, 'X-ALT-DESC;FMTTYPE=text/html:<b>n</b>', 'LOCATION:Cafe\\nMain St 1']));
    const e = await change(await get(id), { title: 'new' });
    expect(e.location).toBe('Cafe Main St 1');
    expect(await text(id)).toContain(`DESCRIPTION:${'n'.repeat(30_000)}\r\nX-ALT-DESC;FMTTYPE=text/html:<b>n</b>\r\nLOCATION:Cafe\\nMain St 1`);
    await change(e, { notes: 'short' });
    expect(await text(id)).not.toMatch(/n{100}|ALT-DESC/);

    const times = (kind: string, from: string, to: string, month: number) => `BEGIN:${kind}\r\nDTSTART:16010101T030000\r\nTZOFFSETFROM:${from}\r\nTZOFFSETTO:${to}\r\nRRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=${month}\r\nEND:${kind}\r\n`;
    const name = 'W. Europe Standard Time';
    const own = await put('zone', `BEGIN:VTIMEZONE\r\nTZID:${name}\r\n${times('STANDARD', '+0200', '+0100', 10)}${times('DAYLIGHT', '+0100', '+0200', 3)}END:VTIMEZONE\r\n${part('zone', [`DTSTART;TZID=${name}:20270110T090000`, `DTEND;TZID=${name}:20270110T100000`, 'SUMMARY:s'])}`);
    const moved = await change(await get(own), { start: '2027-07-10T09:00', end: '2027-07-10T10:00' });
    expect([moved.start, moved.timeZone]).toEqual(['2027-07-10T07:00:00.000Z', name]);
    await call(tom, 'post', '/events', { calendarId: mine, title: 's', allDay: false, start: '2026-10-19T09:00', end: '2026-10-19T10:00', timeZone: name }).expect(400);
  });

  it('in the night in which the clocks change, nothing is moved by saving', async () => {
    const id = await put('night', part('night', ['DTSTART;TZID=Europe/Berlin:20261024T010000', 'DTEND;TZID=Europe/Berlin:20261024T060000', 'SUMMARY:s', 'RRULE:FREQ=DAILY;COUNT=2', 'ORGANIZER:mailto:x@example.org', 'ATTENDEE;PARTSTAT=ACCEPTED:mailto:y@example.org']));
    const e = await get(id, (await list(id))[1]!.occurrence!);
    expect([e.end, e.localEnd]).toEqual(['2026-10-25T04:00:00.000Z', '2026-10-25T05:00']);
    const after = await change(e, { title: 'new', scope: 'this' });
    expect([after.end, after.guests[0]!.answer]).toEqual([e.end, 'yes']);
  });

  it('a task that repeats leaves out the dates that were taken away', async () => {
    const id = await put('task', part('task', ['DUE;VALUE=DATE:20270101', 'DTSTART;VALUE=DATE:20270101', 'RRULE:FREQ=DAILY', 'EXDATE;VALUE=DATE:20270102', 'PERCENT-COMPLETE:80', 'SUMMARY:t'], 'VTODO'));
    const task = (await call(tom, 'get', '/tasks?zone=UTC').expect(200)).body.items.find((t: { id: string }) => t.id === id);
    expect((await call(tom, 'put', `/tasks/${id}`, { done: true, timeZone: 'UTC', version: task.version }).expect(200)).body.due).toBe('2027-01-03');
    expect(await text(id)).not.toContain('PERCENT');
  });

  it('a contact with two addresses on the web, a title and a "Jr."', async () => {
    const id = await store(`contacts/${book}/two.vcf`, 'BEGIN:VCARD\r\nVERSION:3.0\r\nUID:two\r\nN:Smith;John;;Dr.;Jr.\r\nFN:Dr. John Smith Jr.\r\nitem1.URL;type=pref:https://a.example\r\nitem1.X-ABLabel:_$!<HomePage>!$_\r\nitem2.URL:https://b.example\r\nitem2.X-ABLabel:Shop\r\nTITLE:One\r\nTITLE:Two\r\nEND:VCARD\r\n');
    const c = (await call(tom, 'get', `/contacts/${id}`).expect(200)).body;
    const next = { bookId: book, version: c.version, given: c.given, family: 'Smyth', company: c.company, job: 'Three', emails: [], phones: [], addresses: [], birthday: null, website: 'https://new.example', notes: c.notes };
    const { version } = (await call(tom, 'put', `/contacts/${id}`, next).expect(200)).body;
    const now = await text(id);
    for (const l of ['FN:Dr. John Smyth Jr.', 'item1.URL;TYPE=pref:https://new.example', 'item1.X-ABLabel:', 'item2.URL:https://b.example', 'item2.X-ABLabel:Shop', 'TITLE:Three', 'TITLE:Two']) expect(now).toContain(l);
    await call(tom, 'put', `/contacts/${id}`, { ...next, version, website: '' }).expect(200);
    expect(await text(id)).not.toMatch(/item1/);
  });
});
