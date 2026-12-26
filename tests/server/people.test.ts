import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Lifecycle } from '../../apps/api/src/app.module';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
const call = (p: Person, method: Method, url: string, body?: object) => {
  const r = p.agent[method](`/api/v1${url}`).set('X-CSRF-Token', p.csrf);
  return body === undefined ? r : r.send(body);
};
const login = (server: TestServer, username: string, password: string) =>
  server.http().post('/api/v1/auth/login').send({ username, password });
const own = (server: TestServer, token: string, password: string) =>
  server.http().post('/api/v1/auth/first-password').send({ token, password });

async function put(p: Person, name: string, content: string, more: object = {}) {
  const data = Buffer.from(content);
  const { id } = (await call(p, 'post', '/uploads', { parentId: null, name, size: data.length, ...more }).expect(201)).body;
  if (data.length) await p.agent.put(`/api/v1/uploads/${id}?offset=0`).set('X-CSRF-Token', p.csrf).set('Content-Type', 'application/octet-stream').send(data).expect(200);
  return (await call(p, 'post', `/uploads/${id}/complete`, { sha256: crypto.createHash('sha256').update(data).digest('hex') }).expect(200)).body;
}
const names = async (p: Person, query = '') =>
  ((await call(p, 'get', `/files${query}`).expect(200)).body.items as Array<{ name: string }>).map((i) => i.name).sort();

describe('Passwords from an administrator', () => {
  let server: TestServer;
  let admin: Person;
  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom'] });
    admin = await server.signIn('admin');
  });
  afterAll(() => server.close());

  it('open no session until the person has chosen an own one', async () => {
    await call(admin, 'post', '/admin/users', { username: 'nina', displayName: 'Nina', password: 'given by admin' }).expect(201);
    const res = await login(server, 'nina', 'given by admin').expect(200);
    expect(res.body).toEqual({ authenticated: false, firstPassword: { ticket: expect.any(String) } });
    expect(res.headers['set-cookie']?.join() ?? '').not.toContain('dainas_sid=sid_');
    const token = res.body.firstPassword.ticket as string;
    expect((await own(server, token, 'given by admin').expect(400)).body.code).toBe('SAME_PASSWORD');
    await own(server, token, 'short').expect(400);
    const tries = await Promise.all([own(server, token, 'my own password 1'), own(server, token, 'my own password 2')]);
    expect(tries.map((r) => r.status).sort()).toEqual([200, 401]);
    await login(server, 'nina', 'given by admin').expect(401);
    const mine = tries[0]!.status === 200 ? 'my own password 1' : 'my own password 2';
    expect((await login(server, 'nina', mine).expect(200)).body.authenticated).toBe(true);
  });

  it('come only through one route, which tells and ends everything', async () => {
    const tom = await server.signIn('tom');
    await call(admin, 'patch', `/admin/users/${tom.id}`, { password: 'by the back door' }).expect(400);
    await login(server, 'tom', PASSWORD).expect(200);
    const first = (await login(server, 'nina', 'x').expect(401)).body.code;
    expect(first).toBe('WRONG_CREDENTIALS');
    await call(tom, 'post', `/admin/users/${admin.id}/recover`, { password: 'by a member 123' }).expect(403);
    await call(admin, 'post', `/admin/users/${admin.id}/recover`, { password: 'my own account' }).expect(409);
    await call(admin, 'post', `/admin/users/${crypto.randomUUID()}/recover`, { password: 'nobody at all' }).expect(404);
    await call(admin, 'post', `/admin/users/${tom.id}/recover`, { password: 'given again', secondFactor: 'off' }).expect(400);

    await call(admin, 'post', `/admin/users/${tom.id}/recover`, { password: 'given again' }).expect(204);
    await call(tom, 'get', '/account').expect(401);
    // A second new password makes the first step with the older one worthless
    const ticket = (await login(server, 'tom', 'given again').expect(200)).body.firstPassword.ticket;
    await call(admin, 'post', `/admin/users/${tom.id}/recover`, { password: 'given once more' }).expect(204);
    await own(server, ticket, 'too late for this').expect(401);
    const events = (await call(admin, 'get', '/admin/audit').expect(200)).body.items as Array<{ action: string; target: string }>;
    expect(events.filter((e) => e.action === 'user.password_set').map((e) => e.target)).toEqual(['tom', 'tom']);
    expect(JSON.stringify(events)).not.toContain('given');
    await server.signIn('tom', 'given once more', PASSWORD);
  });

  it('do not skip the second factor, and an administrator can turn that off', async () => {
    const tom = await server.signIn('tom');
    await server.storage.pool.query(`INSERT INTO second_factors (user_id, secret, last_step) VALUES ($1, 'x', 0)`, [tom.id]);
    await call(admin, 'post', `/admin/users/${tom.id}/recover`, { password: 'given a third time' }).expect(204);
    expect((await login(server, 'tom', 'given a third time').expect(200)).body).toEqual({ authenticated: false, secondFactor: { ticket: expect.any(String) } });
    const list = (await call(admin, 'get', '/admin/users').expect(200)).body.items as Array<{ username: string; secondFactor: boolean }>;
    expect(list.find((u) => u.username === 'tom')!.secondFactor).toBe(true);
    await call(admin, 'post', `/admin/users/${tom.id}/recover`, { secondFactor: 'off' }).expect(204);
    await server.signIn('tom', 'given a third time', PASSWORD);
  });
});

