import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverKeyId } from '../../apps/api/src/common/server-key';
import { codeAt, fromBase32, stepAt } from '../../apps/api/src/common/totp';
import { administrators, forgetServerKey, resetAccount } from '../../apps/api/src/maintenance/rescue';
import { MailService } from '../../apps/api/src/modules/mail/mail.service';
import { Authenticator } from '../helpers/authenticator';
import { type MailServer, startMailServer } from '../helpers/mail-server';
import { createStorage, PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';

const ORIGIN = 'https://cloud.example.com';
type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

const call = (p: Person, method: Method, url: string, body?: object) => {
  const r = p.agent[method](`/api/v1${url}`).set('X-CSRF-Token', p.csrf);
  return body === undefined ? r : r.send(body);
};
const start = (config = {}) =>
  startServer({ people: ['admin', 'tom', 'lena', 'eve'], config: { webOrigin: ORIGIN, sessionCookieSecure: false, ...config } });

/** Codes of the time steps that were not used yet. The server accepts one step ahead. */
const code = (secret: string, ahead = 0) => codeAt(fromBase32(secret), stepAt(Date.now()) + ahead);
/** Forgets the last accepted step, as if half a minute had passed. */
const nextStep = (server: TestServer) => server.storage.pool.query('UPDATE second_factors SET last_step = 0');
const age = (server: TestServer, p: Person, minutes: number) =>
  server.storage.pool.query(`UPDATE sessions SET confirmed_at = NOW() - make_interval(mins => $2) WHERE user_id = $1`, [p.id, minutes]);

async function turnOn(p: Person): Promise<{ secret: string; recoveryCodes: string[] }> {
  const setup = (await call(p, 'post', '/account/second-factor').expect(201)).body;
  await call(p, 'post', '/account/second-factor/finish', { ticket: setup.ticket, code: code(setup.secret) }).expect(204);
  return setup;
}
const password = (server: TestServer, username: string, pw = PASSWORD) =>
  server.http().post('/api/v1/auth/login').send({ username, password: pw });
const second = (server: TestServer, ticket: string, value: string) =>
  server.http().post('/api/v1/auth/second-factor').send({ ticket, code: value });
const ticketFor = async (server: TestServer, username: string): Promise<string> =>
  (await password(server, username).expect(200)).body.secondFactor.ticket;

describe('Second factor', () => {
  let server: TestServer;
  let tom: Person;
  let setup: { secret: string; recoveryCodes: string[] };
  beforeAll(async () => {
    server = await start();
    tom = await server.signIn('tom');
    setup = await turnOn(tom);
  });
  afterAll(() => server.close());

  it('opens no session with the password alone', async () => {
    const res = await password(server, 'tom').expect(200);
    expect(res.body).toEqual({ authenticated: false, secondFactor: { ticket: expect.any(String) } });
    expect(res.headers['set-cookie']).toBeUndefined();
    const wrong = await password(server, 'tom', 'not the password').expect(401);
    expect(wrong.body.code).toBe('WRONG_CREDENTIALS');
  });

  it('opens it with a code, and each code and ticket only once', async () => {
    await nextStep(server);
    const [a, b] = [await ticketFor(server, 'tom'), await ticketFor(server, 'tom')];
    const now = code(setup.secret);
    const both = await Promise.all([second(server, a, now), second(server, b, now)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 403]);
    const good = both.find((r) => r.status === 200)!;
    expect(good.body.user.username).toBe('tom');
    expect(good.headers['set-cookie']![0]).toContain('HttpOnly');
    const used = both[0]!.status === 200 ? a : b;
    await nextStep(server);
    expect((await second(server, used, code(setup.secret)).expect(401)).body.code).toBe('SIGN_IN_AGAIN');
  });

  it('accepts a recovery code once, however it is typed', async () => {
    const [first] = setup.recoveryCodes;
    await second(server, await ticketFor(server, 'tom'), ` ${first!.toLowerCase().replace('-', ' ')} `).expect(200);
    await second(server, await ticketFor(server, 'tom'), first!).expect(403);
    expect((await call(tom, 'get', '/account/security').expect(200)).body).toMatchObject({ secondFactor: true, recoveryCodesLeft: 9 });
    const next = (await call(tom, 'post', '/account/recovery-codes').expect(201)).body as { ticket: string; recoveryCodes: string[] };
    const fresh = next.recoveryCodes;
    expect(new Set(fresh).size).toBe(10);
    // Until they are saved, the old ones work and the new ones do not
    await second(server, await ticketFor(server, 'tom'), fresh[1]!).expect(403);
    await second(server, await ticketFor(server, 'tom'), setup.recoveryCodes[2]!).expect(200);
    const lena = await server.signIn('lena');
    await turnOn(lena);
    await call(lena, 'post', '/account/recovery-codes/finish', { ticket: next.ticket }).expect(409);
    await call(tom, 'post', '/account/recovery-codes/finish', { ticket: next.ticket }).expect(204);
    await call(tom, 'post', '/account/recovery-codes/finish', { ticket: next.ticket }).expect(409);
    await call(lena, 'delete', '/account/second-factor').expect(204);
    await second(server, await ticketFor(server, 'tom'), setup.recoveryCodes[1]!).expect(403);
    await second(server, await ticketFor(server, 'tom'), fresh[0]!).expect(200);
  });

  it('stops guessing after ten wrong codes, also with new tickets and right codes', async () => {
    await nextStep(server);
    await second(server, await ticketFor(server, 'tom'), code(setup.secret)).expect(200); // Counting starts at zero
    await nextStep(server);
    const right = code(setup.secret);
    const wrong = right === '000000' ? '000001' : '000000';
    for (let i = 0; i < 10; i += 1) await second(server, await ticketFor(server, 'tom'), wrong).expect(403);
    expect((await second(server, await ticketFor(server, 'tom'), code(setup.secret)).expect(429)).body.code).toBe('TOO_MANY_CODES');
    const lock = async () =>
      Number((await server.storage.pool.query('SELECT ROUND(EXTRACT(EPOCH FROM locked_until - NOW()) / 3600) AS hours FROM second_factors')).rows[0].hours);
    expect(await lock()).toBe(1);
    const pass = () => server.storage.pool.query('UPDATE second_factors SET locked_until = NOW()');
    // Every lock without a right code in between lasts longer
    await pass();
    for (let i = 0; i < 10; i += 1) await second(server, await ticketFor(server, 'tom'), wrong).expect(403);
    expect(await lock()).toBe(2);
    await pass();
    await second(server, await ticketFor(server, 'tom'), wrong).expect(403);
    await second(server, await ticketFor(server, 'tom'), code(setup.secret)).expect(200);
  });

  it('keeps the old app until the new one is proved, and checks who finishes', async () => {
    const lena = await server.signIn('lena');
    const next = (await call(tom, 'post', '/account/second-factor').expect(201)).body;
    await call(tom, 'post', '/account/second-factor/finish', { ticket: next.ticket, code: 'ääääää' }).expect(403);
    await call(tom, 'post', '/account/second-factor/finish', { ticket: next.ticket, code: `${code(next.secret)}7` }).expect(403);
    await call(lena, 'post', '/account/second-factor/finish', { ticket: next.ticket, code: code(next.secret) }).expect(409);
    await nextStep(server);
    await second(server, await ticketFor(server, 'tom'), code(setup.secret)).expect(200);
    await call(tom, 'post', '/account/second-factor/finish', { ticket: next.ticket, code: code(next.secret) }).expect(204);
    await nextStep(server);
    await second(server, await ticketFor(server, 'tom'), code(setup.secret)).expect(403);
    await second(server, await ticketFor(server, 'tom'), code(next.secret)).expect(200);
    setup = next;
  });

  it('forgets the first step when the password changes', async () => {
    const eve = await server.signIn('eve');
    const hers = await turnOn(eve);
    const ticket = await ticketFor(server, 'eve');
    await call(eve, 'post', '/account/password', { current: PASSWORD, next: 'a new long password' }).expect(204);
    await nextStep(server);
    await second(server, ticket, code(hers.secret)).expect(401);
  });

  it('asks for an own password after the code, when an administrator has set one', async () => {
    const [admin, lena] = [await server.signIn('admin'), await server.signIn('lena')];
    const hers = await turnOn(lena);
    await call(admin, 'post', `/admin/users/${lena.id}/recover`, { password: 'set by the admin' }).expect(204);
    await nextStep(server);
    const ticket = (await password(server, 'lena', 'set by the admin').expect(200)).body.secondFactor.ticket;
    const res = await second(server, ticket, code(hers.secret)).expect(200);
    expect(res.body).toEqual({ authenticated: false, firstPassword: { ticket: expect.any(String) } });
    await call(lena, 'get', '/account').expect(401);
    await server.http().post('/api/v1/auth/first-password').send({ token: res.body.firstPassword.ticket, password: PASSWORD }).expect(200);
    await server.storage.pool.query('DELETE FROM second_factors WHERE user_id = $1', [lena.id]);
  });

  it('asks again before risky actions, with both factors', async () => {
    await age(server, tom, 11);
    for (const [method, url] of [
      ['delete', '/account/second-factor'],
      ['post', '/account/second-factor'],
      ['post', '/account/second-factor/finish'],
      ['post', '/account/recovery-codes'],
      ['post', '/account/recovery-codes/finish'],
      ['post', '/account/password'],
      ['post', '/devices/login/AAAA-AAAA/approve'],
      ['post', `/workspaces/${crypto.randomUUID()}/members`],
      ['put', `/workspaces/${crypto.randomUUID()}/members/${crypto.randomUUID()}`],
      ['post', '/account/passkeys/start'],
      ['post', '/account/passkeys'],
      ['delete', `/account/passkeys/${crypto.randomUUID()}`],
      ['post', '/account/email'],
      ['post', '/account/email/confirm']
    ] as Array<[Method, string]>) {
      const res = await call(tom, method, url).expect(403);
      expect([url, res.body.code, res.body.details]).toEqual([url, 'CONFIRM_SIGN_IN', { secondFactor: true, passkey: false }]);
    }
    expect((await call(tom, 'post', '/auth/confirm', { password: PASSWORD }).expect(403)).body.code).toBe('CODE_NEEDED');
    await nextStep(server);
    await call(tom, 'post', '/auth/confirm', { password: 'wrong password', code: code(setup.secret) }).expect(403);
    await call(tom, 'post', '/auth/confirm', { password: PASSWORD, code: 'AAAA-AAAA' }).expect(403);
    await call(tom, 'delete', '/account/second-factor').expect(403);
    await call(tom, 'post', '/auth/confirm', { password: PASSWORD, code: code(setup.secret) }).expect(204);
    await call(tom, 'delete', '/account/second-factor').expect(204);
    expect((await password(server, 'tom').expect(200)).body.authenticated).toBe(true);

    const admin = await server.signIn('admin');
    await age(server, admin, 11);
    for (const [method, url] of [
      ['post', '/admin/users'],
      ['patch', `/admin/users/${tom.id}`],
      ['post', `/admin/users/${tom.id}/recover`],
      ['delete', `/admin/users/${tom.id}`],
      ['patch', `/admin/workspaces/${crypto.randomUUID()}`],
      ['get', '/admin/mail'],
      ['put', '/admin/mail'],
      ['post', '/admin/mail/test'],
      ['post', '/admin/mail/confirm']
    ] as Array<[Method, string]>) {
      expect((await call(admin, method, url, {}).expect(403)).body.code, url).toBe('CONFIRM_SIGN_IN');
      expect((await call(tom, method, url, {}).expect(403)).body.code, url).toBe('ADMIN_ONLY');
    }
  });

  it('keeps no readable secret in the database', async () => {
    const eve = await server.signIn('eve', 'a new long password').catch(() => null);
    expect(eve).toBeNull(); // Her second factor is still on
    const { rows } = await server.storage.pool.query('SELECT user_id, secret FROM second_factors');
    expect(rows).toHaveLength(1);
    expect(rows[0].secret).toMatch(/^v1\./);
    // Copied to another account, the secret of a stranger opens nothing
    await server.storage.pool.query('INSERT INTO second_factors (user_id, secret, last_step) VALUES ($1, $2, 0)', [tom.id, rows[0].secret]);
    await second(server, await ticketFor(server, 'tom'), '123456').expect(500);
    await server.storage.pool.query('DELETE FROM second_factors WHERE user_id = $1', [tom.id]);
  });
});

describe('Passkeys', () => {
  let server: TestServer;
  let tom: Person;
  const phone = new Authenticator(ORIGIN);
  const ask = async () => (await server.http().post('/api/v1/auth/passkey/start').expect(200)).body as { ticket: string; options: { challenge: string } };
  const finish = (ticket: string, answer: object) => server.http().post('/api/v1/auth/passkey/finish').send({ ticket, answer });
  const add = async (p: Person, device: Authenticator, name = 'Phone') => {
    const { ticket, options } = (await call(p, 'post', '/account/passkeys/start').expect(200)).body;
    return call(p, 'post', '/account/passkeys', { ticket, name, answer: device.register(options.challenge) });
  };
  beforeAll(async () => {
    server = await start();
    tom = await server.signIn('tom');
  });
  afterAll(() => server.close());

  it('add one, and sign in without a name or password, also with a second factor', async () => {
    expect((await add(tom, phone)).status).toBe(204);
    expect((await call(tom, 'get', '/account/passkeys').expect(200)).body.items).toEqual([expect.objectContaining({ name: 'Phone', lastUsedAt: null })]);
    await turnOn(tom);
    const { ticket, options } = await ask();
    phone.counter = 1;
    const res = await finish(ticket, phone.sign(options.challenge)).expect(200);
    expect(res.body.user.username).toBe('tom');
    // The same answer again
    await finish(ticket, phone.sign(options.challenge)).expect(403);
  });

  it('refuse everything that does not fit', async () => {
    phone.counter = 5;
    const cases: Array<[string, (challenge: string) => object]> = [
      ['another page', (c) => phone.sign(c, { origin: 'https://cloud.example.com.evil.example' })],
      ['no fingerprint and no PIN', (c) => phone.sign(c, { verified: false })],
      ['another challenge', () => phone.sign(crypto.randomBytes(32).toString('base64url'))],
      ['an unknown passkey', (c) => new Authenticator(ORIGIN).sign(c)],
      ['the key of somebody else', (c) => ({ ...new Authenticator(ORIGIN).sign(c), id: phone.id.toString('base64url'), rawId: phone.id.toString('base64url') })],
      ['nonsense', () => ({ id: phone.id.toString('base64url'), response: 7 })]
    ];
    for (const [what, answer] of cases) {
      const { ticket, options } = await ask();
      expect((await finish(ticket, answer(options.challenge))).status, what).toBe(403);
    }
    const good = await ask();
    await finish(good.ticket, phone.sign(good.options.challenge)).expect(200);
    phone.counter = 3; // A copy of the passkey, which fell behind
    const copy = await ask();
    await finish(copy.ticket, phone.sign(copy.options.challenge)).expect(403);
    phone.counter = 6;
  });

  it('register only what was asked for, by the person who asked', async () => {
    const eve = await server.signIn('eve');
    const { ticket, options } = (await call(tom, 'post', '/account/passkeys/start').expect(200)).body;
    await call(eve, 'post', '/account/passkeys', { ticket, name: 'Mine', answer: new Authenticator(ORIGIN).register(options.challenge) }).expect(400);
    expect((await add(eve, phone)).body.code).toBe('PASSKEY_KNOWN');
    const again = (await call(eve, 'post', '/account/passkeys/start').expect(200)).body;
    await call(eve, 'post', '/account/passkeys', {
      ticket: again.ticket,
      name: 'Fake page',
      answer: new Authenticator(ORIGIN).register(again.options.challenge, { origin: 'https://evil.example' })
    }).expect(400);
    const [{ id }] = (await call(tom, 'get', '/account/passkeys')).body.items;
    await call(eve, 'delete', `/account/passkeys/${id}`).expect(404);
  });

  it('confirm a risky action, but only for the own account', async () => {
    const lena = await server.signIn('lena');
    await age(server, lena, 11);
    await age(server, tom, 11);
    const forLena = await ask();
    phone.counter += 1;
    await call(lena, 'post', '/auth/confirm', { ticket: forLena.ticket, answer: phone.sign(forLena.options.challenge) }).expect(403);
    await call(lena, 'post', '/account/passkeys/start').expect(403);
    const forTom = await ask();
    phone.counter += 1;
    await call(tom, 'post', '/auth/confirm', { ticket: forTom.ticket, answer: phone.sign(forTom.options.challenge) }).expect(204);
    await call(tom, 'post', '/account/passkeys/start').expect(200);
  });

  it('cannot be added by a stranger whose session just ended', async () => {
    const lena = await server.signIn('lena');
    const { ticket, options } = (await call(lena, 'post', '/account/passkeys/start').expect(200)).body;
    const reset = await server.storage.pool.connect();
    try {
      // The owner's reset holds the account while the request of the stranger is already running.
      await reset.query('BEGIN');
      await reset.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [lena.id]);
      const late = call(lena, 'post', '/account/passkeys', { ticket, name: 'Stranger', answer: new Authenticator(ORIGIN).register(options.challenge) }).then((r) => r.status);
      await expect
        .poll(async () => Number((await server.storage.pool.query(`SELECT COUNT(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0].n))
        .toBe(1);
      await reset.query('DELETE FROM sessions WHERE user_id = $1', [lena.id]);
      await reset.query('COMMIT');
      expect(await late).toBe(401);
    } finally {
      reset.release();
    }
    expect((await server.storage.pool.query('SELECT 1 FROM passkeys WHERE user_id = $1', [lena.id])).rows).toEqual([]);
  });

  it('go with a new password of the administrator, and on wish with an own one', async () => {
    await call(tom, 'post', '/account/password', { current: PASSWORD, next: 'another long password' }).expect(204);
    expect((await call(tom, 'get', '/account/passkeys')).body.items).toHaveLength(1);
    await call(tom, 'post', '/account/password', { current: 'another long password', next: PASSWORD, removePasskeys: true }).expect(204);
    expect((await call(tom, 'get', '/account/passkeys')).body.items).toHaveLength(0);
    expect((await add(tom, new Authenticator(ORIGIN))).status).toBe(204);
    const admin = await server.signIn('admin');
    await call(admin, 'post', `/admin/users/${tom.id}/recover`, { password: 'set by the admin' }).expect(204);
    expect((await server.storage.pool.query('SELECT 1 FROM passkeys')).rows).toEqual([]);
  });

  it('are not offered where browsers refuse them', async () => {
    const plain = await start({ webOrigin: 'http://192.168.1.10:8080' });
    try {
      expect((await plain.http().get('/api/v1/auth/options').expect(200)).body).toEqual({ passkeys: false, passwordMail: false });
      await plain.http().post('/api/v1/auth/passkey/start').expect(409);
    } finally {
      await plain.close();
    }
  });
});

describe('Mail and forgotten passwords', () => {
  let server: TestServer;
  let mail: MailServer;
  let admin: Person;
  let tom: Person;
  const settled = () => server.app.get(MailService).settled();
  const settings = (more = {}) => ({ host: 'localhost', port: mail.port, encryption: 'tls', username: 'cloud', password: 'mail secret', sender: 'cloud@example.com', ...more });
  const lastTo = (to: string) => mail.mails.filter((m) => m.to === to).at(-1)!.text;
  const codeIn = (text: string) => /^([A-Z0-9]{4}-[A-Z0-9]{4})\s*$/m.exec(text)![1]!;
  const linkIn = (text: string) => /https:\/\/cloud\.example\.com\/sign-in\/new-password#(\S+)/.exec(text)![1]!;
  const forgot = (account: string) => server.http().post('/api/v1/auth/password-reset').send({ account });
  const complete = (token: string, pw: string) => server.http().post('/api/v1/auth/password-reset/complete').send({ token, password: pw });
  const minutesLater = (m: number) => server.storage.pool.query(`UPDATE tickets SET expires_at = expires_at - make_interval(mins => $1)`, [m]);
  const setEmail = async (p: Person, email: string) => {
    await call(p, 'post', '/account/email', { email }).expect(202);
    await call(p, 'post', '/account/email/confirm', { code: codeIn(lastTo(email)) }).expect(204);
  };

  beforeAll(async () => {
    mail = await startMailServer({ password: 'mail secret' });
    server = await start({ allowedPrivateHosts: ['localhost'] });
    [admin, tom] = [await server.signIn('admin'), await server.signIn('tom')];
  });
  afterAll(async () => {
    await server.close();
    await mail.close();
  });

  it('is offered only after a test message really arrived', async () => {
    await call(tom, 'get', '/admin/mail').expect(403);
    expect((await call(admin, 'get', '/admin/mail').expect(200)).body.settings).toBeNull();
    expect((await forgot('tom').expect(409)).body.code).toBe('NO_MAIL');
    const saved = (await call(admin, 'put', '/admin/mail', settings()).expect(200)).body.settings;
    expect(saved).toEqual({ host: 'localhost', port: mail.port, encryption: 'tls', username: 'cloud', sender: 'cloud@example.com', hasPassword: true, verified: false });
    await forgot('tom').expect(409);
    await call(admin, 'post', '/admin/mail/test', { to: 'admin@example.com' }).expect(204);
    await call(admin, 'post', '/admin/mail/confirm', { code: 'AAAA-AAAA' }).expect(403);
    expect((await call(admin, 'post', '/admin/mail/confirm', { code: codeIn(lastTo('admin@example.com')) }).expect(200)).body.settings.verified).toBe(true);
    expect((await server.http().get('/api/v1/auth/options')).body.passwordMail).toBe(true);
    const { rows } = await server.storage.pool.query(`SELECT value FROM settings WHERE key = 'mail'`);
    expect(rows[0].value).not.toContain('mail secret');
  });

  it('sends the stored password to no other server, and needs a new test after a change', async () => {
    for (const change of [{ port: mail.port + 1 }, { host: 'example.com' }, { username: 'other' }, { encryption: 'starttls' }]) {
      const res = await call(admin, 'put', '/admin/mail', settings({ password: undefined, ...change })).expect(400);
      expect(res.body.code).toBe('PASSWORD_NEEDED');
    }
    expect((await call(admin, 'put', '/admin/mail', settings({ password: undefined })).expect(200)).body.settings.verified).toBe(true);
    expect((await call(admin, 'put', '/admin/mail', settings({ password: undefined, sender: 'new@example.com' })).expect(200)).body.settings.verified).toBe(false);
    // A code for the old settings does not count for the new ones
    await call(admin, 'post', '/admin/mail/test', { to: 'admin@example.com' }).expect(204);
    await call(admin, 'put', '/admin/mail', settings()).expect(200);
    await call(admin, 'post', '/admin/mail/confirm', { code: codeIn(lastTo('admin@example.com')) }).expect(403);
    await call(admin, 'post', '/admin/mail/test', { to: 'admin@example.com' }).expect(204);
    await call(admin, 'post', '/admin/mail/confirm', { code: codeIn(lastTo('admin@example.com')) }).expect(200);
  });

  it('calls no address in the own network that was not allowed', async () => {
    for (const host of ['127.0.0.1', '192.168.1.1', '169.254.169.254', 'metadata.google.internal', '[::1]', '::1']) {
      expect((await call(admin, 'put', '/admin/mail', settings({ host }))).status, host).toBe(400);
    }
  });

  it('never talks without encryption or to a wrong certificate', async () => {
    const other = await start({ allowedPrivateHosts: ['localhost'] });
    const servers = [
      await startMailServer({ startTls: true, offerStartTls: false }),
      await startMailServer({ trusted: false }),
      await startMailServer({ password: 'something else' }),
      await startMailServer({ startTls: true })
    ];
    try {
      const boss = await other.signIn('admin');
      const attempt = async (s: MailServer, encryption: string) => {
        await call(boss, 'put', '/admin/mail', settings({ port: s.port, encryption })).expect(200);
        return call(boss, 'post', '/admin/mail/test', { to: 'admin@example.com' });
      };
      const stripped = await attempt(servers[0]!, 'starttls');
      expect([stripped.status, stripped.body.message]).toEqual([502, expect.stringContaining('safe connection')]);
      expect(servers[0]!.plain.join('')).not.toMatch(/AUTH|MAIL FROM/);
      const unknown = await attempt(servers[1]!, 'tls');
      expect([unknown.status, unknown.body.message]).toEqual([502, expect.stringContaining('certificate')]);
      const refused = await attempt(servers[2]!, 'tls');
      expect([refused.status, refused.body.message]).toEqual([502, expect.stringContaining('username or password')]);
      expect((await attempt(servers[3]!, 'starttls')).status).toBe(204);
      expect(servers[3]!.plain.join('')).not.toMatch(/AUTH|MAIL FROM/);
      expect(servers.slice(0, 3).flatMap((s) => s.mails)).toEqual([]);
      expect(servers[3]!.mails).toHaveLength(1);
    } finally {
      await Promise.all(servers.map((s) => s.close()));
      await other.close();
    }
  });

  it('takes a mail address only from the person who can read it, and tells the old one', async () => {
    await call(tom, 'post', '/account/email', { email: 'tom@example.com\r\nBcc: x@example.com' }).expect(400);
    await call(tom, 'post', '/account/email', { email: 'tom@example.com' }).expect(202);
    expect((await call(tom, 'get', '/account/security')).body.email).toBeNull();
    const lena = await server.signIn('lena');
    const sent = codeIn(lastTo('tom@example.com'));
    await call(lena, 'post', '/account/email/confirm', { code: sent }).expect(403);
    await call(tom, 'post', '/account/email/confirm', { code: sent }).expect(204);
    await call(tom, 'post', '/account/email/confirm', { code: sent }).expect(403);
    await setEmail(tom, 'tom.new@example.com');
    await settled();
    expect(lastTo('tom@example.com')).toContain('no longer belongs');
    await call(lena, 'post', '/account/email', { email: 'TOM.new@example.com' }).expect(202);
    expect((await call(lena, 'post', '/account/email/confirm', { code: codeIn(lastTo('TOM.new@example.com')) }).expect(409)).body.code).toBe('EMAIL_TAKEN');
  });

  it('answers the same for every name', async () => {
    const before = mail.mails.length;
    const answers = [await forgot('tom'), await forgot('nobody'), await forgot('nobody@example.com'), await forgot('lena')];
    expect(answers.map((r) => [r.status, r.text])).toEqual(Array(4).fill([202, '']));
    await settled();
    expect(mail.mails.slice(before).map((m) => m.to)).toEqual(['tom.new@example.com']);
  });

  it('replaces a forgotten password once, ends everything, and keeps the second factor', async () => {
    const hers = await turnOn(tom);
    const { ticket, options } = (await call(tom, 'post', '/account/passkeys/start').expect(200)).body;
    await call(tom, 'post', '/account/passkeys', { ticket, name: 'Phone', answer: new Authenticator(ORIGIN).register(options.challenge) }).expect(204);
    await minutesLater(6); // The test before asked for a link too
    await forgot('tom.NEW@example.com').expect(202);
    await settled();
    const old = linkIn(lastTo('tom.new@example.com'));
    // A stranger who asks at once gets no second message, and the first link stays valid
    const count = mail.mails.length;
    await forgot('tom').expect(202);
    await settled();
    expect(mail.mails).toHaveLength(count);
    await minutesLater(6);
    await forgot('tom').expect(202);
    await settled();
    const token = linkIn(lastTo('tom.new@example.com'));
    expect(token).not.toBe(old);
    await complete(token, 'short').expect(400);
    const tries = await Promise.all([complete(token, 'a password by mail'), complete(token, 'a password by mail')]);
    expect(tries.map((r) => r.status).sort()).toEqual([204, 403]);
    await complete(old, 'yet another password').expect(403); // Used one, ended all
    await call(tom, 'get', '/account').expect(401);
    expect((await server.storage.pool.query('SELECT 1 FROM passkeys')).rows).toEqual([]);
    await password(server, 'tom').expect(401);
    const first = (await password(server, 'tom', 'a password by mail').expect(200)).body;
    expect(first.authenticated).toBe(false);
    await nextStep(server);
    await second(server, first.secondFactor.ticket, code(hers.secret)).expect(200);
    await settled();
    expect(lastTo('tom.new@example.com')).toContain('Password changed');
  });

  it('sends few links, and answers before it looks at the account', async () => {
    const count = mail.mails.length;
    for (let i = 0; i < 5; i += 1) {
      await forgot('tom').expect(202);
      await settled();
      await minutesLater(6);
    }
    expect(mail.mails.length - count).toBe(3);
    await server.storage.pool.query(`DELETE FROM tickets`);
    const busy = await server.storage.pool.connect();
    try {
      await busy.query('BEGIN');
      await busy.query(`SELECT 1 FROM users WHERE username = 'tom' FOR UPDATE`);
      await forgot('tom').timeout(3000).expect(202); // The account is held, the answer comes anyway
      await busy.query(`UPDATE users SET email = 'tom.latest@example.com' WHERE username = 'tom'`);
      await busy.query('COMMIT');
    } finally {
      busy.release();
    }
    await settled();
    expect(mail.mails.at(-1)!.to).toBe('tom.latest@example.com'); // Not to the address from before
    await server.storage.pool.query(`UPDATE users SET email = 'tom.new@example.com' WHERE username = 'tom'`);
    await server.storage.pool.query(`DELETE FROM tickets`);
  });

  it('leaves an intruder no mail address to come back with', async () => {
    const eve = await server.signIn('eve');
    const backAgain = async () => {
      const count = mail.mails.filter((m) => m.to === 'intruder@example.com' && m.text.includes('new-password#')).length;
      await forgot('eve').expect(202);
      await forgot('intruder@example.com').expect(202);
      await settled();
      return mail.mails.filter((m) => m.to === 'intruder@example.com' && m.text.includes('new-password#')).length - count;
    };
    await setEmail(eve, 'intruder@example.com');
    expect(await backAgain()).toBe(1); // The danger is real

    await call(eve, 'post', '/account/password', { current: PASSWORD, next: 'eve has a new one', removeEmail: true }).expect(204);
    expect(await backAgain()).toBe(0);

    await setEmail(eve, 'intruder@example.com');
    await call(admin, 'post', `/admin/users/${eve.id}/recover`, { password: 'set by the admin' }).expect(204);
    await settled();
    expect(lastTo('intruder@example.com')).toContain('An administrator set a new password');
    expect(await backAgain()).toBe(0);

    await setEmail(await server.signIn('eve', 'set by the admin', 'her own once more'), 'intruder@example.com');
    expect(await resetAccount(server.storage.pool, 'eve')).toMatchObject({ removedEmail: 'intruder@example.com' });
    expect(await backAgain()).toBe(0);
  });

  it('tells the owners when an administrator names another one', async () => {
    const lena = await server.signIn('lena');
    await setEmail(lena, 'lena@example.com');
    const space = (await call(lena, 'post', '/workspaces', { name: 'Family', kind: 'family' }).expect(201)).body;
    await call(admin, 'patch', `/admin/workspaces/${space.id}`, { owner: 'admin' }).expect(204);
    await settled();
    expect(lastTo('lena@example.com')).toContain('made "admin" an owner of "Family"');
  });

  it('gives up on a mail server that answers a byte now and then', async () => {
    const drip = net.createServer((socket) => {
      const timer = setInterval(() => socket.write('2'), 50);
      socket.on('error', () => undefined).on('close', () => clearInterval(timer));
    });
    await new Promise<void>((resolve) => drip.listen(0, '127.0.0.1', resolve));
    const other = await start({ allowedPrivateHosts: ['localhost'] });
    try {
      other.app.get(MailService).longestDelivery = 400;
      const boss = await other.signIn('admin');
      await call(boss, 'put', '/admin/mail', settings({ port: (drip.address() as net.AddressInfo).port, encryption: 'starttls' })).expect(200);
      await call(boss, 'post', '/admin/mail/test', { to: 'admin@example.com' }).timeout(4000).expect(502);
    } finally {
      await other.close();
      drip.close();
    }
  });

  it('gives a disabled person no way back, and links end after 30 minutes', async () => {
    await forgot('tom').expect(202);
    await settled();
    const token = linkIn(lastTo('tom.new@example.com'));
    await server.storage.pool.query(`UPDATE tickets SET expires_at = expires_at - INTERVAL '30 minutes'`);
    await complete(token, 'a password too late').expect(403);
    await forgot('tom').expect(202);
    await settled();
    const fresh = linkIn(lastTo('tom.new@example.com'));
    await server.storage.pool.query(`UPDATE users SET disabled_at = NOW() WHERE username = 'tom'`);
    await complete(fresh, 'a password too late').expect(403);
    const count = mail.mails.length;
    await forgot('tom').expect(202);
    await settled();
    expect(mail.mails).toHaveLength(count);
  });
});

describe('Sessions that should not be enough', () => {
  let server: TestServer;
  let admin: Person;
  beforeAll(async () => {
    server = await start({ rateLimitEnabled: false });
    admin = await server.signIn('admin');
  });
  afterAll(() => server.close());

  it('refuses risky actions from an app, even right after it was connected', async () => {
    const login = (await server.http().post('/api/v1/devices/login').send({ kind: 'linux', name: 'laptop' }).expect(201)).body;
    await call(admin, 'post', `/devices/login/${login.userCode}/approve`).expect(204);
    const { deviceToken } = (await server.http().post('/api/v1/devices/login/poll').send({ pollToken: login.pollToken }).expect(200)).body;
    const app = (method: Method, url: string) => server.http()[method](`/api/v1${url}`).set('Authorization', `Bearer ${deviceToken}`);
    await app('get', '/account').expect(200);
    for (const [method, url] of [
      ['post', '/auth/confirm'], ['post', '/account/password'], ['post', '/account/second-factor'], ['delete', '/account/second-factor'],
      ['post', '/account/recovery-codes'], ['post', '/account/passkeys/start'], ['post', '/account/email'], ['post', '/admin/users'],
      ['patch', `/admin/users/${admin.id}`], ['put', '/admin/mail'], ['post', '/devices/login/AAAA-AAAA/approve']
    ] as Array<[Method, string]>) {
      const res = await app(method, url).send({}).expect(403);
      expect(res.body.code, url).toBe('BROWSER_ONLY');
    }
  });

  /** The session ends while the requests are already running. */
  const endDuring = async (p: Person, requests: () => Array<PromiseLike<{ status: number }>>, change: string) => {
    const other = await server.storage.pool.connect();
    try {
      await other.query('BEGIN');
      await other.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [p.id]);
      const late = requests().map((r) => r.then((res) => res.status));
      await expect
        .poll(async () => Number((await server.storage.pool.query(`SELECT COUNT(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rows[0].n), { timeout: 5000 })
        .toBe(late.length);
      await other.query(change, [p.id]);
      await other.query('COMMIT');
      return await Promise.all(late);
    } finally {
      other.release();
    }
  };

  it('finishes no change to an account after its session ended', async () => {
    const tom = await server.signIn('tom');
    const first = await turnOn(tom);
    const codes = (await call(tom, 'post', '/account/recovery-codes').expect(201)).body;
    const next = (await call(tom, 'post', '/account/second-factor').expect(201)).body;
    const statuses = await endDuring(
      tom,
      () => [
        call(tom, 'post', '/account/second-factor/finish', { ticket: next.ticket, code: code(next.secret) }),
        call(tom, 'delete', '/account/second-factor'),
        call(tom, 'post', '/account/recovery-codes/finish', { ticket: codes.ticket }),
        call(tom, 'delete', `/account/passkeys/${crypto.randomUUID()}`),
        call(tom, 'post', '/account/email', { email: null }),
        call(tom, 'post', '/account/password', { current: PASSWORD, next: 'too late to change' })
      ],
      'DELETE FROM sessions WHERE user_id = $1'
    );
    expect(statuses).toEqual([401, 401, 401, 401, 401, 401]);
    await second(server, await ticketFor(server, 'tom'), first.recoveryCodes[0]!).expect(200);
  });

  it('finishes no administrator action after the role was taken away', async () => {
    const tom = await server.storage.pool.query(`SELECT id FROM users WHERE username = 'tom'`);
    const space = (await call(admin, 'post', '/workspaces', { name: 'Studio', kind: 'business' }).expect(201)).body;
    await call(admin, 'patch', `/admin/users/${tom.rows[0].id}`, { role: 'admin' }).expect(200);
    const statuses = await endDuring(
      admin,
      () => [
        call(admin, 'post', '/admin/users', { username: 'mole', displayName: 'Mole', password: PASSWORD, role: 'admin' }),
        call(admin, 'patch', `/admin/users/${tom.rows[0].id}`, { disabled: true }),
        call(admin, 'post', `/admin/users/${tom.rows[0].id}/recover`, { password: 'taken over by me' }),
        call(admin, 'delete', `/admin/users/${tom.rows[0].id}`, { files: 'delete', confirm: 'tom' }),
        call(admin, 'patch', `/admin/workspaces/${space.id}`, { owner: 'eve' }),
        call(admin, 'put', '/admin/mail', { host: '8.8.8.8', port: 465, encryption: 'tls', username: null, sender: 'a@example.com' })
      ],
      `UPDATE users SET role = 'member' WHERE id = $1`
    );
    expect(statuses).toEqual([403, 403, 403, 403, 403, 403]);
    expect((await server.storage.pool.query(`SELECT 1 FROM users WHERE username = 'mole'`)).rows).toEqual([]);
  });

  it('limits guessing, for a session from any address too', async () => {
    const strict = await start({ rateLimitEnabled: true, trustProxyHops: 1 });
    try {
      const p = await strict.signIn('eve');
      const statuses: number[] = [];
      for (let i = 0; i < 11; i += 1) {
        statuses.push((await call(p, 'post', '/auth/confirm', { password: 'a guess' }).set('X-Forwarded-For', `203.0.113.${i}`)).status);
      }
      expect(statuses).toEqual([...Array(10).fill(403), 429]);
      // Switching to another account and back gives a new token, but no new tries
      const added = (await p.agent.post('/api/v1/auth/login').set('X-Add-Account', '1').send({ username: 'lena', password: PASSWORD }).expect(200)).body;
      const back = (await p.agent.post(`/api/v1/accounts/${p.id}/activate`).set('X-CSRF-Token', added.csrfToken).expect(200)).body;
      await call({ ...p, csrf: back.csrfToken }, 'post', '/auth/confirm', { password: 'a guess' }).set('X-Forwarded-For', '203.0.113.99').expect(429);
      const many = async (url: string, n: number) => {
        const answers: number[] = [];
        for (let i = 0; i <= n; i += 1) answers.push((await strict.http().post(`/api/v1${url}`).send({ account: 'tom', ticket: 'x', code: '1' })).status);
        return answers.indexOf(429);
      };
      expect(await many('/auth/second-factor', 20)).toBe(20);
      expect(await many('/auth/password-reset', 10)).toBe(10);
    } finally {
      await strict.close();
    }
  });
});

describe('Rescue on the server machine', () => {
  it('lets the only administrator back in, and says so in the log', async () => {
    const server = await start();
    try {
      const admin = await server.signIn('admin');
      await turnOn(admin);
      expect(await administrators(server.storage.pool)).toEqual(['admin']);
      await expect(resetAccount(server.storage.pool, 'nobody')).rejects.toThrow('no account');
      const { password: fresh } = await resetAccount(server.storage.pool, 'ADMIN');
      await call(admin, 'get', '/account').expect(401);
      await password(server, 'admin').expect(401);
      const again = await server.signIn('admin', fresh, 'chosen by myself');
      const [entry] = (await call(again, 'get', '/admin/audit').expect(200)).body.items.filter((e: { action: string }) => e.action === 'account.reset_on_server');
      expect(entry).toMatchObject({ target: 'admin', user: null });
    } finally {
      await server.close();
    }
  });

  it('refuses to start without the right server key, and can give up a lost one', async () => {
    const storage = await createStorage();
    const file = path.join(storage.dataDir, 'server-key');
    try {
      const first = await start({}).then(async (s) => s.close().then(() => null)); // An unrelated server has its own key
      expect(first).toBeNull();
      const server = await startServer({ storage, people: ['admin'], config: { webOrigin: ORIGIN } });
      await turnOn(await server.signIn('admin'));
      await server.close();
      expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
      const key = await fs.readFile(file, 'utf8');
      const everything = JSON.stringify((await storage.pool.query('SELECT * FROM settings')).rows);
      expect(everything).not.toContain(key.trim());

      await expect(forgetServerKey(storage.pool, storage.dataDir)).rejects.toThrow('fits');
      await fs.writeFile(file, `${crypto.randomBytes(32).toString('hex')}\n`);
      await expect(startServer({ storage })).rejects.toThrow('not the key of this database');
      await fs.writeFile(file, 'damaged');
      await expect(startServer({ storage })).rejects.toThrow('damaged');
      await fs.rm(file);
      await expect(startServer({ storage })).rejects.toThrow('missing');
      await expect(fs.stat(file)).rejects.toThrow(); // No new key was made silently
      await fs.writeFile(file, key);
      await (await startServer({ storage })).close();

      // Another problem than a lost key must not remove anything
      await expect(forgetServerKey(storage.pool, path.dirname(storage.dataDir))).rejects.toThrow('does not belong');
      await fs.rm(file);
      await fs.mkdir(file);
      await expect(forgetServerKey(storage.pool, storage.dataDir)).rejects.toThrow('EISDIR');
      await fs.rmdir(file);
      expect((await storage.pool.query('SELECT 1 FROM second_factors')).rows).toHaveLength(1);
      await fs.writeFile(file, key);

      // Given up while the server still runs with the old key in memory
      const running = await startServer({ storage, config: { webOrigin: ORIGIN } });
      const [reset] = [await resetAccount(storage.pool, 'admin')];
      const boss = await running.signIn('admin', reset.password, 'chosen by myself');
      await turnOn(boss);
      await fs.rm(file);
      expect(await forgetServerKey(storage.pool, storage.dataDir)).toEqual({ secondFactors: 1 });
      const setup = (await call(boss, 'post', '/account/second-factor').expect(201)).body;
      await call(boss, 'post', '/account/second-factor/finish', { ticket: setup.ticket, code: code(setup.secret) }).expect(503);
      await running.close();
      const after = await startServer({ storage });
      await after.signIn('admin', 'chosen by myself');
      await after.close();
      const { rows } = await storage.pool.query(`SELECT value FROM settings WHERE key = 'server_key_id'`);
      expect(rows[0].value).toBe(serverKeyId(Buffer.from((await fs.readFile(file, 'utf8')).trim(), 'hex')));
    } finally {
      await storage.remove();
    }
  });
});
