import crypto from 'node:crypto';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import tls from 'node:tls';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dovecot, ImapClient, type Middle, startMiddle } from '../helpers/imap';
import { type MailServer, startMailServer } from '../helpers/mail-server';
import { type Person, startServer, type TestServer } from '../helpers/test-server';
import { startServices, type TestServices } from '../helpers/services';

const imap = dovecot();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

interface Answer {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  headers: Headers;
  bytes: Buffer;
}
interface Reader {
  id: string;
  cookie: string;
  csrf: string;
  call(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Answer>;
}

describe('Mail', () => {
  let server: TestServer;
  let services: TestServices;
  let smtp: MailServer;
  let refusing: MailServer;
  let vanishing: MailServer;
  let middle: Middle;
  let pictures: https.Server;
  const asked: string[] = [];
  let tom: Reader;
  let lena: Reader;

  const signIn = async (username: string): Promise<Reader> => {
    const res = await server.http().post('/api/v1/auth/login').send({ username, password: 'correct horse battery' }).expect(200);
    const cookie = (res.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!;
    const csrf = res.body.csrfToken as string;
    return {
      id: res.body.user.id,
      cookie,
      csrf,
      async call(method, path, body, headers = {}) {
        const answer = await fetch(`${services.url}/api/v1/mail${path}`, {
          method,
          headers: { Cookie: cookie, ...(method === 'GET' ? {} : { 'X-CSRF-Token': csrf }), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
          ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        const bytes = Buffer.from(await answer.arrayBuffer());
        let parsed: unknown = null;
        if (answer.headers.get('content-type')?.includes('json')) parsed = JSON.parse(bytes.toString());
        return { status: answer.status, body: parsed, headers: answer.headers, bytes };
      }
    };
  };

  const entered = (username: string, more: object = {}) => ({
    address: `${username}@example.com`,
    name: 'Tom Test',
    imap: { host: 'localhost', port: imap.port, security: 'tls' },
    smtp: { host: 'localhost', port: smtp.port, security: 'tls' },
    username,
    password: imap.password,
    ...more
  });
  let count = 0;
  /** A mailbox that nobody has used yet, connected by this person, and another program that looks into it. */
  const mailbox = async (who: Reader, more: object = {}): Promise<{ id: string; at: string; other: ImapClient; name: string }> => {
    for (const old of (await who.call('GET', '/accounts')).body) await who.call('DELETE', `/accounts/${old.id}`);
    const name = `m${++count}-${crypto.randomBytes(4).toString('hex')}`;
    const made = await who.call('POST', '/accounts', entered(name, more));
    expect(made.body, JSON.stringify(made.body)).toEqual({ id: expect.any(String) });
    return { id: made.body.id, at: `/accounts/${made.body.id}`, other: await ImapClient.open(name), name };
  };
  const mail = (subject: string, body = 'Hello', more = '') =>
    `From: Anna Example <anna@example.org>\r\nTo: tom@example.com\r\nSubject: ${subject}\r\nDate: Thu, 31 Dec 2026 10:00:00 +0530\r\nMessage-ID: <${crypto.randomUUID()}@example.org>\r\n${more}\r\n${body}\r\n`;
  const query = (values: Record<string, string | number>) => new URLSearchParams(Object.entries(values).map(([k, v]) => [k, String(v)])).toString();
  const list = (who: Reader, at: string, more: Record<string, string | number> = {}) => who.call('GET', `${at}/messages?${query({ folder: 'INBOX', ...more })}`);
  const open = (who: Reader, at: string, uid: number, validity: number, more: Record<string, string | number> = {}) =>
    who.call('GET', `${at}/message?${query({ folder: 'INBOX', validity, uid, ...more })}`);
  const letter = (more: object = {}) => ({ id: crypto.randomUUID(), to: 'anna@example.org', subject: 'Plan', text: 'Hello Anna', ...more });
  const until = async (who: Reader, id: string, ready: (state: string) => boolean) => {
    for (let i = 0; i < 400; i++) {
      const { body } = await who.call('GET', `/sending/${id}`);
      if (ready(body.sending?.state)) return body.sending;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('Nothing happened');
  };
  const gone = (state: string) => !['preparing', 'waiting', 'sending'].includes(state);

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    [smtp, refusing, vanishing, middle] = [
      await startMailServer({ password: imap.password }),
      await startMailServer({ startTls: true, refuses: 'nobody@example.org' }),
      await startMailServer({ vanishes: true }),
      await startMiddle()
    ];
    const pictureServer = { key: imap.key, cert: imap.certificate };
    pictures = https.createServer(pictureServer, (req, res) => {
      asked.push(`${req.url} ${JSON.stringify(req.headers)}`);
      if (req.url === '/moved.png') return void res.writeHead(302, { Location: '/a.png' }).end();
      if (req.url === '/inside.png') return void res.writeHead(302, { Location: `https://127.0.0.1:${(pictures.address() as AddressInfo).port}/a.png` }).end();
      if (req.url === '/plain.png') return void res.writeHead(302, { Location: 'https://169.254.169.254/latest/meta-data' }).end();
      if (req.url === '/page.png') return void res.writeHead(200, { 'Content-Type': 'text/html' }).end('<script>alert(1)</script>');
      if (req.url === '/drawing.png') return void res.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end('<svg onload="alert(1)"/>');
      if (req.url === '/huge.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        const more = () => { while (!res.destroyed && res.write(Buffer.alloc(1 << 20))); };
        res.on('drain', more).on('error', () => undefined);
        return more();
      }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Set-Cookie': 'seen=1' }).end(PNG);
    });
    await new Promise<void>((resolve) => pictures.listen(0, '127.0.0.1', resolve));
    services = await startServices(server, { certificates: [imap.certificate, smtp.certificate, refusing.certificate, vanishing.certificate] });
    [tom, lena] = [await signIn('tom'), await signIn('lena')];
  });
  afterAll(async () => {
    await services?.close();
    pictures?.closeAllConnections();
    pictures?.close();
    await Promise.all([smtp, refusing, vanishing, middle].map((s) => s?.close()));
    await server.close();
  });

  describe('Connecting a mailbox', () => {
    it('asks both servers first, and keeps the password encrypted', async () => {
      const name = `c-${crypto.randomUUID()}`;
      const before = smtp.logins.length;
      expect((await tom.call('POST', '/accounts/test', entered(name))).status).toBe(204);
      expect((await tom.call('GET', '/accounts')).body).toEqual([]);
      const { id } = (await tom.call('POST', '/accounts', entered(name))).body;
      expect(smtp.logins.slice(before)).toEqual([`${name}:imap-only`, `${name}:imap-only`]);
      const shown = (await tom.call('GET', '/accounts')).body;
      expect(shown).toEqual([{ id, address: `${name}@example.com`, name: 'Tom Test', username: name, needsPassword: false, imap: { host: 'localhost', port: imap.port, security: 'tls' }, smtp: { host: 'localhost', port: smtp.port, security: 'tls' } }]);
      const [row] = (await server.storage.pool.query('SELECT * FROM mailboxes')).rows;
      expect(row.password).toMatch(/^v1\./);
      expect(JSON.stringify(row)).not.toContain('imap-only');
      const events = (await server.storage.pool.query(`SELECT user_id, username, action, target, address FROM audit_events WHERE action LIKE 'mailbox.%'`)).rows;
      expect(events).toEqual([{ user_id: tom.id, username: 'tom', action: 'mailbox.connected', target: `${name}@example.com`, address: expect.stringContaining('127.0.0.1') }]);
      expect((await tom.call('POST', '/accounts', entered(name))).body.code).toBe('MAILBOX_EXISTS');
      expect(services.log()).not.toContain('imap-only');
    });

    it('says which server refuses, and never repeats what that server says', async () => {
      const wrong = await tom.call('POST', '/accounts', entered('x', { password: 'wrong' }));
      expect([wrong.status, wrong.body.code]).toEqual([422, 'MAIL_SIGN_IN_REFUSED']);
      expect(wrong.body.message).toContain('IMAP');
      const only = await startMailServer({ password: 'another', trusted: false });
      // Not a certificate that is trusted here
      const strange = await tom.call('POST', '/accounts', entered('x', { smtp: { host: 'localhost', port: only.port, security: 'tls' } }));
      expect([strange.status, strange.body.code]).toEqual([502, 'MAIL_CERTIFICATE']);
      expect(strange.body.message).toContain('SMTP');
      expect(only.logins).toEqual([]);
      await only.close();
      const mixed = await tom.call('POST', '/accounts', entered('x', { imap: { host: 'localhost', port: imap.startTlsPort, security: 'tls' } }));
      expect(mixed.body.code).toBe('MAIL_NO_ENCRYPTION');
    });

    it('never signs in without encryption', async () => {
      const open = await startMailServer({ startTls: true, offerStartTls: false });
      const answer = await tom.call('POST', '/accounts/test', entered('x', { smtp: { host: 'localhost', port: open.port, security: 'starttls' } }));
      expect(answer.body.code).toBe('MAIL_NO_ENCRYPTION');
      expect(open.logins).toEqual([]);
      expect(open.plain.join('')).not.toMatch(/AUTH/);
      await open.close();
      expect((await tom.call('POST', '/accounts/test', entered('x', { imap: { host: 'localhost', port: imap.startTlsPort, security: 'none' } }))).status).toBe(400);
    });

    it('works with encryption that begins later', async () => {
      const box = await mailbox(tom, { imap: { host: 'localhost', port: imap.startTlsPort, security: 'starttls' }, smtp: { host: 'localhost', port: refusing.port, security: 'starttls' } });
      await box.other.add('INBOX', mail('Started late'));
      expect((await list(tom, box.at)).body.messages[0].subject).toBe('Started late');
      box.other.close();
    });

    it('calls no address inside the own network, except those that are named', async () => {
      for (const host of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '[::1]', 'metadata', 'db.internal', '::ffff:127.0.0.1']) {
        const answer = await lena.call('POST', '/accounts/test', entered('x', { imap: { host, port: 993, security: 'tls' } }));
        expect([host, answer.status, answer.body.code]).toEqual([host, 400, 'ADDRESS_BLOCKED']);
      }
      // No way to look for open ports of others
      const port = await lena.call('POST', '/accounts/test', entered('x', { imap: { host: 'example.com', port: 22, security: 'tls' } }));
      expect(port.body.code).toBe('PORT_NOT_ALLOWED');
    });

    it('wants the password again when it would go somewhere else', async () => {
      const box = await mailbox(tom);
      const change = (more: object) => tom.call('PUT', box.at, { ...entered(box.name), password: undefined, ...more });
      expect((await change({ name: 'Another name' })).status).toBe(204);
      expect((await change({ smtp: { host: 'localhost', port: vanishing.port, security: 'tls' } })).body.code).toBe('MAIL_PASSWORD_NEEDED');
      expect((await change({ username: 'other' })).body.code).toBe('MAIL_PASSWORD_NEEDED');
      expect(vanishing.logins).toEqual([]);
      expect((await tom.call('GET', '/accounts')).body[0]).toMatchObject({ name: 'Another name', smtp: { port: smtp.port } });
      // Whoever can only write into the database cannot send the password elsewhere either
      await server.storage.pool.query('UPDATE mailboxes SET imap_port = $1', [middle.port]);
      expect((await tom.call('GET', `${box.at}/folders`)).status).toBe(500);
      expect(middle.connections).toBe(0);
      box.other.close();
    });

    it('asks for the password again after the key of the server was lost', async () => {
      const box = await mailbox(tom);
      await server.storage.pool.query('UPDATE mailboxes SET password = NULL');
      expect((await tom.call('GET', '/accounts')).body[0].needsPassword).toBe(true);
      expect((await tom.call('GET', `${box.at}/folders`)).body.code).toBe('MAIL_PASSWORD_NEEDED');
      expect((await tom.call('PUT', box.at, { ...entered(box.name) })).status).toBe(204);
      expect((await tom.call('GET', `${box.at}/folders`)).status).toBe(200);
      box.other.close();
    });

    it('limits how often somebody can try passwords', async () => {
      const own = await signIn('admin');
      const codes: string[] = [];
      for (let i = 0; i < 21; i++) codes.push((await own.call('POST', '/accounts/test', entered('x', { imap: { host: '127.0.0.1', port: 993, security: 'tls' } }))).body.code);
      expect(new Set(codes.slice(0, 20))).toEqual(new Set(['ADDRESS_BLOCKED']));
      expect(codes[20]).toBe('RATE_LIMITED');
    });
  });

  describe('Who may do what', () => {
    it('protects every address as the rest of the server does', async () => {
      const box = await mailbox(tom);
      const routes: Array<[string, string]> = [
        ['GET', '/accounts'], ['POST', '/accounts'], ['POST', '/accounts/test'], ['PUT', box.at], ['DELETE', box.at], ['POST', `${box.at}/test`],
        ['GET', `${box.at}/folders`], ['GET', `${box.at}/messages?folder=INBOX`], ['GET', `${box.at}/message?folder=INBOX&validity=1&uid=1`],
        ['GET', `${box.at}/part?folder=INBOX&validity=1&uid=1&part=1`], ['GET', `${box.at}/picture?folder=INBOX&validity=1&uid=1&part=1`],
        ['POST', `${box.at}/change`], ['POST', `${box.at}/drafts`], ['POST', `${box.at}/send`], ['GET', `/sending/${box.id}`], ['DELETE', `/sending/${box.id}`]
      ];
      const bodies: Record<string, unknown> = {
        [`${box.at}/change`]: { folder: 'INBOX', validity: 1, uids: [1], action: 'seen' },
        [`${box.at}/drafts`]: letter(), [`${box.at}/send`]: letter(),
        [box.at]: entered('x'), [`${box.at}/test`]: entered('x'), '/accounts': entered('x'), '/accounts/test': entered('x')
      };
      for (const [method, path] of routes) {
        const body = method === 'GET' || method === 'DELETE' ? undefined : bodies[path];
        const nobody = await fetch(`${services.url}/api/v1/mail${path}`, { method, ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}) });
        expect([method, path, nobody.status]).toEqual([method, path, 401]);
        if (method !== 'GET') {
          const foreign = await tom.call(method, path, body, { 'X-CSRF-Token': 'wrong' });
          expect([method, path, foreign.status, foreign.body.code]).toEqual([method, path, 403, 'CSRF_INVALID']);
          const page = await tom.call(method, path, body, { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' });
          expect([method, path, page.body.code]).toEqual([method, path, 'CROSS_SITE_BLOCKED']);
        }
        if (path.startsWith(box.at)) {
          const other = await lena.call(method, path, body);
          expect([method, path, other.status, other.body.code]).toEqual([method, path, 404, 'MAILBOX_NOT_FOUND']);
        }
        const switched = await tom.call(method, path, body, { 'X-Account': lena.id });
        expect([method, path, switched.body.code]).toEqual([method, path, 'ACCOUNT_CHANGED']);
      }
      expect((await tom.call('GET', '/accounts')).body).toHaveLength(1);
      box.other.close();
    });

    it('does not open mails for sync apps and app passwords', async () => {
      const code = (await server.http().post('/api/v1/devices/login').send({ name: 'Laptop', kind: 'linux' })).body;
      const person: Person = await server.signIn('tom');
      await person.agent.post(`/api/v1/devices/login/${code.userCode}/approve`).set('X-CSRF-Token', person.csrf).send({});
      const device = (await server.http().post('/api/v1/devices/login/poll').send({ pollToken: code.pollToken })).body;
      expect(device.deviceToken, JSON.stringify([code, device])).toBeTruthy();
      const answer = await fetch(`${services.url}/api/v1/mail/accounts`, { headers: { Authorization: `Bearer ${device.deviceToken}` } });
      expect([answer.status, (await answer.json()).code]).toEqual([403, 'BROWSER_ONLY']);
    });

    it('sends the headers that the API sends too', async () => {
      const { headers } = await tom.call('GET', '/accounts');
      expect(headers.get('x-content-type-options')).toBe('nosniff');
      expect(headers.get('cache-control')).toBe('no-store');
      expect(headers.get('content-security-policy')).toContain("default-src 'none'");
      expect((await tom.call('GET', '/nothing')).status).toBe(404);
    });
  });

  describe('Reading', () => {
    it('lists folders by what they are for', async () => {
      const box = await mailbox(tom);
      await box.other.say('CREATE "Entw&APw-rfe/A"');
      await box.other.add('INBOX', mail('One'));
      await box.other.add('INBOX', mail('Two'), '\\Seen');
      const { body } = await tom.call('GET', `${box.at}/folders`);
      expect(body.unseen).toBe(1);
      expect(body.folders.filter((f: { role: string | null }) => f.role).map((f: { role: string }) => f.role)).toEqual(['inbox', 'drafts', 'sent', 'archive', 'junk', 'trash'].filter((r) => body.folders.some((f: { role: string }) => f.role === r)));
      expect(body.folders).toContainEqual({ id: 'Entw&APw-rfe/A', name: 'Entwürfe / A', role: null });
      const inside = await list(tom, box.at, { folder: 'Entw&APw-rfe/A' });
      expect(inside.body.messages).toEqual([]);
      expect((await list(tom, box.at, { folder: 'Nowhere' })).body.code).toBe('FOLDER_GONE');
      box.other.close();
    });

    it('lists the newest first, page by page, also while others delete', async () => {
      const box = await mailbox(tom);
      for (let i = 1; i <= 120; i++) await box.other.add('INBOX', mail(`Number ${i}`, `Text of ${i}\r\n`.repeat(3)), i % 2 ? '\\Seen' : '');
      const first = (await list(tom, box.at)).body;
      expect([first.count, first.more, first.messages.length]).toEqual([120, true, 50]);
      expect(first.messages[0]).toMatchObject({ uid: 120, subject: 'Number 120', seen: false, from: { name: 'Anna Example', address: 'anna@example.org' }, preview: 'Text of 120 Text of 120 Text of 120', date: '2026-12-31T04:30:00.000Z' });
      await box.other.say('SELECT INBOX');
      await box.other.say('UID STORE 60:80 +FLAGS (\\Deleted)');
      await box.other.say('EXPUNGE');
      const second = (await list(tom, box.at, { before: first.messages.at(-1).uid, validity: first.validity })).body;
      expect(second.messages.map((m: { uid: number }) => m.uid)).toEqual([70, 69, 68, 67, 66, 65, 64, 63, 62, 61, 60].length ? [...Array(50).keys()].map((i) => 59 - i) : []);
      const last = (await list(tom, box.at, { before: second.messages.at(-1).uid, validity: first.validity })).body;
      expect([last.messages.length, last.more]).toEqual([9, false]);
      // Reading does not mark anything as read
      expect((await box.other.say('STATUS INBOX (UNSEEN)'))).toContain(`UNSEEN ${60 - 11}`);
      box.other.close();
    });

    it('finds words, whatever stands in them', async () => {
      const box = await mailbox(tom);
      await box.other.add('INBOX', mail('Invoice', 'The price for "two" \\ things'));
      await box.other.add('INBOX', mail('=?utf-8?q?Gr=C3=BC=C3=9Fe?=', 'vanakkam'));
      const find = async (search: string) => (await list(tom, box.at, { search })).body.messages?.map((m: { subject: string }) => m.subject);
      expect(await find('price')).toEqual(['Invoice']);
      expect(await find('"two" \\')).toEqual(['Invoice']);
      expect(await find('Grüße')).toEqual(['Grüße']);
      // Nothing of it becomes a command. What the server finds for it is its own business.
      for (const words of ['x) UID STORE 1 +FLAGS (\\Deleted)', '{5}', '{5+}', '%*()']) expect((await list(tom, box.at, { search: words })).status).toBe(200);
      expect((await list(tom, box.at)).body.messages).toHaveLength(2);
      expect((await list(tom, box.at, { search: 'a\r\nb LOGOUT' })).status).toBe(400);
      box.other.close();
    });

    it('shows a mail without letting anything in it run or call home', async () => {
      const box = await mailbox(tom);
      const port = (pictures.address() as AddressInfo).port;
      await box.other.add('INBOX', mail('News', `<h1>Hi</h1><script>alert(1)</script><p onclick="x()" style="background:url(https://localhost:${port}/style.png);color:red">text</p><p style="border-color:url(https://localhost:${port}/allowed.png)">more</p><img src="https://localhost:${port}/a.png"><img src="https://localhost:${port}/moved.png"><a href="https://example.com/x">link</a>`, 'Content-Type: text/html; charset=utf-8\r\n'));
      const { messages, validity } = (await list(tom, box.at)).body;
      const shown = (await open(tom, box.at, messages[0].uid, validity)).body;
      expect(shown).toMatchObject({ subject: 'News', remoteImages: 2, attachments: [], seen: false, draft: null, simplified: false });
      // Not even the address of this server that would fetch them
      expect(shown.html).not.toMatch(/script|onclick|localhost|url\(|\/picture/);
      expect(shown.remote).toBeUndefined();
      expect(asked).toEqual([]);
      const wanted = (await open(tom, box.at, messages[0].uid, validity, { images: 1 })).body;
      const sources = [...wanted.html.matchAll(/src="([^"]+)"/g)].map((m: RegExpMatchArray) => m[1]!.replaceAll('&amp;', '&'));
      expect(sources).toHaveLength(2);
      for (const source of sources) {
        const picture = await tom.call('GET', source.replace('/api/v1/mail', ''));
        expect([picture.status, picture.headers.get('content-type'), picture.headers.get('set-cookie')]).toEqual([200, 'image/png', null]);
        expect(picture.bytes.equals(PNG)).toBe(true);
      }
      // The other server learns nothing about the person
      expect(asked.join()).not.toMatch(/cookie|referer|forwarded|dainas|127\.0\.0\.1/i);
      box.other.close();
    });

    it('fetches only pictures, and only from where the address guard allows', async () => {
      const box = await mailbox(tom);
      const port = (pictures.address() as AddressInfo).port;
      const from = ['page.png', 'drawing.png', 'huge.png', 'inside.png', 'plain.png'].map((n) => `https://localhost:${port}/${n}`);
      const others = [`https://127.0.0.1:${port}/a.png`, 'https://169.254.169.254/x.png', 'https://localhost:5432/x.png', 'https://user:pass@localhost/x.png'];
      await box.other.add('INBOX', mail('Bad', [...from, ...others].map((a) => `<img src="${a}">`).join(''), 'Content-Type: text/html\r\n'));
      const { messages, validity } = (await list(tom, box.at)).body;
      const { remoteImages } = (await open(tom, box.at, messages[0].uid, validity)).body;
      expect(remoteImages).toBe(from.length + others.length);
      for (let part = 0; part <= remoteImages; part++) {
        const answer = await tom.call('GET', `${box.at}/picture?${query({ folder: 'INBOX', validity, uid: messages[0].uid, part })}`);
        expect([part, answer.status >= 400, answer.headers.get('content-type')]).toEqual([part, true, 'application/json']);
      }
      box.other.close();
    });

    it('gives attachments back byte for byte, and only to keep', async () => {
      const box = await mailbox(tom);
      const data = crypto.randomBytes(300_000);
      const body = [
        '--m', 'Content-Type: text/html', '', '<p>See <img src="cid:pic@x"></p>',
        '--m', 'Content-Type: image/png', 'Content-ID: <pic@x>', 'Content-Transfer-Encoding: base64', '', PNG.toString('base64'),
        '--m', 'Content-Type: text/html; name="page.html"', "Content-Disposition: attachment; filename*=UTF-8''%E2%82%AC%2F..%2Fpage.html", 'Content-Transfer-Encoding: base64', '', data.toString('base64').replace(/.{76}/g, '$&\r\n'),
        '--m--', ''
      ].join('\r\n');
      await box.other.add('INBOX', mail('Files', body, 'Content-Type: multipart/mixed; boundary=m\r\n'));
      const { messages, validity } = (await list(tom, box.at)).body;
      const uid = messages[0].uid as number;
      const shown = (await open(tom, box.at, uid, validity)).body;
      expect(shown.attachments).toEqual([{ part: expect.any(Number), name: '€_.._page.html', type: 'text/html', size: data.length }]);
      const file = await tom.call('GET', `${box.at}/part?${query({ folder: 'INBOX', validity, uid, part: shown.attachments[0].part, inline: 1 })}`);
      expect(file.bytes.equals(data)).toBe(true);
      expect(file.headers.get('content-disposition')).toMatch(/^attachment; /);
      expect(file.headers.get('content-security-policy')).toContain('sandbox');
      const inside = /src="([^"]+)"/.exec(shown.html)![1]!.replaceAll('&amp;', '&');
      const picture = await tom.call('GET', inside.replace('/api/v1/mail', ''));
      expect([picture.headers.get('content-type'), picture.headers.get('content-disposition')]).toEqual(['image/png', 'inline']);
      box.other.close();
    });

    it('survives a mail that is made to break it', async () => {
      const box = await mailbox(tom);
      await box.other.add('INBOX', mail('Deep', 'a'.padEnd(10) + '<div>'.repeat(400_000) + 'the end', 'Content-Type: text/html\r\n'));
      await box.other.add('INBOX', mail('Fonts', Array.from({ length: 3000 }, (_, i) => `<font color=${i}>`).join('') + '<p>x'.repeat(200_000), 'Content-Type: text/html\r\n'));
      await box.other.add('INBOX', mail('Fine'));
      const { messages, validity } = (await list(tom, box.at)).body;
      const other = await mailbox(lena);
      await other.other.add('INBOX', mail('Hers'));
      const hers = (await list(lena, other.at)).body;
      const bad = [open(tom, box.at, messages[2].uid, validity), open(tom, box.at, messages[1].uid, validity)];
      const begun = Date.now();
      // Two at once are read for one person. Nobody else waits for them, and the next one of this person comes after
      const next = open(tom, box.at, messages[0].uid, validity);
      expect((await open(lena, other.at, hers.messages[0].uid, hers.validity)).body.subject).toBe('Hers');
      expect(Date.now() - begun).toBeLessThan(4000);
      expect((await next).body.subject).toBe('Fine');
      for (const answer of await Promise.all(bad)) expect(answer.status === 200 ? answer.body.html.length : 0).toBeLessThan(20_000_000);
      expect((await tom.call('GET', '/accounts')).status).toBe(200);
      other.other.close();
      box.other.close();
    }, 60_000);

    it('takes attachments out of a hostile mail without coming to harm', async () => {
      const box = await mailbox(tom);
      const nested = `${'Content-Type: message/rfc822\r\n\r\n'.repeat(20_000)}Subject: x\r\n\r\nx`;
      const parts = ['--m', 'Content-Type: text/plain', '', 'hi', '--m', 'Content-Type: image/png', 'Content-Disposition: attachment; filename=a.png', '', 'abc', '--m', nested, '--m--', ''];
      await box.other.add('INBOX', mail('Deep', parts.join('\r\n'), 'Content-Type: multipart/mixed; boundary=m\r\n'));
      const { messages, validity } = (await list(tom, box.at)).body;
      const place = { folder: 'INBOX', validity, uid: messages[0].uid };
      for (const inline of [0, 1]) expect((await tom.call('GET', `${box.at}/part?${query({ ...place, part: 2, inline })}`)).status).toBeLessThan(500);
      const forward = letter({ attachments: [{ mail: place, part: 2, name: 'a.png', size: 3 }] });
      expect((await tom.call('POST', `${box.at}/drafts`, forward)).status).toBe(200);
      expect(services.process.signalCode).toBeNull();
      expect((await tom.call('GET', '/accounts')).status).toBe(200);
      box.other.close();
    }, 60_000);

    it('shows every mail although many newer ones are marked as deleted', async () => {
      const box = await mailbox(tom);
      for (let i = 1; i <= 60; i++) await box.other.add('INBOX', mail(`N${i}`));
      await box.other.say('SELECT INBOX');
      await box.other.say('STORE 11:60 +FLAGS (\\Deleted)');
      const { messages, more } = (await list(tom, box.at)).body;
      expect([messages.map((m: { subject: string }) => m.subject), more]).toEqual([Array.from({ length: 10 }, (_, i) => `N${10 - i}`), false]);
      box.other.close();
    });

    it('lists mails with endless lines at the top, and without a date', async () => {
      const box = await mailbox(tom);
      for (let i = 0; i < 20; i++) await box.other.add('INBOX', mail('S'.repeat(1_000_000)));
      await box.other.add('INBOX', 'From: a@example.org\r\nSubject: No date\r\n\r\nx\r\n');
      const { messages, validity } = (await list(tom, box.at)).body;
      expect(messages).toHaveLength(21);
      const shown = (await open(tom, box.at, messages[0].uid, validity)).body;
      expect([shown.date, shown.date > '2026']).toEqual([messages[0].date, true]);
      box.other.close();
    }, 60_000);

    it('names the pictures in the text, so that they can be forwarded', async () => {
      const box = await mailbox(tom);
      const body = ['--r', 'Content-Type: text/html', '', '<p>Look</p><img src="cid:one@x">', '--r', 'Content-Type: image/png', 'Content-ID: <one@x>', 'Content-Transfer-Encoding: base64', '', PNG.toString('base64'), '--r--', ''].join('\r\n');
      await box.other.add('INBOX', mail('Beach', body, 'Content-Type: multipart/related; boundary=r\r\n'));
      const { messages, validity } = (await list(tom, box.at)).body;
      const shown = (await open(tom, box.at, messages[0].uid, validity)).body;
      expect([shown.attachments, shown.pictures]).toEqual([[], [{ part: 2, name: 'picture.png', type: 'image/png', size: PNG.length }]]);
      box.other.close();
    });

    it('does not let a mail call servers that are named for other purposes', async () => {
      const own = await startServices(server, { certificates: [imap.certificate, smtp.certificate], pictures: [] });
      const box = await mailbox(tom);
      asked.length = 0;
      await box.other.add('INBOX', mail('In', `<img src="https://localhost:${(pictures.address() as AddressInfo).port}/a.png">`, 'Content-Type: text/html\r\n'));
      const { messages, validity } = (await list(tom, box.at)).body;
      const answer = await fetch(`${own.url}/api/v1/mail${box.at}/picture?${query({ folder: 'INBOX', validity, uid: messages[0].uid, part: 0 })}`, { headers: { Cookie: tom.cookie } });
      expect([answer.status >= 400, asked]).toEqual([true, []]);
      await own.close();
      box.other.close();
    });

    it('says so when a mail or a folder is not there any more, or is too large', async () => {
      const box = await mailbox(tom);
      await box.other.add('INBOX', mail('Here'));
      const { validity } = (await list(tom, box.at)).body;
      expect((await open(tom, box.at, 99, validity)).body.code).toBe('MAIL_GONE');
      expect((await open(tom, box.at, 1, validity + 1)).body.code).toBe('FOLDER_CHANGED');
      expect((await tom.call('GET', `${box.at}/message?folder=INBOX`)).status).toBe(400);
      await box.other.add('INBOX', mail('Huge', 'x'.repeat(41 * 1024 * 1024)));
      const huge = await open(tom, box.at, 2, validity);
      expect([huge.status, huge.body.code]).toEqual([413, 'MAIL_TOO_LARGE']);
      box.other.close();
    }, 60_000);
  });

  describe('Changing', () => {
    it('marks, moves, archives, and deletes in two steps', async () => {
      const box = await mailbox(tom);
      for (const s of ['A', 'B', 'C']) await box.other.add('INBOX', mail(s));
      const { validity } = (await list(tom, box.at)).body;
      const change = (uids: number[], action: string, more: object = {}) => tom.call('POST', `${box.at}/change`, { folder: 'INBOX', validity, uids, action, ...more });
      expect((await change([1, 2], 'seen')).body).toEqual({ erased: false });
      await change([1], 'unseen');
      await change([2], 'flag');
      expect((await list(tom, box.at)).body.messages.map((m: { seen: boolean; flagged: boolean }) => [m.seen, m.flagged])).toEqual([[false, false], [true, true], [false, false]]);
      await change([1], 'archive');
      await box.other.say('CREATE Work');
      await change([2], 'move', { to: 'Work' });
      expect((await change([3], 'delete')).body).toEqual({ erased: false });
      expect((await list(tom, box.at)).body.messages).toEqual([]);
      const { folders } = (await tom.call('GET', `${box.at}/folders`)).body;
      const [archive, trash] = ['archive', 'trash'].map((r) => folders.find((f: { role: string }) => f.role === r).id as string);
      expect((await box.other.all(archive!))[0]).toContain('Subject: A');
      expect((await box.other.all('Work'))[0]).toContain('Subject: B');
      const bin = (await list(tom, box.at, { folder: trash! })).body;
      expect(bin.messages[0].subject).toBe('C');
      const erased = await tom.call('POST', `${box.at}/change`, { folder: trash, validity: bin.validity, uids: [bin.messages[0].uid], action: 'delete' });
      expect(erased.body).toEqual({ erased: true });
      expect(await box.other.all(trash!)).toEqual([]);
      for (const bad of [{ uids: [] }, { uids: [0] }, { action: 'burn' }, { action: 'move' }]) expect((await change([1], 'seen', bad)).status).toBe(400);
      box.other.close();
    });

    it('works with a server that can neither move nor delete single mails', async () => {
      middle.change = (text) => text.replaceAll(' MOVE', '').replaceAll(' UIDPLUS', '');
      const box = await mailbox(tom, { imap: { host: 'localhost', port: middle.port, security: 'tls' } });
      for (const s of ['A', 'B']) await box.other.add('INBOX', mail(s));
      // Marked by another program: not ours to delete
      await box.other.say('SELECT INBOX');
      await box.other.say('STORE 2 +FLAGS (\\Deleted)');
      const { validity } = (await list(tom, box.at)).body;
      await tom.call('POST', `${box.at}/change`, { folder: 'INBOX', validity, uids: [1], action: 'archive' });
      expect((await list(tom, box.at)).body.messages).toEqual([]);
      expect(await box.other.all('INBOX')).toHaveLength(2);
      expect(middle.commands.some((c) => /EXPUNGE|MOVE/.test(c))).toBe(false);
      middle.change = (text) => text;
      box.other.close();
    });
  });

  describe('Connections', () => {
    it('ends with a server that sends what no library can take', async () => {
      for (const greeting of [`* 1 FETCH (BODYSTRUCTURE ${'('.repeat(900_000)}`, '* 1 FETCH (BODY[] {500000000}\r\n']) {
        const evil = tls.createServer({ key: imap.key, cert: imap.certificate }, (s) => void s.on('error', () => undefined).write(greeting));
        await new Promise<void>((resolve) => evil.listen(0, '127.0.0.1', resolve));
        const port = (evil.address() as AddressInfo).port;
        expect((await tom.call('POST', '/accounts/test', entered('x', { imap: { host: 'localhost', port, security: 'tls' } }))).status).toBe(502);
        evil.close();
      }
      expect(services.process.signalCode).toBeNull();
    });

    it('does not let one person with a silent server keep the others waiting', async () => {
      const healthy = await mailbox(lena);
      await healthy.other.add('INBOX', mail('Fine'));
      const box = await mailbox(tom, { imap: { host: 'localhost', port: middle.port, security: 'tls' } });
      for (let i = 0; i < 12; i++) await box.other.add('INBOX', mail(`N${i}`));
      const { messages, validity } = (await list(tom, box.at)).body;
      middle.mute = true;
      const stuck = new AbortController();
      const waiting = messages.map((m: { uid: number }) => fetch(`${services.url}/api/v1/mail${box.at}/part?${query({ folder: 'INBOX', validity, uid: m.uid, part: 0 })}`, { headers: { Cookie: tom.cookie }, signal: stuck.signal }).catch(() => undefined));
      await new Promise((r) => setTimeout(r, 300));
      const begun = Date.now();
      const own = (await list(lena, healthy.at)).body;
      expect((await open(lena, healthy.at, own.messages[0].uid, own.validity)).body.subject).toBe('Fine');
      expect(Date.now() - begun).toBeLessThan(4000);
      stuck.abort();
      await Promise.all(waiting);
      middle.mute = false;
      middle.cut();
      healthy.other.close();
      box.other.close();
    }, 30_000);

    it('uses one again, and a new one when it has died', async () => {
      const box = await mailbox(tom, { imap: { host: 'localhost', port: middle.port, security: 'tls' } });
      const before = middle.connections;
      for (let i = 0; i < 5; i++) expect((await list(tom, box.at)).status).toBe(200);
      expect(middle.connections - before).toBe(1);
      middle.cut();
      // Used a moment ago, so it is not asked first. The answer is an error, and no empty mailbox.
      const cut = await list(tom, box.at);
      expect([502, 200]).toContain(cut.status);
      expect((await list(tom, box.at)).status).toBe(200);
      box.other.close();
    });

    it('never shows a part as the whole when the line breaks off', async () => {
      const box = await mailbox(tom, { imap: { host: 'localhost', port: middle.port, security: 'tls' } });
      for (let i = 0; i < 30; i++) await box.other.add('INBOX', mail(`N ${i}`, 'x'.repeat(2000)));
      await list(tom, box.at);
      let seen = 0;
      middle.change = (text) => {
        seen += text.length;
        if (seen > 20_000) setImmediate(() => middle.cut());
        return seen > 20_000 ? '' : text;
      };
      const broken = await list(tom, box.at);
      middle.change = (text) => text;
      expect([broken.status, broken.body.code]).toEqual([502, 'MAIL_CONNECTION_LOST']);
      box.other.close();
    });
  });

  describe('Writing', () => {
    const drafts = async (box: { other: ImapClient }) => (await box.other.all('Drafts')).filter((m) => !m.includes('\\Deleted'));

    it('keeps one draft, however often it is saved', async () => {
      const box = await mailbox(tom);
      const l = letter({ to: 'anna@example.org, not yet an add', text: 'First\nline' });
      const one = (await tom.call('POST', `${box.at}/drafts`, l)).body;
      const two = (await tom.call('POST', `${box.at}/drafts`, { ...l, text: 'First\nline\n\nSecond  ' })).body;
      expect(two.place.uid).toBeGreaterThan(one.place.uid);
      const all = await drafts(box);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatch(/\\Draft/);
      const again = (await open(tom, box.at, two.place.uid, two.place.validity, { folder: two.place.folder })).body;
      expect(again.draft).toMatchObject({ id: l.id, to: l.to, subject: 'Plan', text: 'First\nline\n\nSecond  ', replaces: null });
      box.other.close();
    });

    it('sends after ten seconds, keeps a copy, and clears the draft', async () => {
      const box = await mailbox(tom);
      await box.other.add('INBOX', mail('Question', 'What now?', ''));
      const { messages, validity } = (await list(tom, box.at)).body;
      const question = (await open(tom, box.at, messages[0].uid, validity)).body;
      const l = letter({
        to: '"Example, Anna" <anna@example.org>', cc: 'bert@example.org', bcc: 'carl@example.org', subject: 'Re: Grüße', text: 'Hallo\n.\n..dot',
        inReplyTo: question.messageId, references: [question.messageId], answers: { folder: 'INBOX', validity, uid: messages[0].uid }
      });
      const begun = Date.now();
      const answer = (await tom.call('POST', `${box.at}/send`, l)).body;
      expect(answer.sending.state).toBe('waiting');
      // Pressed twice
      expect((await tom.call('POST', `${box.at}/send`, l)).body.sending.state).toBe('waiting');
      expect(await drafts(box)).toHaveLength(1);
      expect(smtp.mails.filter((m) => m.raw.includes(l.id))).toHaveLength(0);
      expect((await tom.call('POST', `${box.at}/drafts`, l)).body.code).toBe('MAIL_LEAVING');
      expect(await until(tom, l.id, gone)).toEqual({ state: 'sent', kept: true });
      expect(Date.now() - begun).toBeGreaterThan(9500);
      const [sent, ...more] = smtp.mails.filter((m) => m.raw.includes(l.id));
      expect(more).toEqual([]);
      expect(sent!.recipients).toEqual(['anna@example.org', 'bert@example.org', 'carl@example.org']);
      expect(sent!.raw).toContain(`In-Reply-To: <${question.messageId}>`);
      expect(sent!.raw).not.toMatch(/carl|X-6DAiNAS|localhost|127\.0/i);
      const copies = await box.other.all('Sent');
      expect(copies).toHaveLength(1);
      expect(copies[0]).toMatch(/Bcc: .*carl@example.org/);
      expect(copies[0]).toMatch(/\\Seen/);
      expect(await drafts(box)).toEqual([]);
      expect((await list(tom, box.at)).body.messages[0].answered).toBe(true);
      // Nobody else can ask about it
      expect((await lena.call('GET', `/sending/${l.id}`)).status).toBe(404);
      expect((await tom.call('POST', `${box.at}/drafts`, l)).body.code).toBe('MAIL_LEAVING');
      box.other.close();
    }, 40_000);

    it('can be called back, and sent later', async () => {
      const box = await mailbox(tom);
      const l = letter();
      await tom.call('POST', `${box.at}/send`, l);
      expect((await lena.call('DELETE', `/sending/${l.id}`)).status).toBe(404);
      expect((await tom.call('DELETE', `/sending/${l.id}`)).body.sending.state).toBe('cancelled');
      expect(await drafts(box)).toHaveLength(1);
      await new Promise((r) => setTimeout(r, 11_000));
      expect(smtp.mails.filter((m) => m.raw.includes(l.id))).toHaveLength(0);
      expect((await tom.call('POST', `${box.at}/send`, l)).body.sending.state).toBe('waiting');
      expect((await until(tom, l.id, gone)).state).toBe('sent');
      expect((await tom.call('DELETE', `/sending/${l.id}`)).body.sending.state).toBe('sent');
      box.other.close();
    }, 60_000);

    it('says honestly when a mail was refused, and when nobody knows', async () => {
      const box = await mailbox(tom, { smtp: { host: 'localhost', port: refusing.port, security: 'starttls' } });
      const l = letter({ to: 'nobody@example.org' });
      const m = letter();
      await tom.call('POST', `${box.at}/send`, l);
      expect(await until(tom, l.id, gone)).toMatchObject({ state: 'failed', code: 'MAIL_NOT_ACCEPTED', message: expect.not.stringContaining('No such person') });
      expect(await drafts(box)).toHaveLength(1);
      expect(await box.other.all('Sent')).toEqual([]);
      const second = await mailbox(tom, { smtp: { host: 'localhost', port: vanishing.port, security: 'tls' } });
      await tom.call('POST', `${second.at}/send`, m);
      expect(await until(tom, m.id, gone)).toEqual({ state: 'unsure' });
      // Pressed again without having read that: it does not go out a second time
      const again = async () => (await tom.call('POST', `${second.at}/send`, m)).body.sending.state;
      expect(await again()).toBe('unsure');
      await tom.call('POST', `/sending/${m.id}/heard`);
      expect(await again()).toBe('waiting');
      await until(tom, m.id, gone);
      expect(await drafts(second)).toHaveLength(1);
      box.other.close();
      second.other.close();
    }, 60_000);

    it('refuses at once what cannot be sent', async () => {
      const box = await mailbox(tom);
      const code = async (more: object) => (await tom.call('POST', `${box.at}/send`, letter(more))).body.code;
      expect(await code({ to: '' })).toBe('NO_RECIPIENT');
      expect(await code({ to: 'anna' })).toBe('ADDRESS_INVALID');
      expect(await code({ to: 'a@example.org\rRCPT TO:<b@example.org' })).toBe('ADDRESS_INVALID');
      expect(await code({ to: Array.from({ length: 101 }, (_, i) => `p${i}@example.org`).join(',') })).toBe('TOO_MANY_RECIPIENTS');
      expect(await code({ attachments: [{ file: crypto.randomUUID(), name: 'x', size: 1 }] })).toBe('ATTACHMENT_GONE');
      expect(await code({ id: 'x' })).toBe('VALIDATION_ERROR');
      box.other.close();
    });

    it('attaches files of the person, and parts of other mails, and nothing of anybody else', async () => {
      const box = await mailbox(tom);
      const data = crypto.randomBytes(200_000);
      const upload = async (name: string) => {
        const p = await server.signIn(name);
        const id = (await p.agent.post('/api/v1/uploads').set('X-CSRF-Token', p.csrf).send({ parentId: null, name: 'Überblick.bin', size: data.length }).expect(201)).body.id;
        await p.agent.put(`/api/v1/uploads/${id}?offset=0`).set('X-CSRF-Token', p.csrf).set('Content-Type', 'application/octet-stream').send(data).expect(200);
        return (await p.agent.post(`/api/v1/uploads/${id}/complete`).set('X-CSRF-Token', p.csrf).send({ sha256: crypto.createHash('sha256').update(data).digest('hex') }).expect(200)).body.id as string;
      };
      const [own, foreign] = [await upload('tom'), await upload('lena')];
      const refused = await tom.call('POST', `${box.at}/send`, letter({ attachments: [{ file: foreign, name: 'x', size: 1 }] }));
      expect(refused.body.code).toBe('ATTACHMENT_GONE');
      await box.other.add('INBOX', mail('With file', ['--m', 'Content-Type: text/plain', '', 'x', '--m', 'Content-Type: application/pdf', 'Content-Disposition: attachment; filename=a.pdf', 'Content-Transfer-Encoding: base64', '', 'JVBERi0=', '--m--', ''].join('\r\n'), 'Content-Type: multipart/mixed; boundary=m\r\n'));
      const { messages, validity } = (await list(tom, box.at)).body;
      const part = (await open(tom, box.at, messages[0].uid, validity)).body.attachments[0].part;
      const l = letter({ attachments: [{ file: own, name: 'Überblick.bin', size: data.length }, { mail: { folder: 'INBOX', validity, uid: messages[0].uid }, part, name: 'a.pdf', size: 5 }] });
      const saved = (await tom.call('POST', `${box.at}/drafts`, l)).body;
      expect(saved.attachments).toEqual(l.attachments);
      // The draft only names them
      expect((await drafts(box))[0]!.length).toBeLessThan(3000);
      await tom.call('POST', `${box.at}/send`, { ...l, attachments: saved.attachments });
      expect((await until(tom, l.id, gone)).state).toBe('sent');
      const sent = smtp.mails.find((m) => m.raw.includes(l.id))!;
      expect(sent.raw.replace(/\r\n/g, '')).toContain(data.toString('base64').slice(0, 1000));
      const copy = (await list(tom, box.at, { folder: 'Sent' })).body;
      const shown = (await open(tom, box.at, copy.messages[0].uid, copy.validity, { folder: 'Sent' })).body;
      expect(shown.attachments.map((a: { name: string }) => a.name)).toEqual(['Überblick.bin', 'a.pdf']);
      const back = await tom.call('GET', `${box.at}/part?${query({ folder: 'Sent', validity: copy.validity, uid: copy.messages[0].uid, part: shown.attachments[0].part })}`);
      expect(back.bytes.equals(data)).toBe(true);
      box.other.close();
    }, 60_000);

    it('continues a draft of another program without losing its attachment', async () => {
      const box = await mailbox(tom);
      await box.other.say('CREATE Drafts');
      await box.other.add('Drafts', ['From: tom@example.com', 'To: Anna <anna@example.org>', 'Subject: Begun elsewhere', 'Message-ID: <abc@example.com>', 'Content-Type: multipart/mixed; boundary=m', '', '--m', 'Content-Type: text/plain', '', 'Dear Anna', '--m', 'Content-Type: text/plain', 'Content-Disposition: attachment; filename=n.txt', '', 'note', '--m--', ''].join('\r\n'), '\\Draft');
      const { messages, validity } = (await list(tom, box.at, { folder: 'Drafts' })).body;
      const { draft } = (await open(tom, box.at, messages[0].uid, validity, { folder: 'Drafts' })).body;
      expect(draft).toMatchObject({ to: 'Anna <anna@example.org>', subject: 'Begun elsewhere', text: 'Dear Anna', attachments: [{ name: 'n.txt' }], replaces: { folder: 'Drafts', uid: messages[0].uid } });
      const one = (await tom.call('POST', `${box.at}/drafts`, { ...draft, text: 'Dear Anna, hello' })).body;
      const two = (await tom.call('POST', `${box.at}/drafts`, { ...draft, text: 'Dear Anna, bye', attachments: one.attachments, replaces: null })).body;
      const all = await drafts(box);
      expect(all).toHaveLength(1);
      expect(all[0]).toMatch(/Dear Anna, bye/);
      const file = await tom.call('GET', `${box.at}/part?${query({ ...two.place, part: two.attachments[0].part })}`);
      expect(file.bytes.toString()).toBe('note');
      box.other.close();
    });

    it('does not take another text for the same mail', async () => {
      const box = await mailbox(tom);
      const l = letter({ to: 'wrong@example.org', text: 'The price is 100' });
      expect((await tom.call('POST', `${box.at}/send`, l)).body.sending.state).toBe('waiting');
      expect((await tom.call('POST', `${box.at}/send`, l)).body.sending.state).toBe('waiting');
      const changed = await tom.call('POST', `${box.at}/send`, { ...l, to: 'right@example.org', text: 'The price is 900' });
      expect([changed.status, changed.body.code]).toEqual([409, 'MAIL_OTHER_TEXT']);
      // A page that was loaded anew finds it again, and nobody else does
      const waiting = async () => (await tom.call('GET', '/sending')).body.sendings.find((s: { id: string }) => s.id === l.id);
      const found = await waiting();
      expect(found).toMatchObject({ id: l.id, about: { account: box.id, subject: 'Plan', place: { folder: 'Drafts' } }, sending: { state: 'waiting' } });
      expect((await lena.call('GET', '/sending')).body).toEqual({ sendings: [] });
      await tom.call('DELETE', `/sending/${l.id}`);
      expect(await waiting()).toBeUndefined();
      box.other.close();
    });

    it('does not replace a draft that was changed in another place', async () => {
      const box = await mailbox(tom);
      const [l, one, two] = [letter(), crypto.randomUUID(), crypto.randomUUID()];
      const save = (more: object) => tom.call('POST', `${box.at}/drafts`, { ...l, ...more });
      const first = (await save({ form: one, text: 'One' })).body.place;
      // The answer got lost on the way: still the same form
      const again = (await save({ form: one, text: 'One more' })).body.place;
      expect((await save({ form: two, known: first, text: 'Old' })).body.code).toBe('DRAFT_CHANGED');
      const second = (await save({ form: two, known: again, text: 'Two' })).body.place;
      const refused = await save({ form: one, known: again, text: 'One once more' });
      expect([refused.status, refused.body.code]).toEqual([409, 'DRAFT_CHANGED']);
      expect((await tom.call('POST', `${box.at}/send`, { ...l, form: one, known: again })).body.code).toBe('DRAFT_CHANGED');
      expect((await open(tom, box.at, second.uid, second.validity, { folder: 'Drafts' })).body.draft.text).toBe('Two');
      expect(await drafts(box)).toHaveLength(1);
      const drop = (more: object) => tom.call('POST', `${box.at}/discard`, { id: l.id, form: one, known: again, ...more });
      expect((await drop({})).body.code).toBe('DRAFT_CHANGED');
      expect((await drop({ form: two, known: null })).status).toBe(204);
      expect(await drafts(box)).toEqual([]);
      box.other.close();
    });

    it('keeps what another program has changed while a mail was waiting', async () => {
      const box = await mailbox(tom);
      const l = letter({ text: 'As sent', form: crypto.randomUUID() });
      await tom.call('POST', `${box.at}/send`, l);
      const [draft] = await drafts(box);
      await box.other.add('Drafts', draft!.slice(draft!.indexOf('Message-ID')).replace(/\)\s*$/, '').replace('As sent', 'Changed elsewhere'), '\\Draft');
      expect((await until(tom, l.id, gone)).state).toBe('sent');
      const left = await drafts(box);
      expect([left.length, left.join().includes('Changed elsewhere')]).toEqual([1, true]);
      box.other.close();
    }, 30_000);

    it('closes the notice of a mail without touching one that is on its way', async () => {
      const box = await mailbox(tom);
      const l = letter({ text: 'Goes out' });
      const answer = (await tom.call('POST', `${box.at}/send`, l)).body;
      expect((await tom.call('POST', `/sending/${l.id}/heard`)).status).toBe(204);
      const now = (await tom.call('GET', `/sending/${l.id}`)).body;
      expect([now.sending.state, now.place]).toEqual(['waiting', answer.place]);
      // Who asks a second time also hears where the draft is
      expect((await tom.call('POST', `${box.at}/send`, l)).body.place).toEqual(answer.place);
      await tom.call('DELETE', `/sending/${l.id}`);
      box.other.close();
    });

    it('sends also what is just being put together when it stops', async () => {
      const box = await mailbox(tom);
      const headers = { Cookie: tom.cookie, 'X-CSRF-Token': tom.csrf, 'Content-Type': 'application/json' };
      for (const wait of [5, 30, 60]) {
        const own = await startServices(server, { certificates: [imap.certificate, smtp.certificate] });
        const l = letter();
        const answer = fetch(`${own.url}/api/v1/mail${box.at}/send`, { method: 'POST', headers, body: JSON.stringify(l) }).then((r) => r.status, () => 0);
        await new Promise((r) => setTimeout(r, wait));
        await own.close();
        // Either the page hears that it did not work, or the mail has left
        expect([wait, smtp.mails.filter((m) => m.raw.includes(l.id)).length]).toEqual([wait, (await answer) === 200 ? 1 : 0]);
      }
      box.other.close();
    }, 30_000);

    it('sends what waits before it stops', async () => {
      const own = await startServices(server, { certificates: [imap.certificate, smtp.certificate] });
      const box = await mailbox(tom);
      const l = letter();
      const headers = { Cookie: tom.cookie, 'X-CSRF-Token': tom.csrf, 'Content-Type': 'application/json' };
      const answer = await fetch(`${own.url}/api/v1/mail${box.at}/send`, { method: 'POST', headers, body: JSON.stringify(l) });
      expect((await answer.json()).sending.state).toBe('waiting');
      const begun = Date.now();
      await own.close();
      expect(Date.now() - begun).toBeLessThan(6000);
      expect(smtp.mails.filter((m) => m.raw.includes(l.id))).toHaveLength(1);
      expect(await box.other.all('Sent')).toHaveLength(1);
      box.other.close();
    });
  });

  it('belongs to the person: gone with the account', async () => {
    const box = await mailbox(lena);
    box.other.close();
    const admin = await server.signIn('admin');
    await admin.agent.delete(`/api/v1/admin/users/${lena.id}`).set('X-CSRF-Token', admin.csrf).send({ files: 'delete', confirm: 'lena' }).expect(204);
    expect((await server.storage.pool.query('SELECT 1 FROM mailboxes WHERE user_id = $1', [lena.id])).rows).toEqual([]);
    expect((await lena.call('GET', '/accounts')).status).toBe(401);
  });

  it('keeps passwords and mails out of its log', () => {
    expect(services.log()).not.toMatch(/imap-only|Hello|anna@/);
  });
});
