import crypto from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
  const others = async (p: Person) => (await call(p, 'get', '/accounts').expect(200)).body.items as Array<{ id: string | null; username: string }>;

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

    const before = await server.storage.pool.query('SELECT token_hash FROM sessions WHERE user_id = $1', [tom.id]);
    const back = (await call(lena, 'post', `/accounts/${tom.id}/activate`).expect(200)).body;
    const after = await server.storage.pool.query('SELECT token_hash FROM sessions WHERE user_id = $1', [tom.id]);
    expect(after.rows).toHaveLength(1);
    expect(after.rows).not.toEqual(before.rows);
    const again: Person = { agent: tom.agent, csrf: back.csrfToken, id: tom.id };
    expect(await names(again)).toEqual([]);
    // A page that still shows Lena changes nothing at Tom
    await again.agent.post('/api/v1/files/folders').set('X-CSRF-Token', again.csrf).set('X-Account', lena.id).send({ parentId: null, name: 'mixed' }).expect(409);
    expect((await others(again)).map((o) => o.username)).toEqual(['lena']);
  });

  it('signs out of all of them, so nobody inherits one', async () => {
    const tom = await server.signIn('tom');
    const lena = await add(tom, 'lena');
    const cookies = (lena.agent as unknown as { jar: { getCookies(a: object): Array<{ toValueString(): string }> } }).jar
      .getCookies({ domain: '127.0.0.1', path: '/', secure: false, script: false }).map((c) => c.toValueString()).join('; ');
    expect(cookies).toContain('dainas_accounts=');
    await call(lena, 'post', '/auth/logout').expect(204);
    // Even with a copy of the cookies
    const copy = () => request(server.app.getHttpServer());
    await copy().get('/api/v1/account').set('Cookie', cookies).expect(401);
    const kept = /dainas_accounts=(sid_[0-9a-f]+)/.exec(decodeURIComponent(cookies))![1]!;
    await copy().get('/api/v1/account').set('Cookie', `dainas_sid=${kept}`).expect(401);
  });

  it('ends the others when somebody signs in normally, or after the first session ended', async () => {
    const tom = await server.signIn('tom');
    const lena = await add(tom, 'lena');
    await server.storage.pool.query('DELETE FROM sessions WHERE user_id = $1', [lena.id]);
    // Whoever sits at this computer now asks to add an account, but nobody is signed in to add to
    const admin = await add(lena, 'admin');
    expect(await others(admin)).toEqual([]);
    const { rows } = await server.storage.pool.query(`SELECT s.id FROM sessions s WHERE s.user_id = $1`, [tom.id]);
    expect(rows.length).toBeLessThanOrEqual(1); // The one from the first test, not the one of this browser
    await add(admin, 'tom');
    const res = await admin.agent.post('/api/v1/auth/login').send({ username: 'lena', password: PASSWORD }).expect(200);
    expect(await others({ agent: admin.agent, csrf: res.body.csrfToken, id: lena.id })).toEqual([]);
  });

  it('shows an ended one by name only, and keeps one session per person', async () => {
    const tom = await server.signIn('tom');
    let lena = await add(tom, 'lena');
    lena = await add(lena, 'lena');
    expect((await others(lena)).map((o) => o.username)).toEqual(['tom']);
    await server.storage.pool.query('DELETE FROM sessions WHERE user_id = $1', [tom.id]);
    expect(await others(lena)).toEqual([{ id: null, username: 'tom', displayName: null }]);
    await call(lena, 'post', `/accounts/${tom.id}/activate`).expect(409);
    const back = await add(lena, 'tom');
    expect((await others(back)).map((o) => o.username)).toEqual(['lena']);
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
      await call(admin, 'put', '/account/preferences', { theme: 'dark', density: 'compact', region: 'en-IN' }).expect(200);
      expect((await call(admin, 'get', '/auth/session')).body.preferences).toEqual({ theme: 'dark', density: 'compact', region: 'en-IN' });
      await call(admin, 'put', '/account/preferences', { theme: 'dark', density: 'compact', region: 'xx' }).expect(400);
    } finally {
      await server.close();
    }
  });
});
