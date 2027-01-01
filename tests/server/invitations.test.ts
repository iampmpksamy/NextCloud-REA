import { afterAll, beforeAll, expect, it } from 'vitest';
import type { EventDetails } from '@dainas/shared-types';
import { MailService } from '../../apps/api/src/modules/mail/mail.service';
import { call } from '../helpers/machine';
import { type MailServer, startMailServer } from '../helpers/mail-server';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

let server: TestServer;
let mail: MailServer;
let admin: Person;
let tom: Person;
let lena: Person;
let mine: string;
let hers: string;
const ready = { host: 'localhost', encryption: 'tls', username: 'cloud', password: 'mail secret', sender: 'cloud@example.com' };

beforeAll(async () => {
  mail = await startMailServer({ password: 'mail secret' });
  server = await startServer({ people: ['admin', 'tom', 'lena'], config: { allowedPrivateHosts: ['localhost'] } });
  [admin, tom, lena] = [await server.signIn('admin'), await server.signIn('tom'), await server.signIn('lena')];
  await server.storage.pool.query(`UPDATE users SET email = username || '@example.com'`);
  mine = (await call(tom, 'get', '/calendars').expect(200)).body.items[0].id;
  hers = (await call(lena, 'get', '/calendars').expect(200)).body.items[0].id;
});
afterAll(async () => {
  await server.close();
  await mail.close();
});
const base = { title: 'Site visit', location: 'Gate 4', allDay: false, start: '2027-02-01T10:00', end: '2027-02-01T11:00', timeZone: 'Asia/Kolkata' };
const guests = (...names: string[]) => names.map((n) => ({ email: `${n}@example.org`, name: n }));
/** To whom, what about, and what the calendar program of the guest should do. */
const sent = async () => {
  await server.app.get(MailService).settled();
  return mail.mails.splice(0).map((m) => {
    const all = m.text.replace(/[A-Za-z0-9+/=\r\n]{200,}/g, (b) => Buffer.from(b, 'base64').toString());
    return [m.to, /^Subject: (.*)/.exec(all)?.[1], /METHOD:(\w+)/.exec(all)?.[1]];
  });
};

it('nobody hears anything before mail works, and nothing is stored by halves', async () => {
  const res = await call(tom, 'post', '/events', { calendarId: mine, ...base, guests: guests('anna'), notify: true }).expect(409);
  expect(res.body.code).toBe('NO_MAIL');
  expect((await call(tom, 'get', '/events?from=2027-01-01T00:00:00Z&to=2027-03-01T00:00:00Z&zone=UTC').expect(200)).body.items).toEqual([]);
  await call(admin, 'put', '/admin/mail', { ...ready, port: mail.port }).expect(200);
  await call(admin, 'post', '/admin/mail/test', { to: 'admin@example.com' }).expect(204);
  const code = /^([A-Z0-9]{4}-[A-Z0-9]{4})\s*$/m.exec(mail.mails.splice(0)[0]!.text)![1]!;
  await call(admin, 'post', '/admin/mail/confirm', { code }).expect(200);
});

it('guests are invited, told about changes, and told when it is off', async () => {
  const e = (await call(tom, 'post', '/events', { calendarId: mine, ...base, guests: guests('anna', 'bert'), notify: true }).expect(201)).body as EventDetails;
  expect(await sent()).toEqual([['anna@example.org', 'Invitation: Site visit', 'REQUEST'], ['bert@example.org', 'Invitation: Site visit', 'REQUEST']]);
  const change = { calendarId: mine, ...base, repeat: 'keep', viewZone: 'UTC' };
  const quiet = (await call(tom, 'put', `/events/${e.id}`, { ...change, start: '2027-02-01T09:00', version: e.version, guests: guests('anna', 'bert') }).expect(200)).body as EventDetails;
  expect(await sent()).toEqual([]);
  const next = (await call(tom, 'put', `/events/${e.id}`, { ...change, version: quiet.version, guests: guests('anna', 'carl'), notify: true }).expect(200)).body as EventDetails;
  expect((await sent()).sort()).toEqual([['anna@example.org', 'Changed: Site visit', 'REQUEST'], ['bert@example.org', 'Cancelled: Site visit', 'CANCEL'], ['carl@example.org', 'Changed: Site visit', 'REQUEST']]);
  await call(tom, 'delete', `/events/${e.id}`, { version: next.version, scope: 'all', viewZone: 'UTC', notify: true }).expect(204);
  expect((await sent()).sort()).toEqual([['anna@example.org', 'Cancelled: Site visit', 'CANCEL'], ['carl@example.org', 'Cancelled: Site visit', 'CANCEL']]);
});

