import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { codeAt, fromBase32, stepAt } from '../../apps/api/src/common/totp';
import { hashPassword } from '../../apps/api/src/common/crypto.util';
import { openRestored } from '../../apps/api/src/maintenance/rescue';
import { MailService } from '../../apps/api/src/modules/mail/mail.service';
import { Authenticator } from '../helpers/authenticator';
import { type MailServer, startMailServer } from '../helpers/mail-server';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';

const ORIGIN = 'https://cloud.example.com';
const call = (p: Person, method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
  const r = p.agent[method](`/api/v1${url}`).set('X-CSRF-Token', p.csrf);
  return body === undefined ? r : r.send(body);
};
const code = (secret: string) => codeAt(fromBase32(secret), stepAt(Date.now()));
let server: TestServer;
let mail: MailServer;
const start = (config = {}) => startServer({ people: ['admin', 'tom', 'lena', 'eve'], config: { webOrigin: ORIGIN, sessionCookieSecure: false, ...config } });

describe('After a restore, everybody is asked for a new password, which', () => {
  beforeAll(async () => { server = await start(); });
  afterAll(() => server.close());
  const phone = new Authenticator(ORIGIN);
  const viaPasskey = async () => {
    const { ticket, options } = (await server.http().post('/api/v1/auth/passkey/start').expect(200)).body;
    return server.http().post('/api/v1/auth/passkey/finish').send({ ticket, answer: phone.sign(options.challenge) });
  };
  it('also stops old passkeys and mail addresses', async () => {
    const tom = await server.signIn('tom');
    const { ticket, options } = (await call(tom, 'post', '/account/passkeys/start').expect(200)).body;
    await call(tom, 'post', '/account/passkeys', { ticket, name: 'Lost phone', answer: phone.register(options.challenge) }).expect(204);
    expect((await viaPasskey()).body.authenticated).toBe(true);
    await server.storage.pool.query(`UPDATE users SET email = 'given.up@example.com' WHERE username = 'tom'`);
    await server.storage.pool.query('DELETE FROM sessions'); // not part of a backup
    await server.storage.pool.query(`INSERT INTO settings (key, value) VALUES ('closed_after_restore', 'yesterday')`);
    const hash = await hashPassword('a brand new password');
    const c = await server.storage.pool.connect();
    await c.query('BEGIN');
    await openRestored(c, { administrator: 'admin', hash, given: false, disable: [], askEverybody: true });
    await c.query('COMMIT');
    c.release();
    const pw = await server.http().post('/api/v1/auth/login').send({ username: 'tom', password: PASSWORD }).expect(200);
    expect(pw.body).toMatchObject({ authenticated: false, firstPassword: expect.anything() });
    expect((await viaPasskey()).body.authenticated).not.toBe(true);
    expect((await server.storage.pool.query('SELECT 1 FROM users WHERE email IS NOT NULL')).rowCount).toBe(0);
  });
  it('is not asked for once more after an own one was set in Settings', async () => {
    const tom = await server.signIn('tom', PASSWORD, 'the first own password');
    await server.storage.pool.query(`UPDATE users SET password_given = TRUE WHERE username = 'tom'`);
    await call(tom, 'post', '/account/password', { current: 'the first own password', next: 'chosen in the settings' }).expect(204);
    const again = await server.http().post('/api/v1/auth/login').send({ username: 'tom', password: 'chosen in the settings' }).expect(200);
    expect(again.body.authenticated).toBe(true);
  });
});