describe('Removing a person', () => {
  let server: TestServer;
  let admin: Person;
  let tom: Person;
  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena', 'eve', 'paulo', 'anna'] });
    [admin, tom] = [await server.signIn('admin'), await server.signIn('tom')];
  });
  afterAll(() => server.close());

  it('gives the personal files with versions and trash to the chosen person', async () => {
    const lena = await server.signIn('lena');
    const plan = await put(lena, 'plan.txt', 'one');
    await put(lena, 'plan.txt', 'two', { replaces: plan.versionId });
    const old = await put(lena, 'old.txt', 'in the trash');
    await call(lena, 'delete', `/files/${old.id}`).expect(204);
    const begun = (await call(lena, 'post', '/uploads', { parentId: null, name: 'half.bin', size: 10 }).expect(201)).body;

    for (const [body, status] of [
      [{ files: 'give', to: 'nobody' }, 404], [{ files: 'give', to: 'lena' }, 409], [{ files: 'give' }, 400], [{}, 400],
      [{ files: 'delete', confirm: 'tom' }, 400], [{ files: 'delete' }, 400]
    ] as Array<[object, number]>) {
      expect((await call(admin, 'delete', `/admin/users/${lena.id}`, body)).status, JSON.stringify(body)).toBe(status);
    }
    await call(tom, 'delete', `/admin/users/${lena.id}`, { files: 'delete', confirm: 'lena' }).expect(403);
    await call(lena, 'get', '/account').expect(200); // Nothing happened so far

    await call(admin, 'delete', `/admin/users/${lena.id}`, { files: 'give', to: 'tom' }).expect(204);
    await call(lena, 'get', '/account').expect(401);
    await login(server, 'lena', PASSWORD).expect(401);
    const space = ((await call(tom, 'get', '/spaces').expect(200)).body.items as Array<{ id: string; name: string; role: string }>).find((s) => s.name === 'Files of lena')!;
    expect(space.role).toBe('owner');
    expect(await names(tom, `?space=${space.id}`)).toEqual(['plan.txt']);
    expect((await call(tom, 'get', `/files/${plan.id}/content`).expect(200)).text ?? '').toBe('two');
    expect((await server.storage.pool.query('SELECT 1 FROM versions WHERE node_id = $1', [plan.id])).rowCount).toBe(2);
    expect(((await call(tom, 'get', `/trash?space=${space.id}`).expect(200)).body.items as unknown[]).length).toBe(1);
    expect((await server.storage.pool.query('SELECT 1 FROM uploads WHERE id = $1', [begun.id])).rowCount).toBe(0);
    // The administrator who did it gets no access
    await call(admin, 'get', `/files?space=${space.id}`).expect(404);
  });

  it('keeps the name in the audit log', async () => {
    const events = (await call(admin, 'get', '/admin/audit').expect(200)).body.items as Array<{ action: string; user: string; target: string }>;
    expect(events.find((e) => e.action === 'user.removed')).toMatchObject({ user: 'admin', target: 'lena: files given to tom' });
    expect(events.some((e) => e.action === 'sign_in' && e.user === 'lena')).toBe(true);
  });

  it('deletes the files for good, but not what others have too', async () => {
    const eve = await server.signIn('eve');
    await put(eve, 'only-hers.txt', 'nobody else has this');
    await put(eve, 'shared.txt', 'the same content');
    const his = await put(tom, 'mine.txt', 'the same content');
    const studio = (await call(tom, 'post', '/workspaces', { name: 'Studio', kind: 'business' }).expect(201)).body;
    await call(tom, 'post', `/workspaces/${studio.id}/members`, { username: 'eve' }).expect(201);
    const work = await put(eve, 'work.txt', 'made by eve', { spaceId: studio.id });
    await call(admin, 'delete', `/admin/users/${eve.id}`, { files: 'delete', confirm: 'EVE' }).expect(204);
    await server.app.get(Lifecycle).tidy();
    const hash = crypto.createHash('sha256').update('nobody else has this').digest('hex');
    expect((await server.storage.pool.query('SELECT 1 FROM blobs WHERE hash = $1', [hash])).rowCount).toBe(0);
    expect((await call(tom, 'get', `/files/${his.id}/content`).expect(200)).text).toBe('the same content');
    expect((await call(tom, 'get', `/files/${work.id}/content`).expect(200)).text).toBe('made by eve');
  });

  it('needs another owner for each workspace first', async () => {
    const paulo = await server.signIn('paulo');
    const team = (await call(paulo, 'post', '/workspaces', { name: 'Team', kind: 'business' }).expect(201)).body;
    const res = await call(admin, 'delete', `/admin/users/${paulo.id}`, { files: 'delete', confirm: 'paulo' }).expect(409);
    expect([res.body.code, res.body.details]).toEqual(['LAST_OWNER', { workspaces: ['Team'] }]);
    await call(paulo, 'get', '/account').expect(200); // Still signed in, nothing half done
    await call(admin, 'patch', `/admin/workspaces/${team.id}`, { owner: 'tom' }).expect(204);
    await call(admin, 'delete', `/admin/users/${paulo.id}`, { files: 'delete', confirm: 'paulo' }).expect(204);
  });

  it('ends the apps of the person, sets the limit that was chosen, and lets no two administrators remove each other', async () => {
    const make = async (username: string, role = 'member') => {
      await call(admin, 'post', '/admin/users', { username, displayName: username, password: 'given by admin', role }).expect(201);
      return server.signIn(username, 'given by admin', PASSWORD);
    };
    const uma = await make('uma');
    const device = (await server.http().post('/api/v1/devices/login').send({ kind: 'linux', name: 'laptop' }).expect(201)).body;
    await call(uma, 'post', `/devices/login/${device.userCode}/approve`).expect(204);
    const { deviceToken } = (await server.http().post('/api/v1/devices/login/poll').send({ pollToken: device.pollToken }).expect(200)).body;
    const app = () => server.http().get('/api/v1/sync/scopes').set('Authorization', `Bearer ${deviceToken}`);
    await app().expect(200);
    await call(admin, 'delete', `/admin/users/${uma.id}`, { files: 'give', to: 'tom', quotaBytes: 5000 }).expect(204);
    await app().expect(401);
    const given = ((await call(tom, 'get', '/spaces')).body.items as Array<{ name: string; quotaBytes: number }>).find((x) => x.name === 'Files of uma')!;
    expect(given.quotaBytes).toBe(5000);

    const [a, b] = [await make('boss-a', 'admin'), await make('boss-b', 'admin')];
    const both = await Promise.all([
      call(a, 'delete', `/admin/users/${b.id}`, { files: 'delete', confirm: 'boss-b' }),
      call(b, 'delete', `/admin/users/${a.id}`, { files: 'delete', confirm: 'boss-a' })
    ]);
    expect(both.filter((x) => x.status === 204)).toHaveLength(1);
  });

  it('never has to read a whole table to delete one row', async () => {
    // Without an index on the referring column, PostgreSQL searches the table once per deleted row.
    // 20,000 files took 14 seconds, and blocked others meanwhile.
    const { rows } = await server.storage.pool.query(
      `SELECT k.conrelid::regclass || '.' || a.attname AS missing FROM pg_constraint k
       JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = k.conkey[1]
       WHERE k.contype = 'f' AND k.connamespace = 'public'::regnamespace
         AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = k.conrelid AND i.indkey[0] = k.conkey[1] AND i.indpred IS NULL)
       ORDER BY 1`
    );
    expect(rows.map((r) => String(r.missing))).toEqual([]);
  });

  it('is not possible for the own account', async () => {
    expect((await call(admin, 'delete', `/admin/users/${admin.id}`, { files: 'delete', confirm: 'admin' }).expect(409)).body.code).toBe('OWN_ACCOUNT');
  });

  it('starts again when an upload takes the same locks the other way round', async () => {
    await call(admin, 'post', '/admin/users', { username: 'otto', displayName: 'Otto', password: 'given by admin' }).expect(201);
    const otto = await server.signIn('otto', 'given by admin', PASSWORD);
    const upload = await server.storage.pool.connect();
    try {
      await upload.query('BEGIN');
      await upload.query('SELECT 1 FROM users WHERE id = $1 FOR KEY SHARE', [otto.id]);
      const removal = call(admin, 'delete', `/admin/users/${otto.id}`, { files: 'delete', confirm: 'otto' }).then((r) => r.status);
      await expect
        .poll(async () => Number((await server.storage.pool.query(`SELECT COUNT(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0].n), { interval: 20 })
        .toBe(1);
      // The removal waited first, so the database ends the removal, not the upload
      await upload.query('SELECT 1 FROM spaces WHERE person_id = $1 FOR KEY SHARE', [otto.id]);
      await upload.query('COMMIT');
      expect(await removal).toBe(204);
    } finally {
      upload.release();
    }
  });

  it('works while the person is uploading', async () => {
    const anna = await server.signIn('anna');
    let stop = false;
    const statuses = new Set<number>();
    const load = Array.from({ length: 6 }, async (_, i) => {
      for (let n = 0; !stop && n < 500; n += 1) {
        statuses.add((await call(anna, 'post', '/uploads', { parentId: null, name: `${i}-${n}.bin`, size: 1 })).status);
      }
    });
    await new Promise((r) => setTimeout(r, 150));
    await call(admin, 'delete', `/admin/users/${anna.id}`, { files: 'give', to: 'tom' }).expect(204);
    stop = true;
    await Promise.all(load);
    expect(statuses.has(201)).toBe(true);
    expect([...statuses].filter((x) => ![201, 401, 404, 409, 429, 503].includes(x))).toEqual([]); // Never an unexplained error
    expect((await server.storage.pool.query('SELECT 1 FROM uploads WHERE user_id = $1', [anna.id])).rowCount).toBe(0);
  });
});

describe('Several accounts in one browser', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
  });
  afterAll(() => server.close());

  const add = async (p: Person, username: string): Promise<Person> => {
    const res = await p.agent.post('/api/v1/auth/login').set('X-Add-Account', '1').send({ username, password: PASSWORD }).expect(200);
    return { agent: p.agent, csrf: res.body.csrfToken, id: res.body.user.id };
  };
  const others = async (p: Person) => (await call(p, 'get', '/accounts').expect(200)).body.items as Array<{ id: string; username: string }>;
  const sessions = async (p: Person) => (await server.storage.pool.query('SELECT id FROM sessions WHERE user_id = $1', [p.id])).rowCount;
  const tokenOf = (res: { headers: Record<string, unknown> }) => /dainas_sid=(sid_[0-9a-f]+)/.exec(String(res.headers['set-cookie']))![1]!;
  const withToken = (token: string, url = '/account') => server.http().get(`/api/v1${url}`).set('Cookie', `dainas_sid=${token}`);
  beforeEach(() => server.storage.pool.query('DELETE FROM sessions'));

  it('switches with a new token, and never mixes them', async () => {
    const tom = await server.signIn('tom');
    const lena = await add(tom, 'lena');
    expect(await others(lena)).toEqual([{ id: tom.id, username: 'tom', displayName: 'tom' }]);
    await put(lena, 'from-lena.txt', 'x');
    // Not without the token of the page, and only accounts of this browser
    await lena.agent.post(`/api/v1/accounts/${tom.id}/activate`).expect(403);
    const admin = await server.signIn('admin');
    await call(lena, 'post', `/accounts/${admin.id}/activate`).expect(409);
    await call(admin, 'post', `/accounts/${tom.id}/activate`).expect(409);

    const back = (await call(lena, 'post', `/accounts/${tom.id}/activate`).expect(200)).body;
    const again: Person = { agent: tom.agent, csrf: back.csrfToken, id: tom.id };
    expect(await names(again)).toEqual([]);
    // A page that still shows Lena changes nothing at Tom
    await again.agent.post('/api/v1/files/folders').set('X-CSRF-Token', again.csrf).set('X-Account', lena.id).send({ parentId: null, name: 'mixed' }).expect(409);
    expect((await others(again)).map((o) => o.username)).toEqual(['lena']);
  });

  it('opens nothing with the token of an account that waits, except signing out', async () => {
    const first = await login(server, 'tom', PASSWORD).expect(200);
    const token = tokenOf(first);
    const agent = request.agent(server.app.getHttpServer());
    await agent.post('/api/v1/auth/login').set('Cookie', `dainas_sid=${token}`).set('X-Add-Account', '1').send({ username: 'lena', password: PASSWORD }).expect(200);
    await withToken(token).expect(401);
    const { rows } = await server.storage.pool.query('SELECT parked FROM sessions ORDER BY parked');
    expect(rows).toEqual([{ parked: false }, { parked: true }]);
    const csrf = first.body.csrfToken as string;
    await server.http().post('/api/v1/auth/logout').set('Cookie', `dainas_sid=${token}`).set('X-CSRF-Token', csrf).expect(204);
    expect((await server.storage.pool.query('SELECT 1 FROM sessions')).rowCount).toBe(0);
  });

  it('adds nothing to a browser with the token of an account that waits', async () => {
    const token = tokenOf(await login(server, 'tom', PASSWORD).expect(200));
    const adding = (username: string) =>
      server.http().post('/api/v1/auth/login').set('Cookie', `dainas_sid=${token}`).set('X-Add-Account', '1').send({ username, password: PASSWORD }).expect(200);
    await adding('lena');
    const third = await adding('admin'); // Tom's token again, although Lena is in front now
    expect((await withToken(tokenOf(third), '/accounts').expect(200)).body.items).toEqual([]);
    expect((await server.storage.pool.query('SELECT 1 FROM sessions')).rowCount).toBe(1);
  });

  it('leaves nobody signed in when signing out meets a switch, whoever is first', async () => {
    for (let round = 0; round < 12; round += 1) {
      const tom = await login(server, 'tom', PASSWORD).expect(200);
      const lena = await server.http().post('/api/v1/auth/login').set('Cookie', `dainas_sid=${tokenOf(tom)}`).set('X-Add-Account', '1').send({ username: 'lena', password: PASSWORD }).expect(200);
      const send = (url: string) =>
        server.http().post(`/api/v1${url}`).set('Cookie', `dainas_sid=${tokenOf(lena)}`).set('X-CSRF-Token', lena.body.csrfToken).then((x) => x);
      const requests = [() => send(`/accounts/${tom.body.user.id}/activate`), () => send('/auth/logout')];
      const [a, b] = round % 2 ? requests : [requests[1]!, requests[0]!];
      const answers = await Promise.all([a!(), b!()]);
      const switched = answers.find((x) => x.status === 200);
      if (switched) await withToken(tokenOf(switched)).expect(401);
      expect((await server.storage.pool.query('SELECT 1 FROM sessions')).rowCount, `round ${round}`).toBe(0);
    }
  });

  it('leaves nobody signed in when signing out meets an account that is being added', async () => {
    const tom = await login(server, 'tom', PASSWORD).expect(200);
    const cookie = `dainas_sid=${tokenOf(tom)}`;
    // Holds Lena, so that her sign-in is under way, and has the browser, when the sign-out arrives
    const hold = await server.storage.pool.connect();
    try {
      await hold.query('BEGIN');
      await hold.query('LOCK TABLE audit_events IN EXCLUSIVE MODE');
      const adding = server.http().post('/api/v1/auth/login').set('Cookie', cookie).set('X-Add-Account', '1').send({ username: 'lena', password: PASSWORD }).then((x) => x);
      const waiting = (n: number) =>
        expect
          .poll(async () => Number((await server.storage.pool.query(`SELECT COUNT(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0].n))
          .toBe(n);
      await waiting(1);
      const leaving = server.http().post('/api/v1/auth/logout').set('Cookie', cookie).set('X-CSRF-Token', tom.body.csrfToken).then((x) => x);
      await waiting(2);
      await hold.query('COMMIT');
      expect((await leaving).status).toBe(204);
      await withToken(tokenOf(await adding)).expect(401);
    } finally {
      hold.release();
    }
    expect((await server.storage.pool.query('SELECT 1 FROM sessions')).rowCount).toBe(0);
  });

  it('ends the others when somebody signs in normally, or after the first session ended', async () => {
    const tom = await server.signIn('tom');
    const lena = await add(tom, 'lena');
    await server.storage.pool.query('DELETE FROM sessions WHERE user_id = $1', [lena.id]);
    // Whoever sits at this computer now has no way to Tom, also not by "adding" an account
    await call(lena, 'post', `/accounts/${tom.id}/activate`).expect(401);
    const admin = await add(lena, 'admin');
    expect(await others(admin)).toEqual([]);
    await server.app.get(Lifecycle).tidy();
    expect(await sessions(tom)).toBe(0);
    await add(admin, 'tom');
    const res = await admin.agent.post('/api/v1/auth/login').send({ username: 'lena', password: PASSWORD }).expect(200);
    expect(await others({ agent: admin.agent, csrf: res.body.csrfToken, id: lena.id })).toEqual([]);
    expect([await sessions(admin), await sessions(tom)]).toEqual([0, 0]);
  });

  it('keeps one session per person and five at most, not counting ended ones', async () => {
    const boss = await server.signIn('admin');
    for (const username of ['p1', 'p2', 'p3', 'p4']) {
      await call(boss, 'post', '/admin/users', { username, displayName: username, password: 'given by admin' }).expect(201);
      await server.signIn(username, 'given by admin', PASSWORD);
    }
    let p = await server.signIn('tom');
    const tom = p;
    for (const username of ['p1', 'p1', 'p2', 'p3', 'p4']) p = await add(p, username);
    expect((await others(p)).map((o) => o.username).sort()).toEqual(['p1', 'p2', 'p3', 'tom']);
    const full = await p.agent.post('/api/v1/auth/login').set('X-Add-Account', '1').send({ username: 'lena', password: PASSWORD }).expect(409);
    expect(full.body.code).toBe('TOO_MANY_ACCOUNTS');
    await call(p, 'get', '/account').expect(200); // Nothing changed
    await server.storage.pool.query('UPDATE users SET disabled_at = NOW() WHERE id = $1', [tom.id]);
    p = await add(p, 'lena');
    expect((await others(p)).map((o) => o.username).sort()).toEqual(['p1', 'p2', 'p3', 'p4']);
    await server.storage.pool.query('UPDATE users SET disabled_at = NULL');
  });
});

