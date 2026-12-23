import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../apps/api/src/config';
import { hashPassword, verifyPassword } from '../../apps/api/src/common/crypto.util';
import { createStorage, PASSWORD, startServer, type Person, type TestServer } from '../helpers/test-server';

const write = (p: Person, method: 'post' | 'put' | 'patch' | 'delete', url: string) =>
  p.agent[method](`/api/v1${url}`).set('X-CSRF-Token', p.csrf);

describe('Setting up a new server', () => {
  let server: TestServer;
  beforeAll(async () => {
    server = await startServer();
  });
  afterAll(() => server.close());

  const setup = (code: string, username = 'meera') =>
    server.http().post('/api/v1/setup').send({ code, username, displayName: 'Meera', password: PASSWORD });

  it('needs the code from the log, works once, and signs the administrator in', async () => {
    expect((await server.http().get('/api/v1/setup')).body).toEqual({ needed: true, restored: false });
    expect((await setup('AAAA-BBBB-CCCC').expect(403)).body.code).toBe('WRONG_SETUP_CODE');

    // Two people press the button at the same moment: one administrator, not two
    const both = await Promise.all([setup(server.setupCode, 'meera'), setup(server.setupCode.toLowerCase(), 'intruder')]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const won = both.find((r) => r.status === 201)!;
    expect(won.body.user.role).toBe('admin');
    expect(String(won.headers['set-cookie'])).toMatch(/dainas_sid=sid_[0-9a-f]{64};.*HttpOnly/);

    expect((await server.http().get('/api/v1/setup')).body).toEqual({ needed: false, restored: false });
    await setup(server.setupCode, 'later').expect(409);
    expect((await server.storage.pool.query('SELECT 1 FROM users')).rowCount).toBe(1);
  });
});

describe('People, sessions and devices', () => {
  let server: TestServer;
  let admin: Person;
  let tom: Person;
  let lena: Person;
  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    admin = await server.signIn('admin');
    tom = await server.signIn('TOM'); // Names ignore case
    lena = await server.signIn('lena');
  });
  afterAll(() => server.close());

  it('stores only hashes of passwords and tokens', async () => {
    const dump = JSON.stringify([
      (await server.storage.pool.query('SELECT * FROM users')).rows,
      (await server.storage.pool.query('SELECT * FROM sessions')).rows
    ]);
    expect(dump).not.toContain(PASSWORD);
    expect(dump).not.toMatch(/sid_[0-9a-f]{10}/);
    const hash = await hashPassword('pässword one');
    expect(await verifyPassword('pässword one', hash)).toBe(true);
    expect(await verifyPassword('password one', hash)).toBe(false);
    expect(await hashPassword('pässword one')).not.toBe(hash);
  });

  it('answers the same for a wrong name and a wrong password', async () => {
    const answers = await Promise.all(
      ['tom', 'nobody'].map((username) =>
        server.http().post('/api/v1/auth/login').send({ username, password: 'wrong password' }).expect(401)
      )
    );
    const [a, b] = answers.map((r) => ({ code: r.body.code, message: r.body.message, cookie: r.headers['set-cookie'] }));
    expect(a).toEqual(b);
    expect(a!.cookie).toBeUndefined();
  });

  it('refuses writes without the token of the same session or from another site', async () => {
    const body = { theme: 'dark', density: 'compact' };
    expect((await tom.agent.put('/api/v1/account/preferences').send(body).expect(403)).body.code).toBe('CSRF_INVALID');
    await tom.agent.put('/api/v1/account/preferences').set('X-CSRF-Token', lena.csrf).send(body).expect(403);
    const foreign = await write(tom, 'put', '/account/preferences').set('Origin', 'https://evil.example').send(body).expect(403);
    expect(foreign.body.code).toBe('CROSS_SITE_BLOCKED');
    await write(tom, 'put', '/account/preferences').send(body).expect(200);
    expect((await lena.agent.get('/api/v1/auth/session')).body.preferences.theme).toBe('system');
  });

  it('keeps administration to administrators, and a changed role counts at once', async () => {
    for (const url of ['/admin/users', '/admin/audit', '/admin/status']) {
      await tom.agent.get(`/api/v1${url}`).expect(403);
      await server.http().get(`/api/v1${url}`).expect(401);
      await admin.agent.get(`/api/v1${url}`).expect(200);
    }
    await write(tom, 'patch', `/admin/users/${tom.id}`).send({ role: 'admin' }).expect(403);
    await write(admin, 'patch', `/admin/users/${tom.id}`).send({ role: 'admin' }).expect(200);
    await tom.agent.get('/api/v1/admin/users').expect(200);
    await write(admin, 'patch', `/admin/users/${tom.id}`).send({ role: 'member' }).expect(200);
    await tom.agent.get('/api/v1/admin/users').expect(403);
  });

  it('never loses the last administrator, not even when two act together', async () => {
    const alone = await write(admin, 'patch', `/admin/users/${admin.id}`).send({ role: 'member' }).expect(409);
    expect(alone.body.code).toBe('LAST_ADMIN');
    await write(admin, 'patch', `/admin/users/${admin.id}`).send({ disabled: true }).expect(409);

    await write(admin, 'patch', `/admin/users/${lena.id}`).send({ role: 'admin' }).expect(200);
    const both = await Promise.all([
      write(admin, 'patch', `/admin/users/${lena.id}`).send({ role: 'member' }),
      write(lena, 'patch', `/admin/users/${admin.id}`).send({ role: 'member' })
    ]);
    expect(both.filter((r) => r.status === 200).length).toBe(1);
    const left = await server.storage.pool.query(`SELECT username FROM users WHERE role = 'admin'`);
    expect(left.rowCount).toBe(1);
    await server.storage.pool.query(`UPDATE users SET role = CASE username WHEN 'admin' THEN 'admin' ELSE 'member' END`);
  });

  it('refuses a taken name and a short password', async () => {
    const add = (username: string, password: string) =>
      write(admin, 'post', '/admin/users').send({ username, displayName: 'X', password });
    expect((await add('Tom', PASSWORD).expect(409)).body.code).toBe('USERNAME_TAKEN');
    await add('newone', 'short').expect(400);
    await add('../etc', PASSWORD).expect(400);
  });

  it('signs a disabled person out at once', async () => {
    await write(admin, 'post', '/admin/users').send({ username: 'gone', displayName: 'Gone', password: 'the first password' }).expect(201);
    const gone = await server.signIn('gone', 'the first password', PASSWORD);
    await write(admin, 'patch', `/admin/users/${gone.id}`).send({ disabled: true }).expect(200);
    await gone.agent.get('/api/v1/files').expect(401);
    await server.http().post('/api/v1/auth/login').send({ username: 'gone', password: PASSWORD }).expect(401);
    await write(admin, 'patch', `/admin/users/${gone.id}`).send({ disabled: false }).expect(200);
    await server.signIn('gone');
  });

  it('changes a password only with the old one, and signs out everywhere else', async () => {
    const here = await server.signIn('gone');
    const there = await server.signIn('gone');
    const next = 'a brand new password';
    const change = (current: string) => write(here, 'post', '/account/password').send({ current, next });
    expect((await change('not the password').expect(403)).body.code).toBe('WRONG_PASSWORD');
    await there.agent.get('/api/v1/account').expect(200);
    await change(PASSWORD).expect(204);
    await there.agent.get('/api/v1/account').expect(401);
    await here.agent.get('/api/v1/account').expect(200);
    await server.signIn('gone', next);
  });

  const connect = async (kind = 'windows', name = 'OFFICE-PC') =>
    (await server.http().post('/api/v1/devices/login').send({ kind, name }).expect(201)).body as {
      pollToken: string;
      userCode: string;
      approveUrl: string;
    };
  const poll = async (pollToken: string) =>
    (await server.http().post('/api/v1/devices/login/poll').send({ pollToken }).expect(200)).body;
  const as = (token: string, url = '/files') => server.http().get(`/api/v1${url}`).set('Authorization', `Bearer ${token}`);

  it('connects an app after approval in the browser, and cuts it off when revoked', async () => {
    const login = await connect();
    expect(login.approveUrl).toContain(`/link?code=${login.userCode}`);
    expect(await poll(login.pollToken)).toEqual({ status: 'pending' });
    expect((await tom.agent.get(`/api/v1/devices/login/${login.userCode}`)).body).toEqual({ kind: 'windows', name: 'OFFICE-PC' });
    await server.http().post(`/api/v1/devices/login/${login.userCode}/approve`).expect(401);
    await write(tom, 'post', `/devices/login/${login.userCode.toLowerCase()}/approve`).expect(204);
    await write(lena, 'post', `/devices/login/${login.userCode}/approve`).expect(404); // Already taken

    // The app asks twice at once: one token, not two
    const answers = await Promise.all([poll(login.pollToken), poll(login.pollToken)]);
    expect(answers.map((a) => a.status).sort()).toEqual(['approved', 'expired']);
    const { deviceToken, user } = answers.find((a) => a.status === 'approved')!;
    expect(user.username).toBe('tom');
    await as(deviceToken).expect(200);
    await server.http().get('/api/v1/files').set('Cookie', `dainas_sid=${deviceToken}`).expect(401);

    // A connected app cannot approve further apps by itself
    const second = await connect('linux', 'laptop');
    await server
      .http()
      .post(`/api/v1/devices/login/${second.userCode}/approve`)
      .set('Authorization', `Bearer ${deviceToken}`)
      .expect(403);

    const list = (await tom.agent.get('/api/v1/devices')).body.items as Array<{ id: string; name: string; current: boolean }>;
    expect(list.filter((d) => d.current)).toHaveLength(1);
    const pc = list.find((d) => d.name === 'OFFICE-PC')!;
    await write(lena, 'delete', `/devices/${pc.id}`).expect(404);
    await as(deviceToken).expect(200);
    await write(tom, 'delete', `/devices/${pc.id}`).expect(204);
    await as(deviceToken).expect(401);
  });

  it('lets a code expire', async () => {
    const login = await connect('android', 'Pixel');
    await server.storage.pool.query(`UPDATE device_logins SET expires_at = NOW()`);
    await write(tom, 'post', `/devices/login/${login.userCode}/approve`).expect(404);
    expect(await poll(login.pollToken)).toEqual({ status: 'expired' });
  });

  it('forgets approved but uncollected codes when the password changes or others are signed out', async () => {
    await write(admin, 'post', '/admin/users').send({ username: 'codes', displayName: 'Codes', password: 'the first password' }).expect(201);
    const p = await server.signIn('codes', 'the first password', PASSWORD);
    const approved = async () => {
      const login = await connect();
      await write(p, 'post', `/devices/login/${login.userCode}/approve`).expect(204);
      return login.pollToken;
    };
    let token = await approved();
    await write(p, 'post', '/devices/revoke-others').expect(204);
    expect(await poll(token)).toEqual({ status: 'expired' });

    token = await approved();
    await write(p, 'post', '/account/password').send({ current: PASSWORD, next: 'another good password' }).expect(204);
    expect(await poll(token)).toEqual({ status: 'expired' });

    token = await approved();
    await write(admin, 'patch', `/admin/users/${p.id}`).send({ disabled: true }).expect(200);
    await write(admin, 'patch', `/admin/users/${p.id}`).send({ disabled: false }).expect(200);
    expect(await poll(token)).toEqual({ status: 'expired' });
    const { rows } = await server.storage.pool.query('SELECT 1 FROM sessions WHERE user_id = $1', [p.id]);
    expect(rows).toHaveLength(0);
  });

  it('forgets the codes that a browser approved when only that browser is revoked', async () => {
    const [owner, intruder] = [await server.signIn('codes', 'another good password'), await server.signIn('codes', 'another good password')];
    const login = await connect();
    await write(intruder, 'post', `/devices/login/${login.userCode}/approve`).expect(204);
    const mine = await connect();
    await write(owner, 'post', `/devices/login/${mine.userCode}/approve`).expect(204);
    const devices = (await intruder.agent.get('/api/v1/devices')).body.items as Array<{ id: string; current: boolean }>;
    await write(owner, 'delete', `/devices/${devices.find((d) => d.current)!.id}`).expect(204);
    expect(await poll(login.pollToken)).toEqual({ status: 'expired' });
    expect((await poll(mine.pollToken)).status).toBe('approved');
  });

  it('protects the last administrator also when the address has capital letters', async () => {
    const id = admin.id.toUpperCase();
    expect((await write(admin, 'patch', `/admin/users/${id}`).send({ disabled: true }).expect(409)).body.code).toBe('LAST_ADMIN');
    await write(admin, 'patch', `/admin/users/${id}`).send({ role: 'member' }).expect(409);
  });

  it('opens no session with a password that is being changed at that moment', async () => {
    const p = await server.signIn('codes', 'another good password');
    for (let round = 0; round < 4; round += 1) {
      const [old, next] = [`password number ${round}`, `password number ${round + 1}`];
      if (round === 0) await write(p, 'post', '/account/password').send({ current: 'another good password', next: old }).expect(204);
      const signIns = Array.from({ length: 4 }, () => server.http().post('/api/v1/auth/login').send({ username: 'codes', password: old }));
      await Promise.all([write(p, 'post', '/account/password').send({ current: old, next }).expect(204), ...signIns]);
      const { rows } = await server.storage.pool.query('SELECT 1 FROM sessions WHERE user_id = $1', [p.id]);
      expect(rows, `round ${round}`).toHaveLength(1); // Only the browser that changed it
    }
  });

  it('refuses a device that the person does not know', async () => {
    const login = await connect('linux', 'stranger');
    await server.http().delete(`/api/v1/devices/login/${login.userCode}`).expect(401);
    await write(tom, 'delete', `/devices/login/${login.userCode}`).expect(204);
    expect(await poll(login.pollToken)).toEqual({ status: 'refused' }); // Once, so that the app can say so
    expect(await poll(login.pollToken)).toEqual({ status: 'expired' });
    await write(tom, 'post', `/devices/login/${login.userCode}/approve`).expect(404);
  });

  it('does nothing for a page that still shows another person', async () => {
    const expected = (id: string) => tom.agent.get('/api/v1/files').set('X-Account', id);
    await expected(tom.id).expect(200);
    expect((await expected(lena.id).expect(409)).body.code).toBe('ACCOUNT_CHANGED');
    await write(tom, 'post', '/files/folders').set('X-Account', lena.id).send({ parentId: null, name: 'wrong place' }).expect(409);
  });

  it('answers odd input with an explanation, not with an internal error', async () => {
    await server.http().post('/api/v1/auth/login').send({ username: 'to\u0000m', password: 'x' }).expect(401);
    await server.http().post('/api/v1/auth/login').send({ username: 'adm\u0130n', password: PASSWORD }).expect(401);
    await server.http().post('/api/v1/devices/login').send({ kind: 'linux', name: 'a\u0000b' }).expect(400);
    await write(tom, 'post', '/uploads').send({ parentId: null, name: 'x', size: 1, modifiedAt: '0000-01-01T00:00:00Z' }).expect(400);
  });

  it('ends all other sessions, and its own on signing out', async () => {
    const other = await server.signIn('lena');
    await write(lena, 'post', '/devices/revoke-others').expect(204);
    await other.agent.get('/api/v1/account').expect(401);
    await write(lena, 'post', '/auth/logout').expect(204);
    await lena.agent.get('/api/v1/account').expect(401);
  });

  it('ends a session that was not used in time', async () => {
    const p = await server.signIn('lena');
    await server.storage.pool.query(`UPDATE sessions SET last_seen_at = NOW() - INTERVAL '1 day', expires_at = NOW() + INTERVAL '1 hour'`);
    await p.agent.get('/api/v1/account').expect(200);
    const { rows } = await server.storage.pool.query(
      `SELECT BOOL_OR(expires_at > NOW() + INTERVAL '6 days') AS extended FROM sessions WHERE user_id = $1`,
      [p.id]
    );
    expect(rows[0].extended).toBe(true);
    await server.storage.pool.query('UPDATE sessions SET expires_at = NOW() WHERE user_id = $1', [p.id]);
    await p.agent.get('/api/v1/account').expect(401);
  });

  it('writes an audit log without passwords or typed names', async () => {
    await server.http().post('/api/v1/auth/login').send({ username: 'my-secret-typed-here', password: 'x' }).expect(401);
    const items = (await admin.agent.get('/api/v1/admin/audit')).body.items as Array<{ id: number; action: string }>;
    const actions = new Set(items.map((e) => e.action));
    for (const a of ['server.set_up', 'user.created', 'user.changed', 'sign_in', 'sign_in.failed', 'device.connected', 'device.revoked']) {
      expect(actions, a).toContain(a);
    }
    expect(JSON.stringify(items)).not.toMatch(/my-secret|correct horse|brand new/);
    const page = await admin.agent.get(`/api/v1/admin/audit?before=${items[2]!.id}`).expect(200);
    expect(page.body.items[0].id).toBeLessThan(items[2]!.id);
  });
});