describe('Lock of the second factor', () => {
  beforeAll(async () => {
    mail = await startMailServer({ password: 'mail secret' });
    server = await start({ allowedPrivateHosts: ['localhost'], rateLimitEnabled: true, trustProxyHops: 1 });
  });
  afterAll(async () => { await server.close(); await mail.close(); });
  it('is not lifted again and again by whoever reads the mailbox', async () => {
    const [admin, tom] = [await server.signIn('admin'), await server.signIn('tom')];
    const settled = () => server.app.get(MailService).settled();
    const last = () => mail.mails.at(-1)!.text;
    const codeIn = (t: string) => /^([A-Z0-9]{4}-[A-Z0-9]{4})\s*$/m.exec(t)![1]!;
    await call(admin, 'put', '/admin/mail', { host: 'localhost', port: mail.port, encryption: 'tls', username: 'cloud', password: 'mail secret', sender: 'cloud@example.com' }).expect(200);
    await call(admin, 'post', '/admin/mail/test', { to: 'a@example.com' }).expect(204);
    await call(admin, 'post', '/admin/mail/confirm', { code: codeIn(last()) }).expect(200);
    await call(tom, 'post', '/account/email', { email: 'tom@example.com' }).expect(202);
    await call(tom, 'post', '/account/email/confirm', { code: codeIn(last()) }).expect(204);
    const setup = (await call(tom, 'post', '/account/second-factor').expect(201)).body;
    await call(tom, 'post', '/account/second-factor/finish', { ticket: setup.ticket, code: code(setup.secret) }).expect(204);
    await settled();
    // The attacker: reads the mailbox, knows nothing else
    let checked = 0;
    for (let round = 0; round < 4; round += 1) {
      const from = `198.51.${round}.7`;
      const post = (url: string, body: object) => server.http().post(`/api/v1${url}`).set('X-Forwarded-For', from).send(body);
      await post('/auth/password-reset', { account: 'tom' }).expect(202);
      await settled();
      const token = /new-password#(\S+)/.exec(mail.mails.filter((m) => m.text.includes('new-password#')).at(-1)!.text)![1]!;
      await post('/auth/password-reset/complete', { token, password: `attacker password ${round}` }).expect(204);
      const { ticket } = (await post('/auth/login', { username: 'tom', password: `attacker password ${round}` }).expect(200)).body.secondFactor;
      for (let i = 0; i < 10; i += 1) {
        const r = await post('/auth/second-factor', { ticket, code: '000000' });
        if (r.body.code === 'WRONG_CODE') checked += 1;
      }
    }
    expect(checked).toBeLessThanOrEqual(10);
  });
});

describe('Small things around access', () => {
  beforeAll(async () => { server = await start(); });
  afterAll(() => server.close());
  it('are readable in the log, and a strange cookie is no error of the server', async () => {
    const [admin, lena] = [await server.signIn('admin'), await server.signIn('lena')];
    await call(admin, 'patch', `/admin/users/${lena.id}`, { role: 'admin' }).expect(200);
    await call(admin, 'patch', `/admin/users/${lena.id}`, { role: 'member', disabled: true }).expect(200);
    const { items } = (await call(admin, 'get', '/admin/audit?action=user.changed').expect(200)).body as { items: Array<{ target: string }> };
    expect(items.map((x) => x.target)).toEqual(['lena: role member, disabled', 'lena: role admin']);
    const strange = `dainas_sid=j%3A%7B%22a%22%3A1%7D`;
    await server.http().get('/api/v1/auth/session').set('Cookie', strange).expect(200);
    await server.http().post('/api/v1/files/folders').set('Cookie', strange).send({ parentId: null, name: 'x' }).expect(401);
  });

  it('somebody who was disabled finishes nothing that still waited', async () => {
    const [admin, tom] = [await server.signIn('admin'), await server.signIn('tom')];
    const eve = await server.signIn('eve');
    const folder = (await call(tom, 'post', '/files/folders', { parentId: null, name: 'Secret' }).expect(201)).body;
    const c = await server.storage.pool.connect();
    await c.query('BEGIN');
    await c.query('SELECT 1 FROM spaces WHERE person_id = $1 FOR UPDATE', [tom.id]); // For example a large copy
    const share = call(tom, 'post', '/shares', { kind: 'person', itemId: folder.id, userId: eve.id, rights: 'edit' }).then((r) => r.status);
    const more = call(tom, 'post', '/files/folders', { parentId: folder.id, name: 'More' }).then((r) => r.status);
    await expect.poll(async () => (await server.storage.pool.query(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).rowCount).toBe(2);
    await call(admin, 'patch', `/admin/users/${tom.id}`, { disabled: true }).expect(200);
    await c.query('COMMIT');
    c.release();
    expect([await share, await more]).toEqual([404, 404]);
    await call(eve, 'get', `/files?folder=${folder.id}`).expect(404);
  });
});
