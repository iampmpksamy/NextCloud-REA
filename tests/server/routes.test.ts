import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

/** What people may call without being signed in. A new route is not on this list unless somebody decides so. */
const PUBLIC = [
  'GET /api/v1/health', 'GET /api/v1/roadmap', 'GET /api/v1/server-info', 'GET /api/v1/setup', 'POST /api/v1/setup',
  'POST /api/v1/auth/login', 'POST /api/v1/auth/second-factor', 'POST /api/v1/auth/first-password',
  'POST /api/v1/auth/passkey/start', 'POST /api/v1/auth/passkey/finish', 'POST /api/v1/auth/password-reset',
  'POST /api/v1/auth/password-reset/complete', 'POST /api/v1/auth/logout', 'GET /api/v1/auth/session', 'GET /api/v1/auth/options',
  'POST /api/v1/setup/restore', 'POST /api/v1/setup/restore/look', 'POST /api/v1/setup/restore/continue', 'POST /api/v1/setup/restore/open',
  'POST /api/v1/devices/login', 'POST /api/v1/devices/login/poll',
  'GET /api/v1/public/:token', 'POST /api/v1/public/:token/unlock', 'GET /api/v1/public/:token/files', 'GET /api/v1/public/:token/files/:id/content',
  'GET /api/v1/public/:token/files/:id/pdf', 'GET /api/v1/public/:token/files/:id/archive'
].sort();
const FOR_ADMINS = /^\w+ \/api\/v1\/(admin\/|setup\/(checks|steps))/;

interface Layer {
  route?: { path: string; methods: Record<string, boolean> };
}

