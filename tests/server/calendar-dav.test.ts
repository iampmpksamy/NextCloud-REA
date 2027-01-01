import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Collection, EventList } from '@dainas/shared-types';
import { call } from '../helpers/machine';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

const CAL = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"';
const event = (uid: string, more = 'SUMMARY:Site visit', start = 'DTSTART:20270104T090000Z\r\nDTEND:20270104T100000Z') =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//other//app//EN\r\nX-WR-ODD;A="b:c":kept\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTAMP:20260101T000000Z\r\n${start}\r\n${more}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
const card = (uid: string, name: string, more = '') => `BEGIN:VCARD\r\nVERSION:3.0\r\nUID:${uid}\r\nFN:${name}\r\n${more}END:VCARD\r\n`;

describe('Calendars and contacts for other programs', () => {
  let server: TestServer;
  let tom: Person;
  let lena: Person;
  let base: string;
  let own: string;
  let shared: string;
  let book: string;
  let team: string;
  const keys: Record<string, string> = {};

  const ask = async (who: string | null, method: string, at: string, body?: string, headers: Record<string, string> = {}) => {
    const Authorization = who ? { Authorization: `Basic ${Buffer.from(`${who.replace(/-.*/, '')}:${keys[who]!}`).toString('base64')}` } : {};
    const res = await fetch(`${base}${at}`, { method, redirect: 'manual', headers: { ...Authorization, ...headers } as Record<string, string>, ...(body === undefined ? {} : { body }) });
    return { status: res.status, headers: res.headers, body: await res.text() };
  };
  const password = async (p: Person, opens?: string) => String((await call(p, 'post', '/account/app-passwords', { name: 'Phone', ...(opens ? { opens } : {}) }).expect(201)).body.password);
  const hrefs = (body: string) => [...body.matchAll(/<d:response><d:href>([^<]*)/g)].map((m) => decodeURIComponent(m[1]!));
  const names = (body: string) => hrefs(body).map((h) => h.split('/').pop()).sort();
  const sync = (who: string, at: string, token = '') => ask(who, 'REPORT', at, `<d:sync-collection ${CAL}><d:sync-token>${token}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`);
  const tokenIn = (body: string) => /<d:sync-token>([^<]+)<\/d:sync-token><\/d:multistatus>$/.exec(body)![1]!;
  const query = (who: string, at: string, filter: string) => ask(who, 'REPORT', at, `<c:calendar-query ${CAL}><d:prop><d:getetag/></d:prop><c:filter><c:comp-filter name="VCALENDAR">${filter}</c:comp-filter></c:filter></c:calendar-query>`, { Depth: '1' });

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    await server.app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(server.app.getHttpServer().address() as AddressInfo).port}`;
    [tom, lena] = [await server.signIn('tom'), await server.signIn('lena')];
    keys['tom'] = await password(tom, 'work');
    keys['lena'] = await password(lena, 'work');
    keys['tom-files'] = await password(tom);
    team = (await call(tom, 'post', '/workspaces', { name: 'Project', kind: 'business' }).expect(201)).body.id;
    await call(tom, 'post', `/workspaces/${team}/members`, { username: 'lena', role: 'member' }).expect(201);
    own = `/dav/calendars/${((await call(tom, 'get', '/calendars').expect(200)).body.items as Collection[])[0]!.id}/`;
    shared = `/dav/calendars/${(await call(tom, 'post', '/calendars', { name: 'Team', spaceId: team }).expect(201)).body.id}/`;
    book = hrefs((await ask('tom', 'PROPFIND', '/dav/contacts/', undefined, { Depth: '1' })).body)[1]!;
  });
  afterAll(() => server.close());

  it('a password opens either files or calendars, and never both', async () => {
    expect((await ask('tom', 'PROPFIND', '/dav/calendars/', undefined, { Depth: '0' })).status).toBe(207);
    for (const at of ['/dav/files/', '/dav/files/My files/']) expect((await ask('tom', 'PROPFIND', at, undefined, { Depth: '0' })).status).toBe(403);
    expect((await ask('tom-files', 'PROPFIND', '/dav/files/', undefined, { Depth: '0' })).status).toBe(207);
    for (const at of ['/dav/calendars/', '/dav/contacts/', own, book, '/dav/principals/tom/']) expect((await ask('tom-files', 'PROPFIND', at, undefined, { Depth: '0' })).status).toBe(403);
    expect((await ask('tom-files', 'PUT', `${own}x.ics`, event('x'))).status).toBe(403);
    expect((await ask(null, 'PROPFIND', own)).status).toBe(401);
    expect((await ask('tom', 'PROPFIND', own, undefined, { Depth: '0', Origin: 'https://evil.example' })).status).toBe(403);
  });

  it('a program finds everything from the name of the server alone', async () => {
    for (const kind of ['caldav', 'carddav']) {
      const first = await ask(null, 'PROPFIND', `/.well-known/${kind}`);
      expect([first.status, first.headers.get('location')]).toEqual([308, '/dav/']);
    }
    const body = `<d:propfind ${CAL}><d:prop><d:current-user-principal/></d:prop></d:propfind>`;
    expect((await ask('tom', 'PROPFIND', '/dav/', body, { Depth: '0' })).body).toContain('<d:current-user-principal><d:href>/dav/principals/tom/</d:href>');
    expect((await ask('tom', 'PROPFIND', '/dav/principals/lena/', body, { Depth: '0' })).status).toBe(404);
    const home = await ask('tom', 'PROPFIND', '/dav/calendars/', `<d:propfind ${CAL}><d:prop><d:displayname/><c:supported-calendar-component-set/><x:odd xmlns:x="urn:x"/></d:prop></d:propfind>`, { Depth: '1' });
    expect(hrefs(home.body)).toEqual(['/dav/calendars/', own, shared]);
    expect(home.body).toContain('Team (Project)');
    expect(home.body).toContain('name="VTODO"');
    expect(home.body).toMatch(/<odd xmlns="urn:x"\/><\/d:prop><d:status>HTTP\/1\.1 404/);
    expect((await ask('tom', 'OPTIONS', own)).headers.get('dav')).toContain('calendar-access');
  });

  it('gives every text back as it came, byte for byte', async () => {
    const text = event('a1', 'SUMMARY:Gr\u00fc\u00dfe\\, <b>&amp;\u0bb5\r\nX-APPLE-ODD;X="a;b,c":geo:1\\,2\r\nBEGIN:VALARM\r\nTRIGGER:-PT15M\r\nACTION:DISPLAY\r\nEND:VALARM').replace(/\r\n/g, '\n');
    const made = await ask('tom', 'PUT', `${own}a 1.ics`, text, { 'If-None-Match': '*' });
    expect(made.status).toBe(201);
    const got = await ask('tom', 'GET', `${own}a 1.ics`);
    expect([got.body, got.headers.get('etag'), got.headers.get('content-disposition')]).toEqual([text, made.headers.get('etag'), 'attachment']);
    expect((await ask('tom', 'GET', `${own}a 1.ics`, undefined, { 'If-None-Match': made.headers.get('etag')! })).status).toBe(304);
    const many = await ask('tom', 'REPORT', own, `<c:calendar-multiget ${CAL}><d:prop><d:getetag/><c:calendar-data/></d:prop><d:href>${encodeURI(own)}a%201.ics</d:href><d:href>${own}gone.ics</d:href><d:href>${shared}a%201.ics</d:href></c:calendar-multiget>`);
    expect(many.body).toContain('SUMMARY:Gr\u00fc\u00dfe\\, &lt;b&gt;&amp;amp;\u0bb5');
    expect(many.body.match(/404 Not Found/g)).toHaveLength(2);

    // The page changes the title, and everything that it does not know stays
    const { items } = (await call(tom, 'get', '/events?from=2027-01-04T00:00:00Z&to=2027-01-05T00:00:00Z&zone=UTC').expect(200)).body as EventList;
    const e = (await call(tom, 'get', `/events/${items[0]!.id}?zone=UTC`).expect(200)).body;
    await call(tom, 'put', `/events/${e.id}`, { calendarId: e.calendarId, title: 'New; title', location: '', notes: '', allDay: false, start: e.localStart, end: e.localEnd, timeZone: 'UTC', repeat: 'keep', version: e.version }).expect(200);
    const after = (await ask('tom', 'GET', `${own}a 1.ics`)).body;
    for (const l of ['X-WR-ODD;A="b:c":kept', 'PRODID:-//other//app//EN', 'X-APPLE-ODD;X="a;b,c":geo:1\\,2', 'BEGIN:VALARM\r\nTRIGGER:-PT15M', 'SUMMARY:New\\; title', 'DTSTART:20270104T090000Z']) expect(after).toContain(l);
  });

  it('nobody loses a change that the program has not seen', async () => {
    const at = `${own}race.ics`;
    const first = (await ask('tom', 'PUT', at, event('race'))).headers.get('etag')!;
    expect((await ask('tom', 'PUT', at, event('race'), { 'If-None-Match': '*' })).status).toBe(412);
    const second = await ask('tom', 'PUT', at, event('race', 'SUMMARY:2'), { 'If-Match': first });
    expect(second.status).toBe(204);
    expect((await ask('tom', 'PUT', at, event('race', 'SUMMARY:3'), { 'If-Match': first })).status).toBe(412);
    expect((await ask('tom', 'DELETE', at, undefined, { 'If-Match': first })).status).toBe(412);
    expect((await ask('tom', 'GET', at)).body).toContain('SUMMARY:2');
    expect((await ask('tom', 'DELETE', at, undefined, { 'If-Match': second.headers.get('etag')! })).status).toBe(204);
    expect((await ask('tom', 'GET', at)).status).toBe(404);
    // At the same moment: each has seen the same state, and only one of them may be stored
    for (let i = 0; i < 5; i += 1) {
      const etag = (await ask('tom', 'PUT', at, event('race', `SUMMARY:start ${i}`))).headers.get('etag')!;
      const all = await Promise.all([1, 2, 3, 4].map((n) => ask('tom', 'PUT', at, event('race', `SUMMARY:${i} ${n}`), { 'If-Match': etag })));
      expect(all.map((r) => r.status).sort()).toEqual([204, 412, 412, 412]);
    }
    await ask('tom', 'DELETE', at);
  });

  it('refuses what is no event, and says so by its name', async () => {
    const put = (name: string, text: string) => ask('tom', 'PUT', `${own}${name}.ics`, text);
    for (const text of ['hello', '', card('x', 'X'), event('x').replace('UID:x\r\n', ''), event('x').replace(/DTSTART.*\r\n/, ''), event('x').replace('END:VEVENT\r\n', ''), event('x').replaceAll('VEVENT', 'VJOURNAL'), event('x') + event('y')]) {
      const res = await put('bad', text);
      expect([res.status, res.body.includes('valid-calendar-data')]).toEqual([403, true]);
    }
    expect((await put('one', event('same'))).status).toBe(201);
    const twin = await put('two', event('same'));
    expect([twin.status, twin.body.includes('no-uid-conflict')]).toEqual([409, true]);
    expect((await put('big', event('big', `DESCRIPTION:${'x'.repeat(1024 * 1024)}`))).status).toBe(413);
    expect((await ask('tom', 'PROPFIND', own)).status).toBe(403); // Without a depth
    expect((await ask('tom', 'PROPFIND', own, '<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>', { Depth: '0' })).status).toBe(400);
  });

  it('says what is new since last time, and begins anew after a restore', async () => {
    const start = await sync('tom', shared);
    expect(names(start.body)).toEqual([]);
    for (const n of ['s1', 's2', 's3']) await ask('lena', 'PUT', `${shared}${n}.ics`, event(n));
    const more = await sync('tom', shared, tokenIn(start.body));
    expect(names(more.body)).toEqual(['s1.ics', 's2.ics', 's3.ics']);
    await ask('lena', 'DELETE', `${shared}s2.ics`);
    await ask('lena', 'PUT', `${shared}s3.ics`, event('s3', 'SUMMARY:x'));
    const last = await sync('tom', shared, tokenIn(more.body));
    expect(last.body).toMatch(/s2\.ics<\/d:href><d:status>HTTP\/1\.1 404/);
    expect(names(last.body)).toEqual(['s2.ics', 's3.ics']);
    expect(names((await sync('tom', shared, tokenIn(last.body))).body)).toEqual([]);
    // Traces that were taken away, and another database
    await server.storage.pool.query(`UPDATE gone_entries SET deleted_at = NOW() - INTERVAL '1 year'`);
    const { CollectionsService } = await import('../../apps/api/src/modules/work/collections.service');
    await server.app.get(CollectionsService).cleanUp();
    expect((await sync('tom', shared, tokenIn(start.body))).body).toContain('valid-sync-token');
    expect((await sync('tom', shared, tokenIn(last.body))).status).toBe(207);
    await server.storage.pool.query(`UPDATE settings SET value = gen_random_uuid()::text WHERE key = 'generation'`);
    expect((await sync('tom', shared, tokenIn(last.body))).status).toBe(403);
    expect((await sync('tom', shared, 'nonsense')).status).toBe(403);
  });

  it('finds by time and by words', async () => {
    const there = `${shared}`;
    await ask('tom', 'PUT', `${there}rule.ics`, event('rule', 'SUMMARY:Stand-up\r\nRRULE:FREQ=WEEKLY', 'DTSTART;TZID=Europe/Berlin:20270201T230000\r\nDURATION:PT1H'));
    await ask('tom', 'PUT', `${there}todo.ics`, 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VTODO\r\nUID:todo\r\nSUMMARY:Call\r\nDUE;VALUE=DATE:20270301\r\nEND:VTODO\r\nEND:VCALENDAR\r\n');
    const range = (a: string, b: string, comp = 'VEVENT') => query('tom', there, `<c:comp-filter name="${comp}"><c:time-range start="${a}" end="${b}"/></c:comp-filter>`);
    expect(names((await range('20280207T210000Z', '20280207T223000Z')).body)).toEqual(['rule.ics']);
    expect(names((await range('20280207T230000Z', '20280208T223000Z')).body)).toEqual([]);
    expect(names((await range('20270301T000000Z', '20270302T000000Z', 'VTODO')).body)).toEqual(['todo.ics']);
    const word = (w: string) => query('tom', there, `<c:comp-filter name="VEVENT"><c:prop-filter name="SUMMARY"><c:text-match>${w}</c:text-match></c:prop-filter></c:comp-filter>`);
    expect(names((await word('stand')).body)).toEqual(['rule.ics']);
    expect((await query('tom', there, '<c:comp-filter name="VEVENT"><c:odd/></c:comp-filter>')).body).toContain('supported-filter');
  });

  it('members change what is inside, and only managers the calendar itself', async () => {
    const patch = (who: string, prop: string) => ask(who, 'PROPPATCH', shared, `<d:propertyupdate ${CAL} xmlns:a="http://apple.com/ns/ical/"><d:set><d:prop>${prop}</d:prop></d:set></d:propertyupdate>`);
    expect((await patch('lena', '<d:displayname>Hers</d:displayname>')).body).toContain('403 Forbidden');
    expect((await ask('lena', 'DELETE', shared)).status).toBe(403);
    expect((await patch('tom', '<d:displayname>Site (Project)</d:displayname><a:calendar-color>#FF0000FF</a:calendar-color>')).body).toContain('200 OK');
    expect(((await call(tom, 'get', '/calendars').expect(200)).body.items as Collection[]).find((c) => shared.includes(c.id))).toMatchObject({ name: 'Site', colour: 'red' });
    for (const at of [own, `${own}one.ics`, book]) expect((await ask('lena', 'PROPFIND', at, undefined, { Depth: '0' })).status).toBe(404);
    expect((await ask('lena', 'PUT', `${own}hers.ics`, event('hers'))).status).toBe(404);
    expect((await ask('lena', 'REPORT', own, `<c:calendar-query ${CAL}/>`)).status).not.toBe(207);

    const fresh = '/dav/calendars/0b7f2f5e-8d8f-4c5e-9a67-94a0e4b0a001/';
    expect((await ask('lena', 'MKCALENDAR', fresh)).status).toBe(201);
    expect((await ask('tom', 'MKCALENDAR', fresh)).status).toBe(405);
    expect((await ask('tom', 'PROPFIND', fresh, undefined, { Depth: '0' })).status).toBe(404);
    expect((await ask('lena', 'DELETE', fresh)).status).toBe(204);
  });

  it('keeps contacts, and finds them by name or number', async () => {
    await ask('tom', 'PUT', `${book}c1.vcf`, card('c1', 'Lena Sato', 'item1.EMAIL;TYPE=WORK:lena@example.org\r\nitem1.X-ABLabel:Office\r\nTEL;CELL:+91 98\r\n'));
    await ask('tom', 'PUT', `${book}c2.vcf`, card('c2', 'Tom Okafor'));
    const find = (inside: string) => ask('tom', 'REPORT', book, `<b:addressbook-query xmlns:d="DAV:" xmlns:b="urn:ietf:params:xml:ns:carddav"><d:prop><b:address-data/></d:prop><b:filter>${inside}</b:filter></b:addressbook-query>`);
    const sato = await find('<b:prop-filter name="EMAIL"><b:text-match match-type="starts-with">LENA@</b:text-match></b:prop-filter>');
    expect(names(sato.body)).toEqual(['c1.vcf']);
    expect(sato.body).toContain('item1.X-ABLabel:Office');
    expect(names((await find('<b:prop-filter name="TEL"><b:is-not-defined/></b:prop-filter>')).body)).toEqual(['c2.vcf']);
    expect((await ask('tom', 'PUT', `${book}c3.vcf`, event('c3'))).body).toContain('valid-address-data');
  });

  it('is over at once when the person leaves or the password is removed', async () => {
    await call(tom, 'delete', `/workspaces/${team}/members/${lena.id}`).expect(204);
    expect((await ask('lena', 'PUT', `${shared}late.ics`, event('late'))).status).toBe(404);
    const { items } = (await call(lena, 'get', '/account/app-passwords').expect(200)).body;
    expect(items[0].opens).toBe('work');
    await call(lena, 'delete', `/account/app-passwords/${items[0].id}`).expect(204);
    expect((await ask('lena', 'PROPFIND', '/dav/calendars/', undefined, { Depth: '0' })).status).toBe(401);
  });

  // `pip install vdirsyncer`, and its address in VDIRSYNCER
  it.skipIf(!process.env['VDIRSYNCER'])('survives the way through vdirsyncer and back', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dainas-vdir-'));
    const run = async (...args: string[]) => {
      const going = promisify(execFile)(process.env['VDIRSYNCER']!, ['-c', path.join(dir, 'config'), ...args], { env: { ...process.env, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' } });
      going.child.stdin!.end('y\ny\ny\ny\n');
      await going;
    };
    const pair = (name: string, type: string, ext: string) => `[pair ${name}]\na = "${name}l"\nb = "${name}r"\ncollections = ["from b"]\n[storage ${name}l]\ntype = "filesystem"\npath = "${dir}/${name}/"\nfileext = "${ext}"\n[storage ${name}r]\ntype = "${type}"\nurl = "${base}/"\nusername = "tom"\npassword = "${keys['tom']!}"\n`;
    await fs.writeFile(path.join(dir, 'config'), `[general]\nstatus_path = "${dir}/status/"\n${pair('cal', 'caldav', '.ics')}${pair('card', 'carddav', '.vcf')}`);
    await run('discover');
    await run('sync');
    const folder = path.join(dir, 'cal', own.split('/')[3]!);
    const all = await Promise.all((await fs.readdir(folder)).map((f) => fs.readFile(path.join(folder, f), 'utf8')));
    expect(all.some((t) => t.includes('X-APPLE-ODD;X="a;b,c":geo:1\\,2'))).toBe(true);
    await fs.writeFile(path.join(folder, 'new.ics'), event('from-vdir', 'SUMMARY:From outside\r\nX-MINE:1'));
    await run('sync');
    const { items } = (await call(tom, 'get', '/events?from=2027-01-04T00:00:00Z&to=2027-01-05T00:00:00Z&zone=UTC').expect(200)).body as EventList;
    const e = items.find((i) => i.title === 'From outside')!;
    const d = (await call(tom, 'get', `/events/${e.id}?zone=UTC`).expect(200)).body;
    await call(tom, 'put', `/events/${e.id}`, { calendarId: e.calendarId, title: 'Changed here', location: '', notes: '', allDay: false, start: d.localStart, end: d.localEnd, timeZone: 'UTC', repeat: 'keep', version: d.version }).expect(200);
    await run('sync');
    expect(await fs.readFile(path.join(folder, 'new.ics'), 'utf8')).toMatch(/SUMMARY:Changed here[\s\S]*X-MINE:1/);
    await fs.rm(dir, { recursive: true, force: true });
  });
});
