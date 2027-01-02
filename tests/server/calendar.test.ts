import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Collection, EventDetails, EventList, Task } from '@dainas/shared-types';
import { call } from '../helpers/machine';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

const KOLKATA = 'Asia/Kolkata';
const BERLIN = 'Europe/Berlin';

describe('Calendar', () => {
  let server: TestServer;
  let tom: Person;
  let lena: Person;
  let mira: Person;
  let team: string;
  let mine: string;
  let shared: string;
  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena', 'mira'] });
    [tom, lena, mira] = [await server.signIn('tom'), await server.signIn('lena'), await server.signIn('mira')];
    team = (await call(tom, 'post', '/workspaces', { name: 'Project', kind: 'business' }).expect(201)).body.id;
    await call(tom, 'post', `/workspaces/${team}/members`, { username: 'lena', role: 'member' }).expect(201);
    mine = (await calendars(tom))[0]!.id;
    shared = (await call(tom, 'post', '/calendars', { name: 'Project team', colour: 'green', spaceId: team }).expect(201)).body.id;
  });
  afterAll(() => server.close());

  const calendars = async (p: Person) => (await call(p, 'get', '/calendars').expect(200)).body.items as Collection[];
  const base = { title: 'Survey review', allDay: false, start: '2026-12-23T11:30', end: '2026-12-23T12:15', timeZone: KOLKATA };
  const add = async (p: Person, more: object = {}) => (await call(p, 'post', '/events', { calendarId: mine, ...base, ...more }).expect(201)).body as EventDetails;
  const list = async (p: Person, from: string, to: string, zone = KOLKATA) =>
    (await call(p, 'get', `/events?${new URLSearchParams({ from: `${from}T00:00:00Z`, to: `${to}T00:00:00Z`, zone })}`).expect(200)).body as EventList;
  const starts = async (p: Person, id: string, from: string, to: string, zone?: string) => (await list(p, from, to, zone)).items.filter((e) => e.id === id).map((e) => e.start);
  const get = async (p: Person, id: string, occurrence = '', zone = KOLKATA) => (await call(p, 'get', `/events/${id}?${new URLSearchParams({ occurrence, zone })}`).expect(200)).body as EventDetails;
  const send = (e: EventDetails) => ({ calendarId: e.calendarId, title: e.title, location: e.location, notes: e.notes, allDay: e.allDay, start: e.localStart, end: e.localEnd, timeZone: e.timeZone, repeat: 'keep', version: e.version, viewZone: KOLKATA });
  const change = (p: Person, e: EventDetails, more: object) => call(p, 'put', `/events/${e.id}`, { ...send(e), ...more });
  const data = async (id: string) => String((await server.storage.pool.query('SELECT data FROM entries WHERE id = $1', [id])).rows[0].data);

  it('everybody has one of their own, and a workspace shares its own', async () => {
    expect((await calendars(mira)).map((c) => [c.name, c.space.kind, c.canManage])).toEqual([['Personal', 'personal', true]]);
    expect((await calendars(lena)).map((c) => [c.name, c.space.name, c.canManage])).toEqual([['Personal', 'Files', true], ['Project team', 'Project', false]]);
    await call(lena, 'patch', `/calendars/${shared}`, { name: 'Hers' }).expect(403);
    await call(lena, 'delete', `/calendars/${shared}`).expect(403);
    await call(lena, 'post', '/calendars', { name: 'More', spaceId: team }).expect(403);
    await call(mira, 'patch', `/calendars/${shared}`, { name: 'Hers' }).expect(404);
    await call(mira, 'delete', `/calendars/${mine}`).expect(404);
    expect((await call(tom, 'patch', `/calendars/${shared}`, { colour: 'teal' }).expect(200)).body).toMatchObject({ name: 'Project team', colour: 'teal' });
  });

  it('keeps an event, shows it in any zone, and gives nothing of it to others', async () => {
    const e = await add(tom, { notes: 'Check page 3, access road.\nஅணுகு சாலை; yes', location: 'Site, north' });
    expect(e).toMatchObject({ start: '2026-12-23T06:00:00.000Z', localStart: '2026-12-23T11:30', localEnd: '2026-12-23T12:15', timeZone: KOLKATA, occurrence: null, repeat: null, notes: 'Check page 3, access road.\nஅணுகு சாலை; yes' });
    expect(await starts(tom, e.id, '2026-12-23', '2026-12-24')).toEqual(['2026-12-23T06:00:00.000Z']);
    expect(await starts(tom, e.id, '2026-12-24', '2026-12-25')).toEqual([]);
    for (const p of [lena, mira]) {
      expect((await list(p, '2026-12-01', '2027-01-01')).items.filter((i) => i.id === e.id)).toEqual([]);
      await call(p, 'get', `/events/${e.id}`).expect(404);
      await change(p, e, { title: 'Hers' }).expect(404);
      await call(p, 'delete', `/events/${e.id}`, { version: e.version }).expect(404);
      await call(p, 'post', '/events', { calendarId: mine, ...base }).expect(404);
    }
    expect(await data(e.id)).toMatch(/BEGIN:VTIMEZONE\r\nTZID:Asia\/Kolkata[\s\S]*DTSTART;TZID=Asia\/Kolkata:20261223T113000/);
  });

  it('shares events with the members of a workspace, until they leave', async () => {
    const e = await add(lena, { calendarId: shared, title: 'Drawings' });
    expect((await get(tom, e.id)).title).toBe('Drawings');
    await call(mira, 'get', `/events/${e.id}`).expect(404);
    const moved = (await change(tom, e, { title: 'Drawings 2' }).expect(200)).body as EventDetails;
    // Lena still has the old state open
    expect((await change(lena, e, { title: 'Lost' }).expect(409)).body.code).toBe('CHANGED_MEANWHILE');
    await call(lena, 'delete', `/events/${e.id}`, { version: e.version }).expect(409);
    await call(tom, 'post', `/workspaces/${team}/members`, { username: 'mira', role: 'member' }).expect(201);
    expect((await get(mira, e.id)).title).toBe('Drawings 2');
    await call(tom, 'delete', `/workspaces/${team}/members/${mira.id}`).expect(204);
    await change(mira, moved, { title: 'Too late' }).expect(404);
    // To a calendar of his own: it is gone from the other
    await change(tom, moved, { calendarId: mine }).expect(200);
    await call(lena, 'get', `/events/${e.id}`).expect(404);
  });

  it('repeats at the same time of the clock, also when the clocks change', async () => {
    const e = await add(tom, { start: '2026-10-19T09:00', end: '2026-10-19T10:00', timeZone: BERLIN, repeat: { every: 'week', days: [1, 3] } });
    expect(await starts(tom, e.id, '2026-10-19', '2026-11-03', BERLIN)).toEqual(['2026-10-19T07:00:00.000Z', '2026-10-21T07:00:00.000Z', '2026-10-26T08:00:00.000Z', '2026-10-28T08:00:00.000Z', '2026-11-02T08:00:00.000Z']);
    // Far ahead, without counting all in between
    expect(await starts(tom, e.id, '2126-10-21', '2126-10-22', BERLIN)).toHaveLength(1);
    expect(e.repeat).toEqual({ every: 'week', interval: 1, days: [1, 3], until: null, count: null });
  });

  it('changes or removes one date, and leaves the others alone', async () => {
    const e = await add(tom, { title: 'Daily', start: '2027-02-01T09:00', end: '2027-02-01T09:30', repeat: { every: 'day', until: '2027-02-05' } });
    const seen = async () => (await list(tom, '2027-01-25', '2027-02-10')).items.filter((i) => i.id === e.id);
    const all = await seen();
    expect(all.map((i) => i.occurrence)).toEqual(['20270201T033000Z', '20270202T033000Z', '20270203T033000Z', '20270204T033000Z', '20270205T033000Z']);
    const third = await get(tom, e.id, all[2]!.occurrence!);
    await change(tom, third, { scope: 'this', occurrence: third.occurrence, title: 'Later', start: '2027-02-03T15:00', end: '2027-02-03T15:30' }).expect(200);
    const fourth = await get(tom, e.id, all[3]!.occurrence!);
    await call(tom, 'delete', `/events/${e.id}`, { version: fourth.version, scope: 'this', occurrence: fourth.occurrence, viewZone: KOLKATA }).expect(204);
    expect((await seen()).map((i) => [i.title, i.start])).toEqual([
      ['Daily', '2027-02-01T03:30:00.000Z'], ['Daily', '2027-02-02T03:30:00.000Z'], ['Later', '2027-02-03T09:30:00.000Z'], ['Daily', '2027-02-05T03:30:00.000Z']
    ]);
    await call(tom, 'get', `/events/${e.id}?occurrence=${fourth.occurrence}&zone=${KOLKATA}`).expect(404);

    // All of them one hour later, seen from the last date: the one that was moved and the one that is gone stay so
    const last = await get(tom, e.id, all[4]!.occurrence!);
    await change(tom, last, { scope: 'all', occurrence: last.occurrence, title: 'Daily', start: '2027-02-05T10:00', end: '2027-02-05T10:45' }).expect(200);
    expect((await seen()).map((i) => [i.title, i.start, i.end.slice(11, 16)])).toEqual([
      ['Daily', '2027-02-01T04:30:00.000Z', '05:15'], ['Daily', '2027-02-02T04:30:00.000Z', '05:15'], ['Later', '2027-02-03T09:30:00.000Z', '10:00'], ['Daily', '2027-02-05T04:30:00.000Z', '05:15']
    ]);
    // Repeating ends: one is left
    const now = await get(tom, e.id);
    await change(tom, now, { repeat: null }).expect(200);
    expect((await seen()).map((i) => [i.occurrence, i.start])).toEqual([[null, '2027-02-01T04:30:00.000Z']]);
  });

  it('all day means the same days everywhere', async () => {
    const e = await add(tom, { title: 'Holiday', allDay: true, start: '2026-12-24', end: '2026-12-26', timeZone: null });
    expect(e).toMatchObject({ start: '2026-12-24', end: '2026-12-26', timeZone: null });
    expect(await data(e.id)).toMatch(/DTSTART;VALUE=DATE:20261224\r\nDTEND;VALUE=DATE:20261227\r\n/);
    for (const zone of ['Pacific/Auckland', 'America/Los_Angeles']) {
      expect((await list(tom, '2026-12-25', '2026-12-26', zone)).items.find((i) => i.id === e.id)).toMatchObject({ start: '2026-12-24', end: '2026-12-26' });
    }
    const timed = (await change(tom, e, { allDay: false, start: '2026-12-24T08:00', end: '2026-12-24T09:00', timeZone: KOLKATA }).expect(200)).body;
    expect(timed.start).toBe('2026-12-24T02:30:00.000Z');
  });

  it('refuses what makes no sense, in words', async () => {
    const wrong = async (more: object) => (await call(tom, 'post', '/events', { calendarId: mine, ...base, ...more }).expect(400)).body.message as string;
    expect(await wrong({ end: '2026-12-23T11:00' })).toContain('The end is before the start.');
    expect(await wrong({ start: '2026-02-31T11:00', end: '2026-03-01T11:00' })).toContain('does not exist');
    expect(await wrong({ timeZone: 'Mars/Base' })).toContain('time zone');
    expect(await wrong({ allDay: true })).toContain('Dates for all day');
    expect(await wrong({ repeat: { every: 'day', until: '2027-01-01', count: 3 } })).toContain('not both');
    await call(tom, 'get', '/events?from=2026-01-01T00:00:00Z&to=2029-01-01T00:00:00Z&zone=UTC').expect(400);
  });

  it('a rule that never ends or never fits holds nobody up', async () => {
    const { rows: [own] } = await server.storage.pool.query('SELECT c.id FROM collections c JOIN spaces s ON s.id = c.space_id WHERE s.person_id = $1 AND c.kind = \'calendar\'', [mira.id]);
    for (let i = 0; i < 40; i += 1) {
      await server.storage.pool.query(
        `INSERT INTO entries (collection_id, name, uid, kind, data, version, revision, starts_at) VALUES ($1, $2, $2, 'event', $3, $4, 1, '1970-01-01')`,
        [own.id, `bad${i}`, `BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:bad${i}\r\nDTSTART:19700101T000000Z\r\nRRULE:FREQ=${i % 2 ? 'SECONDLY;COUNT=999999999' : 'YEARLY;BYMONTH=2;BYMONTHDAY=30'}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`, 'x'.repeat(64)]
      );
    }
    const begin = Date.now();
    expect((await list(mira, '2026-12-01', '2027-01-01')).incomplete).toBe(true);
    expect(Date.now() - begin).toBeLessThan(4000);
  });

  describe('Tasks', () => {
    const tasks = async (p: Person) => ((await call(p, 'get', `/tasks?zone=${KOLKATA}`).expect(200)).body as { items: Task[] }).items;
    const put = (p: Person, t: Task, more: object) => call(p, 'put', `/tasks/${t.id}`, { version: t.version, timeZone: KOLKATA, ...more });
    it('are kept beside the events, done, and opened again', async () => {
      const t = (await call(tom, 'post', '/tasks', { calendarId: mine, title: 'Send the proposal', due: '2026-12-23T17:00', timeZone: KOLKATA, priority: 'high' }).expect(201)).body as Task;
      expect(t).toMatchObject({ due: '2026-12-23T11:30:00.000Z', dueLocal: '2026-12-23T17:00', doneAt: null, priority: 'high' });
      const done = (await put(tom, t, { done: true }).expect(200)).body as Task;
      expect(done.doneAt).toBeTruthy();
      expect(await data(t.id)).toMatch(/STATUS:COMPLETED/);
      await put(tom, t, { done: false }).expect(409);
      const open = (await put(tom, done, { done: false, due: null }).expect(200)).body as Task;
      expect(open).toMatchObject({ doneAt: null, due: null, title: 'Send the proposal' });
      await call(lena, 'put', `/tasks/${t.id}`, { version: open.version, timeZone: KOLKATA, done: true }).expect(404);
      expect((await tasks(lena)).map((x) => x.id)).not.toContain(t.id);
      // An event is no task
      await call(tom, 'get', `/events/${t.id}`).expect(404);
      await call(tom, 'delete', `/tasks/${t.id}`, { version: open.version }).expect(204);
      expect(await tasks(tom)).toEqual([]);
    });

    it('with a rule go on to the next date', async () => {
      const t = (await call(tom, 'post', '/tasks', { calendarId: mine, title: 'Water the plants', due: '2026-12-30', timeZone: KOLKATA }).expect(201)).body as Task;
      await server.storage.pool.query(`UPDATE entries SET data = replace(data, 'DUE;', E'RRULE:FREQ=DAILY;COUNT=3\r\nDUE;') WHERE id = $1`, [t.id]);
      const next = (await put(tom, t, { done: true }).expect(200)).body as Task;
      expect(next).toMatchObject({ due: '2026-12-31', doneAt: null, repeats: true });
      const again = (await put(tom, next, { done: true }).expect(200)).body as Task;
      expect(again).toMatchObject({ due: '2027-01-01', doneAt: null });
      expect((await put(tom, again, { done: true }).expect(200)).body.doneAt).toBeTruthy();
    });
  });
});