describe('Every route of the server', () => {
  let server: TestServer;
  let tom: Person;
  let lena: Person;
  let routes: string[];

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    [tom, lena] = [await server.signIn('tom'), await server.signIn('lena')];
    const { stack } = (server.app.getHttpAdapter().getInstance() as { router: { stack: Layer[] } }).router;
    routes = stack.flatMap(({ route }) =>
      route ? Object.keys(route.methods).filter((m) => m !== '_all').map((m) => `${m.toUpperCase()} ${route.path}`) : []
    );
  });
  afterAll(() => server.close());

  const call = (p: Person | null, route: string, id: string, body: object = {}, member = id) => {
    const [method, path] = route.split(' ') as [string, string];
    const url = path.replace(':userId', member).replace(/:\w+/g, id);
    const m = method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete';
    if (!p) return m === 'get' ? server.http().get(url) : server.http()[m](url).send(body);
    const r = p.agent[m](url).set('X-CSRF-Token', p.csrf);
    // The one route that takes bytes instead of JSON
    if (route === 'PUT /api/v1/uploads/:id') return r.query({ offset: 0 }).set('Content-Type', 'application/octet-stream').send(Buffer.from('taken'));
    return m === 'get' ? r : r.send(body);
  };

  it('needs a sign-in, except the few that are meant for everybody', async () => {
    expect(routes.length).toBeGreaterThan(60);
    const open: string[] = [];
    for (const route of routes) {
      const { status } = await call(null, route, crypto.randomUUID());
      if (status !== 401) open.push(route);
    }
    // Two public routes may answer 401 themselves, because a ticket is wrong; so only additions are listed
    expect(open.filter((r) => !PUBLIC.includes(r))).toEqual([]);
    expect(PUBLIC.filter((r) => !routes.includes(r))).toEqual([]);
  });

  it('keeps members out of the administration', async () => {
    const admin = routes.filter((r) => FOR_ADMINS.test(r));
    expect(admin.length).toBeGreaterThan(12);
    for (const route of admin) expect([route, (await call(tom, route, lena.id)).status]).toEqual([route, 403]);
  });

  it('gives nothing away for the IDs of somebody else', async () => {
    const make = async (url: string, body: object) =>
      String((await lena.agent.post(`/api/v1${url}`).set('X-CSRF-Token', lena.csrf).send(body).expect(201)).body.id);
    const folder = await make('/files/folders', { parentId: null, name: 'private' });
    const trashed = await make('/files/folders', { parentId: null, name: 'thrown away' });
    await lena.agent.delete(`/api/v1/files/${trashed}`).set('X-CSRF-Token', lena.csrf).expect(204);
    const upload = await make('/uploads', { parentId: null, name: 'begun.txt', size: 5 });
    const workspace = await make('/workspaces', { name: 'Only Lena', kind: 'family' });
    const personal = String((await lena.agent.get('/api/v1/spaces').expect(200)).body.items[0].id);
    const device = String((await lena.agent.get('/api/v1/devices').expect(200)).body.items[0].id);
    const { rows } = await server.storage.pool.query(
      `INSERT INTO passkeys (user_id, credential_id, public_key, counter, transports, name) VALUES ($1, 'x', 'x', 0, '', 'hers') RETURNING id`,
      [lena.id]
    );
    const shared = await make('/shares', { kind: 'link', itemId: folder, expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    const label = await make('/tags', { name: 'private label' });
    await lena.agent.post('/api/v1/tags/assign').set('X-CSRF-Token', lena.csrf).send({ ids: [folder], add: [label] }).expect(204);
    const { rows: told } = await server.storage.pool.query(`INSERT INTO notifications (user_id, kind, topic, title, text) VALUES ($1, 'backup', 'x', 'private', 'private') RETURNING id`, [lena.id]);
    const app = await make('/account/app-passwords', { name: 'her scanner' });
    const locked = await make('/uploads', { parentId: null, name: 'locked.txt', size: 0 });
    await lena.agent.post(`/api/v1/uploads/${locked}/complete`).set('X-CSRF-Token', lena.csrf).send({ sha256: crypto.createHash('sha256').digest('hex') }).expect(200);
    const { rows: [node] } = await server.storage.pool.query("SELECT id FROM nodes WHERE name = 'locked.txt'");
    await lena.agent.put(`/api/v1/files/${node.id}/lock`).set('X-CSRF-Token', lena.csrf).send({ minutes: 30 }).expect(200);
    const collection = async (kind: string) => String((await lena.agent.get(`/api/v1/${kind}`).expect(200)).body.items[0].id);
    const [calendar, book] = [await collection('calendars'), await collection('address-books')];
    const event = await make('/events', { calendarId: calendar, title: 'private', start: '2027-01-04T10:00', end: '2027-01-04T11:00', allDay: false, timeZone: 'UTC' });
    const task = await make('/tasks', { calendarId: calendar, title: 'private', timeZone: 'UTC' });
    const contact = await make('/contacts', { bookId: book, given: 'private' });
    const ids = [calendar, book, event, task, contact, app, String(node.id), String(told[0].id), label, shared, folder, trashed, upload, workspace, personal, device, String(rows[0].id), lena.id];
    const state = async () =>
      JSON.stringify(
        await Promise.all(
          [
            ...['nodes', 'versions', 'uploads', 'spaces', 'memberships', 'passkeys', 'second_factors', 'users', 'shares', 'favourites', 'tags', 'node_tags', 'notifications', 'notification_settings', 'app_passwords', 'locks', 'collections', 'entries', 'gone_entries'].map((t) => `SELECT t::text AS row FROM ${t} t`),
            'SELECT id::text AS row FROM sessions'
          ].map(async (sql) => (await server.storage.pool.query(`${sql} ORDER BY 1`)).rows)
        )
      );
    const before = await state();

    const targeted = routes.filter((r) => r.includes(':') && !FOR_ADMINS.test(r));
    expect(targeted.length).toBeGreaterThan(20);
    const body = { name: 'taken', parentId: null, username: 'tom', role: 'owner', sha256: '0'.repeat(64), rights: 'edit' };
    for (const route of targeted) {
      for (const id of ids) {
        // For members of a workspace: also with Tom's own ID, and with Lena's
        for (const member of route.includes(':userId') ? [tom.id, lena.id] : [id]) {
          const res = await call(tom, route, id, body, member);
          expect([400, 404, 409], `${route} with ${id}, ${member}: ${res.status}`).toContain(res.status);
          expect(JSON.stringify(res.body)).not.toMatch(/private|thrown away|begun|Only Lena|hers/);
        }
      }
    }
    // The same through the address or the body
    for (const id of ids) {
      for (const url of [`/shares?item=${id}`, `/files?folder=${id}`, `/files?space=${id}`, `/trash?space=${id}`, `/sync/changes?space=${id}`, `/sync/changes?item=${id}`]) {
        const res = await tom.agent.get(`/api/v1${url}`);
        expect([400, 404], `${url}: ${res.status}`).toContain(res.status);
      }
      for (const [url, extra] of [['/files/folders', { name: 'x' }], ['/uploads', { name: 'x', size: 1 }]] as const) {
        for (const place of [{ parentId: id }, { parentId: null, spaceId: id }]) {
          expect([400, 404]).toContain((await tom.agent.post(`/api/v1${url}`).set('X-CSRF-Token', tom.csrf).send({ ...extra, ...place })).status);
        }
      }
      expect([400, 404]).toContain((await tom.agent.post('/api/v1/tags').set('X-CSRF-Token', tom.csrf).send({ name: 'x', spaceId: id })).status);
      expect([400, 404]).toContain((await tom.agent.post('/api/v1/tags/assign').set('X-CSRF-Token', tom.csrf).send({ ids: [folder], add: [id] })).status);
      expect((await tom.agent.get(`/api/v1/search?tag=${id}`).expect(200)).body.items).toEqual([]);
      await tom.agent.post('/api/v1/notifications/read').set('X-CSRF-Token', tom.csrf).send({ ids: [id] }).expect(204);
      expect([400, 404]).toContain((await tom.agent.delete(`/api/v1/trash?space=${id}`).set('X-CSRF-Token', tom.csrf)).status);
    }
    // With bodies that are right in everything but the IDs
    const times = { title: 'x', start: '2027-01-04T10:00', end: '2027-01-04T11:00', allDay: false, timeZone: 'UTC' };
    const send = (method: 'post' | 'put', url: string, data: object) => tom.agent[method](`/api/v1${url}`).set('X-CSRF-Token', tom.csrf).send(data);
    await send('post', '/events', { ...times, calendarId: calendar }).expect(404);
    await send('post', '/tasks', { title: 'x', timeZone: 'UTC', calendarId: calendar }).expect(404);
    await send('post', '/contacts', { given: 'x', bookId: book }).expect(404);
    await send('post', '/calendars', { name: 'x', spaceId: workspace }).expect(404);
    for (const url of [`/photos/timeline?zone=UTC&where=${workspace}`, `/photos/timeline?zone=UTC&where=${personal}`, `/activity?zone=UTC&person=${lena.id}`, '/notes', '/contacts']) {
      expect((await tom.agent.get(`/api/v1${url}`).expect(200)).body.items, url).toEqual([]);
    }
    expect(await state()).toBe(before);
  });

  it('knows nothing of the connection with another server any more', async () => {
    for (const url of ['/servers/discover', '/auth/credentials', '/auth/login-flow/start', '/auth/login-flow/poll', '/diagnostics', '/config/public', '/ai/capabilities']) {
      expect((await tom.agent.get(`/api/v1${url}`)).status, url).toBe(404);
      expect((await tom.agent.post(`/api/v1${url}`).set('X-CSRF-Token', tom.csrf).send({ serverUrl: 'https://example.com' })).status, url).toBe(404);
    }
  });
});