describe('Limits and start-up checks', () => {
  it('limits sign-in attempts per address and per name', async () => {
    const server = await startServer({ people: ['admin'], config: { trustProxyHops: 1 } });
    await server.app.close();
    const limited = await startServer({ storage: server.storage, config: { trustProxyHops: 1, rateLimitEnabled: true } });
    try {
      const attempt = (ip: string, username: string) =>
        limited.http().post('/api/v1/auth/login').set('X-Forwarded-For', ip).send({ username, password: 'wrong' });
      for (let i = 0; i < 10; i += 1) await attempt('198.51.100.1', 'admin').expect(401);
      // Refused requests do not use up the tries that everybody shares for this name
      for (let i = 0; i < 30; i += 1) await attempt('198.51.100.1', 'admin').expect(429);
      const blocked = await attempt('198.51.100.1', 'other').expect(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      // Only the entry of our own proxy counts, whatever the client writes before it
      await attempt('203.0.113.77, 198.51.100.1', 'other').expect(429);

      for (let i = 0; i < 10; i += 1) await attempt(`203.0.113.${i}`, 'admin').expect(401);
      await attempt('203.0.113.99', 'ADMIN').expect(429);

      // One IPv6 network is one client
      for (let i = 0; i < 10; i += 1) await attempt(`2001:db8:1:2::${i + 1}`, `v6-${i}`).expect(401);
      await attempt('2001:db8:1:2:ffff::9', 'v6').expect(429);
      await attempt('2001:db8:1:3::1', 'v6').expect(401);
    } finally {
      await limited.close();
      await server.storage.remove();
    }
  });

  it('refuses a data folder of another installation, and an old database', async () => {
    const [a, b] = await Promise.all([startServer({ people: ['admin'] }), createStorage()]);
    const mixed = { ...a.storage, dataDir: b.dataDir };
    try {
      await a.app.close();
      await expect(startServer({ storage: mixed })).rejects.toThrow(/does not belong to this database/);
      const again = await startServer({ storage: a.storage });
      await again.signIn('admin');
      await again.app.close();

      await b.pool.query('CREATE TABLE server_connections (x INT)');
      await expect(startServer({ storage: b })).rejects.toThrow(/0\.1 or 0\.2/);
      expect((await b.pool.query(`SELECT to_regclass('users') AS t`)).rows[0].t).toBeNull();
    } finally {
      await a.storage.remove();
      await b.remove();
    }
  });
});

describe('Settings', () => {
  const names = ['SESSION_COOKIE_SECURE', 'RATE_LIMIT_ENABLED', 'RESERVED_DISK_BYTES', 'TRUST_PROXY_HOPS', 'API_PORT', 'PGHOST'];
  const before = names.map((n) => process.env[n]);
  afterEach(() => names.forEach((n, i) => (before[i] === undefined ? delete process.env[n] : (process.env[n] = before[i]))));

  it('refuses to start with a value it does not understand', () => {
    for (const [name, value] of [
      ['SESSION_COOKIE_SECURE', '1'],
      ['RATE_LIMIT_ENABLED', 'yes'],
      ['RESERVED_DISK_BYTES', '5GB'],
      ['TRUST_PROXY_HOPS', 'one'],
      ['API_PORT', '70000']
    ] as const) {
      process.env[name] = value;
      expect(() => loadConfig({ databaseUrl: 'postgresql://x', dataDir: '/x' }), name).toThrow(name);
      delete process.env[name];
    }
    expect(() => loadConfig({ dataDir: '/x', databaseUrl: '' })).toThrow('DATABASE_URL');
    process.env['PGHOST'] = 'postgres';
    expect(loadConfig({ dataDir: '/x' }).databaseUrl).toBe('');
  });
});