describe('Audit log', () => {
  it('shows from where, finds, filters, and exports without running anything', async () => {
    const server = await startServer({ people: ['admin', 'tom'], config: { trustProxyHops: 1 } });
    try {
      const from = (ip: string, username: string) => login(server, username, 'wrong password').set('X-Forwarded-For', ip);
      await from('203.0.113.7', 'TOM').expect(401);
      await from('203.0.113.8', 'maybe-a-password').expect(401);
      const [admin, tom] = [await server.signIn('admin'), await server.signIn('tom')];
      await call(tom, 'patch', '/account', { displayName: '=HYPERLINK("x")' }).expect(200);
      const find = async (query: string) => (await call(admin, 'get', `/admin/audit?${query}`).expect(200)).body.items as Array<Record<string, unknown>>;
      const failed = await find('failed=true');
      expect(failed.map((e) => [e['address'], e['target'], e['failed']])).toEqual([['203.0.113.8', null, true], ['203.0.113.7', 'tom', true]]);
      expect(await find('search=113.7')).toHaveLength(1);
      expect(await find('search=%25')).toHaveLength(0); // No pattern characters
      expect((await find('action=sign_in&search=TOM')).every((e) => e['user'] === 'tom')).toBe(true);
      await call(admin, 'get', '/admin/audit?before=x').expect(400);
      await call(tom, 'get', '/admin/audit/export').expect(403);
      const csv = await call(admin, 'get', '/admin/audit/export?search=tom').expect(200);
      expect(csv.headers['content-disposition']).toContain('attachment');
      expect(csv.text).toContain('"tom to =HYPERLINK(""x"")"'); // Harmless: does not begin the cell
      expect(csv.text).not.toContain('maybe');
      await server.storage.pool.query(`INSERT INTO audit_events (action, target) VALUES ('test', '=1+1')`);
      expect((await call(admin, 'get', '/admin/audit/export?action=test').expect(200)).text).toContain(`"'=1+1"`);
      expect((await find('action=audit.exported')).length).toBe(2);
    } finally {
      await server.close();
    }
  });
});