it('who is asked about one date gets this date alone, and who is taken off it keeps the others', async () => {
  const e = (await call(tom, 'post', '/events', { calendarId: mine, ...base, notes: 'Between us', repeat: { every: 'week', days: [1], count: 3 }, guests: guests('anna', 'bert'), notify: true }).expect(201)).body as EventDetails;
  await sent();
  const one = { calendarId: mine, ...base, notes: '', start: '2027-02-08T10:00', end: '2027-02-08T11:00', repeat: 'keep', viewZone: 'UTC', scope: 'this', occurrence: '20270208T043000Z', notify: true };
  const { version } = (await call(tom, 'put', `/events/${e.id}`, { ...one, version: e.version, guests: guests('anna', 'carl') }).expect(200)).body as EventDetails;
  await server.app.get(MailService).settled();
  const texts = mail.mails.splice(0).map((m) => [m.to, m.text.replace(/[A-Za-z0-9+/=\r\n]{200,}/g, (b) => Buffer.from(b, 'base64').toString())] as const).sort();
  expect(texts.map(([to, t]) => [to, /METHOD:(\w+)/.exec(t)?.[1]])).toEqual([['anna@example.org', 'REQUEST'], ['bert@example.org', 'CANCEL'], ['carl@example.org', 'REQUEST']]);
  for (const [, t] of texts) {
    expect(t).toMatch(/RECURRENCE-ID;TZID=Asia\/Kolkata:20270208T100000/);
    expect(t).not.toMatch(/Between us|BEGIN:VEVENT[\s\S]*BEGIN:VEVENT/);
  }
  // All of it is off: those who know one date only hear about this one
  await call(tom, 'delete', `/events/${e.id}`, { version, scope: 'all', viewZone: 'UTC', notify: true }).expect(204);
  expect((await sent()).sort()).toEqual(['anna', 'bert', 'carl'].map((n) => [`${n}@example.org`, 'Cancelled: Site visit', 'CANCEL']));
});

it('many changes at once do not wait for each other', async () => {
  const all = await Promise.all(Array.from({ length: 30 }, async (_, i) => (await call(lena, 'post', '/events', { calendarId: hers, ...base, title: `p${i}` }).expect(201)).body as EventDetails));
  const done = await Promise.all(all.map((e, i) => call(lena, 'put', `/events/${e.id}`, { calendarId: hers, ...base, repeat: 'keep', viewZone: 'UTC', version: e.version, guests: guests(`u${i}`), notify: true })));
  expect(new Set(done.map((r) => r.status))).toEqual(new Set([200]));
  await sent();
  const { rows } = await server.storage.pool.query(`SELECT SUM(target::int)::int AS n FROM audit_events WHERE action = 'calendar.mail' AND user_id = $1`, [lena.id]);
  expect(rows[0].n).toBe(30);
});

it('nobody writes in the name of somebody else, and nobody sends without end', async () => {
  const team = (await call(tom, 'post', '/workspaces', { name: 'Project', kind: 'business' }).expect(201)).body.id;
  await call(tom, 'post', `/workspaces/${team}/members`, { username: 'lena', role: 'member' }).expect(201);
  const shared = (await call(tom, 'post', '/calendars', { name: 'Project', spaceId: team }).expect(201)).body.id;
  const e = (await call(tom, 'post', '/events', { calendarId: shared, ...base, guests: guests('anna') }).expect(201)).body as EventDetails;
  const change = { calendarId: shared, ...base, repeat: 'keep', viewZone: 'UTC', version: e.version, notify: true };
  await call(lena, 'put', `/events/${e.id}`, { ...change, guests: guests('eve') }).expect(403);
  const moved = (await call(lena, 'put', `/events/${e.id}`, { ...change, start: '2027-02-01T09:30', guests: 'keep' }).expect(200)).body as EventDetails;
  await call(lena, 'delete', `/events/${e.id}`, { version: moved.version, scope: 'all', viewZone: 'UTC', notify: true }).expect(204);
  expect(await sent()).toEqual([]);

  let status = 201;
  for (let i = 0; i < 40 && status === 201; i += 1) {
    status = (await call(tom, 'post', '/events', { calendarId: mine, ...base, guests: guests(...Array.from({ length: 50 }, (_, n) => `g${i}x${n}`)), notify: true })).status;
  }
  expect(status).toBe(429);
});