describe('Setup steps', () => {
  it('can be continued later, and tell what is not right', async () => {
    const origin = 'https://cloud.example.com';
    const server = await startServer({ people: ['admin', 'tom'], config: { webOrigin: origin, sessionCookieSecure: false } });
    try {
      const [admin, tom] = [await server.signIn('admin'), await server.signIn('tom')];
      const step = (name: string, from = origin, more = {}) => call(admin, 'put', `/setup/steps/${name}`, { from, ...more });
      await call(tom, 'get', '/setup/checks').expect(403);
      await call(tom, 'put', '/setup/steps/machine', { from: origin }).expect(403);
      await server.http().get('/api/v1/setup/checks').expect(401);
      const first = (await call(admin, 'get', `/setup/checks?from=${encodeURIComponent('http://192.168.1.5:8080')}`).expect(200)).body;
      expect(first).toMatchObject({ done: [], finished: false, address: origin });
      expect(first.checks.find((c: { title: string }) => c.title === 'Address').result).toBe('bad');
      expect((await step('address', 'http://192.168.1.5:8080').expect(409)).body.code).toBe('STEP_NOT_READY');
      expect((await step('finish').expect(409)).body.code).toBe('STEPS_MISSING');
      await step('nonsense').expect(400);
      const late = (await call(admin, 'get', `/setup/checks?from=x&clock=${Date.now() - 120_000}`).expect(200)).body.checks as Array<{ title: string; result: string }>;
      expect(late.find((c) => c.title === 'Clock')!.result).toBe('warning');
      const uploads = path.join(server.storage.dataDir, 'uploads');
      await fs.chmod(uploads, 0o500);
      try {
        expect((await step('machine').expect(409)).body.message).toContain('cannot write');
      } finally {
        await fs.chmod(uploads, 0o700);
      }
      await Promise.all([step('machine').expect(200), step('address', origin, { reach: 'tunnel' }).expect(200)]);
      await step('storage').expect(200);
      expect((await step('finish').expect(200)).body).toMatchObject({ finished: true, reach: 'tunnel' });
    } finally {
      await server.close();
    }
  });
});

describe('Own account', () => {
  it('changes the name and the region, and nothing else', async () => {
    const server = await startServer({ people: ['admin'] });
    try {
      const admin = await server.signIn('admin');
      expect((await call(admin, 'patch', '/account', { displayName: 'Meera Nair' }).expect(200)).body.displayName).toBe('Meera Nair');
      await call(admin, 'patch', '/account', { displayName: 'x', role: 'admin' }).expect(400);
      const [entry] = (await call(admin, 'get', '/admin/audit')).body.items;
      expect(entry).toMatchObject({ action: 'account.name_changed', target: 'admin to Meera Nair' });
      await call(admin, 'put', '/account/preferences', { theme: 'dark', density: 'compact', region: 'en-IN' }).expect(200);
      expect((await call(admin, 'get', '/auth/session')).body.preferences).toEqual({ theme: 'dark', density: 'compact', region: 'en-IN', filesView: 'list' });
      await call(admin, 'put', '/account/preferences', { theme: 'dark', density: 'compact', region: 'xx' }).expect(400);
    } finally {
      await server.close();
    }
  });
});
