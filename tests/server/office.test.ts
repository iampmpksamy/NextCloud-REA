import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServices, type TestServices } from '../helpers/services';
import { startServer, type TestServer } from '../helpers/test-server';

interface Reader {
  id: string;
  cookie: string;
  csrf: string;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = any;

/** Plays the office server: says what it can open, and the tests call back as it would. */
describe('Office', () => {
  let server: TestServer;
  let services: TestServices;
  let office: http.Server;
  let alive = true;
  let asked: http.IncomingMessage | null = null;
  let tom: Reader;
  let lena: Reader;

  const api = async (who: Reader, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const url = path.startsWith('/office') ? services.url : `http://127.0.0.1:${(server.app.getHttpServer().address() as AddressInfo).port}`;
    const raw = body instanceof Buffer;
    const answer = await fetch(`${url}/api/v1${path}`, {
      method,
      headers: { Cookie: who.cookie, 'X-CSRF-Token': who.csrf, 'X-Forwarded-For': '203.0.113.7', ...(body === undefined ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: raw ? new Uint8Array(body) : JSON.stringify(body) })
    });
    const text = await answer.text();
    return { status: answer.status, text, body: (answer.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null) as Body };
  };
  const upload = async (who: Reader, name: string, data: Buffer, parentId: string | null = null) => {
    const begun = (await api(who, 'POST', '/uploads', { parentId, name, size: data.length })).body;
    if (data.length) await api(who, 'PUT', `/uploads/${begun.id}?offset=0`, data);
    const done = await api(who, 'POST', `/uploads/${begun.id}/complete`, { sha256: crypto.createHash('sha256').update(data).digest('hex') });
    expect(done.status, done.text).toBe(200);
    return done.body;
  };
  const signIn = async (username: string): Promise<Reader> => {
    const res = await server.http().post('/api/v1/auth/login').send({ username, password: 'correct horse battery' }).expect(200);
    return { id: res.body.user.id, cookie: (res.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!, csrf: res.body.csrfToken };
  };
  /** As the office server calls */
  const wopi = async (file: string, token: string, method = 'GET', more = '', headers: Record<string, string> = {}, body?: Buffer) => {
    const answer = await fetch(`${services.url}/wopi/files/${file}${more}?access_token=${encodeURIComponent(token)}`, { method, headers, ...(body ? { body: new Uint8Array(body) } : {}) });
    const bytes = Buffer.from(await answer.arrayBuffer());
    return { status: answer.status, headers: answer.headers, bytes, body: (answer.headers.get('content-type')?.includes('json') ? JSON.parse(bytes.toString()) : null) as Body };
  };
  const lock = (file: string, token: string, what: string, name: string) => wopi(file, token, 'POST', '', { 'X-WOPI-Override': what, 'X-WOPI-Lock': name });
  const put = (file: string, token: string, name: string, data: Buffer, more: Record<string, string> = {}) => wopi(file, token, 'POST', '/contents', { 'X-WOPI-Override': 'PUT', 'X-WOPI-Lock': name, ...more }, data);
  const open = async (who: Reader, file: string) => (await api(who, 'POST', '/office/session', { file })).body;
  let n = 0;
  const document = (who = tom, data = Buffer.from('Version one')) => upload(who, `Plan ${++n}.docx`, data);

  beforeAll(async () => {
    office = http.createServer((req, res) => {
      if (!alive) return void res.writeHead(500).end();
      const action = (ext: string, name: string) => `<action ext="${ext}" name="${name}" urlsrc="http://127.0.0.1:1/browser/abc/cool.html?"/>`;
      res.end(req.url === '/hosting/discovery' ? `<wopi-discovery><app>${action('docx', 'edit')}${action('odt', 'edit')}${action('ppsx', 'view')}${action('png', 'edit')}</app></wopi-discovery>` : '');
    });
    office.on('upgrade', (req, socket) => {
      asked = req;
      socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Accept: yes\r\n\r\nhello ');
      socket.pipe(socket).on('error', () => undefined);
    });
    await new Promise<void>((r) => office.listen(0, '127.0.0.1', r));
    server = await startServer({ people: ['tom', 'lena'] });
    services = await startServices(server, { office: { url: `http://127.0.0.1:${(office.address() as AddressInfo).port}`, address: 'https://Office.example.com:443', checkMs: 300 } });
    [tom, lena] = [await signIn('tom'), await signIn('lena')];
  }, 60_000);
  afterAll(async () => {
    await services?.close();
    await server?.close();
    office?.close();
  });

  it('says what can be opened, and only to people who are signed in', async () => {
    expect((await api(tom, 'GET', '/office')).body).toEqual({ kinds: { docx: 'edit', odt: 'edit', ppsx: 'view' } });
    expect((await api({ ...tom, cookie: '' }, 'GET', '/office')).status).toBe(401);
    expect((await api({ ...tom, csrf: 'x' }, 'POST', '/office/session', { file: crypto.randomUUID() })).status).toBe(403);
    const picture = await upload(tom, 'a.png', Buffer.from('x'));
    expect((await api(tom, 'POST', '/office/session', { file: picture.id })).body.code).toBe('NO_EDITOR');
  });

  it('opens a file for one person, and nothing else with the same token', async () => {
    const file = await document();
    const opened = await open(tom, file.id);
    expect(opened.url).toBe(`https://office.example.com/browser/abc/cool.html?WOPISrc=${encodeURIComponent(`${services.url}/wopi/files/${file.id}`)}&lang=en`);
    // Neither the browser nor the office server can take the session out of it
    expect(JSON.stringify(opened) + Buffer.from(opened.token.split('.')[2], 'base64url').toString('latin1')).not.toContain(tom.cookie.split('=')[1]!.slice(0, 12));
    const info = await wopi(file.id, opened.token);
    expect(info.body).toMatchObject({ BaseFileName: file.name, Size: 11, UserId: tom.id, UserFriendlyName: expect.any(String), UserCanWrite: true, SupportsLocks: true, UserCanNotWriteRelative: true });
    expect((await wopi(file.id, opened.token, 'GET', '/contents')).bytes.toString()).toBe('Version one');
    const other = await document();
    expect((await wopi(other.id, opened.token)).status).toBe(401);
    expect((await wopi(other.id, opened.token, 'GET', '/contents')).status).toBe(401);
    for (const token of ['', 'x', opened.token.slice(0, -2), opened.token.replace(/^v1/, 'v2')]) expect((await wopi(file.id, token)).status).toBe(401);
    // Somebody who cannot reach the file gets no token
    expect((await api(lena, 'POST', '/office/session', { file: file.id })).status).toBe(404);
  });

  it('gives no token to a sync app', async () => {
    const file = await document();
    const code = (await server.http().post('/api/v1/devices/login').send({ name: 'Laptop', kind: 'linux' })).body;
    expect((await api(tom, 'POST', `/devices/login/${code.userCode}/approve`, {})).status).toBeLessThan(300);
    const { deviceToken } = (await server.http().post('/api/v1/devices/login/poll').send({ pollToken: code.pollToken })).body;
    const answer = await fetch(`${services.url}/api/v1/office/session`, { method: 'POST', headers: { Authorization: `Bearer ${deviceToken}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ file: file.id }) });
    expect([answer.status, (await answer.json()).code]).toEqual([403, 'BROWSER_ONLY']);
  });

  it('ends with the session of the person', async () => {
    const file = await document();
    const short = await signIn('tom');
    const { token } = await open(short, file.id);
    expect((await wopi(file.id, token)).status).toBe(200);
    await api(short, 'POST', '/auth/logout');
    expect((await wopi(file.id, token)).status).toBe(401);
    expect((await put(file.id, token, 'L', Buffer.from('late'))).status).toBe(401);
    expect((await api(tom, 'GET', `/files/${file.id}/versions`)).body.items).toHaveLength(1);
  });

  it('goes on while another account of the same browser is in front', async () => {
    const file = await document();
    const first = await signIn('tom');
    const { token } = await open(first, file.id);
    const added = await server.http().post('/api/v1/auth/login').set('Cookie', first.cookie).set('X-Add-Account', '1').send({ username: 'lena', password: 'correct horse battery' }).expect(200);
    const second: Reader = { id: added.body.user.id, cookie: (added.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!, csrf: added.body.csrfToken };
    expect((await api(first, 'GET', `/files/${file.id}`)).status).toBe(401);
    const saved = await put(file.id, token, 'L', Buffer.from('Still Tom'));
    expect(saved.status).toBe(200);
    expect((await api(tom, 'GET', `/files/${file.id}/details`)).body.changedBy.id).toBe(tom.id);
    expect((await api(second, 'POST', `/accounts/${tom.id}/activate`)).status).toBeLessThan(300);
    expect((await put(file.id, token, 'L', Buffer.from('And again'))).status).toBe(200);
  });

  it('opens no session with what it shows to the API, unless the key of the server has sealed it', async () => {
    const known = (await server.storage.pool.query('SELECT id FROM sessions WHERE user_id = $1 LIMIT 1', [tom.id])).rows[0].id as string;
    for (const sealed of [known, 'x', 'v1.a.b', (await open(tom, (await document()).id)).token]) {
      expect((await api({ ...tom, cookie: '' }, 'GET', '/files', undefined, { 'X-Office-Session': sealed })).status).toBe(401);
    }
  });

  /** The line of an editor, as nginx passes it on */
  const line = async (file: string, token: string) => {
    const query = new URLSearchParams({ WOPISrc: `${services.url}/wopi/files/${file}`, access_token: token, more: '1' });
    const req = http.request(`${services.url}/office-line?${query}`, { headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'k', Cookie: 'a=b' } });
    req.end();
    return new Promise<{ status: number; socket?: import('node:net').Socket; head?: string }>((resolve, reject) => {
      req.on('upgrade', (answer, socket, head) => resolve({ status: answer.statusCode!, socket, head: head.toString() }));
      req.on('response', (answer) => resolve({ status: answer.resume().statusCode! }));
      req.on('error', reject);
    });
  };

  it('cuts the line of an editor when the person may not be there any more', async () => {
    const file = await document();
    const other = await document();
    const share = (await api(tom, 'POST', '/shares', { kind: 'person', itemId: file.id, userId: lena.id, rights: 'edit' })).body;
    const [a, b] = [await open(tom, file.id), await open(lena, file.id)];
    expect((await line(other.id, a.token)).status).toBe(401);
    expect((await line(file.id, 'x')).status).toBe(401);
    const [here, there] = [await line(file.id, a.token), await line(file.id, b.token)];
    expect([here.status, there.status]).toEqual([101, 101]);
    expect(asked!.url).toContain('more=1');
    expect(asked!.headers.cookie).toBeUndefined();
    let heard = here.head ?? '';
    here.socket!.on('data', (d: Buffer) => (heard += d.toString()));
    here.socket!.write('and back');
    await expect.poll(() => heard).toBe('hello and back');
    const closed = new Promise<void>((r) => there.socket!.resume().on('close', () => r()).on('error', () => r()));
    // Only looking from now on: the editor has to ask again what is allowed
    expect((await api(tom, 'PATCH', `/shares/${share.id}`, { rights: 'view' })).status).toBe(200);
    await closed;
    const looking = await line(file.id, b.token);
    const gone = new Promise<void>((r) => looking.socket!.resume().on('close', () => r()).on('error', () => r()));
    await api(tom, 'DELETE', `/shares/${share.id}`);
    await gone;
    expect((await line(file.id, b.token)).status).toBe(401);
    here.socket!.write('!');
    await expect.poll(() => heard).toBe('hello and back!');
    here.socket!.destroy();
  });

  it('opens so many documents at once for one person, and not without end', async () => {
    const file = await document();
    const { token } = await open(tom, file.id);
    const lines = await Promise.all(Array.from({ length: 32 }, () => line(file.id, token)));
    expect(lines.filter((l) => l.status === 101)).toHaveLength(30);
    expect(lines.filter((l) => l.status === 429)).toHaveLength(2);
    for (const l of lines) l.socket?.destroy();
    await expect.poll(async () => {
      const one = await line(file.id, token);
      one.socket?.destroy();
      return one.status;
    }).toBe(101);
  });

  it('lets people edit together under one lock that nobody else gets around', async () => {
    const file = await document();
    await api(tom, 'POST', '/shares', { kind: 'person', itemId: file.id, userId: lena.id, rights: 'edit' });
    const [a, b] = [await open(tom, file.id), await open(lena, file.id)];
    expect((await lock(file.id, a.token, 'LOCK', 'lock-1')).status).toBe(200);
    expect((await lock(file.id, b.token, 'REFRESH_LOCK', 'lock-1')).status).toBe(200);
    const shown = (await api(tom, 'GET', `/files/${file.id}`)).body.lock;
    expect(shown).toMatchObject({ with: 'Office', mine: false });
    expect(JSON.stringify(shown)).not.toContain('lock-1');
    // Both store under it, and it goes on after the one who began has left
    const first = await put(file.id, a.token, 'lock-1', Buffer.from('From Tom'));
    expect(first.status).toBe(200);
    const second = await put(file.id, b.token, 'lock-1', Buffer.from('From Lena'), { 'X-COOL-WOPI-Timestamp': first.body.LastModifiedTime });
    expect(second.status).toBe(200);
    expect((await wopi(file.id, a.token, 'GET', '/contents')).bytes.toString()).toBe('From Lena');
    // Not from the browser, and not with another lock
    const now = (await api(tom, 'GET', `/files/${file.id}`)).body;
    expect((await api(tom, 'POST', '/uploads', { fileId: file.id, parentId: null, name: file.name, size: 1, replaces: now.versionId })).body.code).toBe('FILE_LOCKED');
    const refused = await put(file.id, a.token, 'lock-2', Buffer.from('x'));
    expect([refused.status, refused.headers.get('x-wopi-lock')]).toEqual([409, '']);
    expect((await lock(file.id, a.token, 'LOCK', 'lock-2')).status).toBe(409);
    expect((await lock(file.id, a.token, 'UNLOCK', 'lock-2')).status).toBe(409);
    expect((await lock(file.id, b.token, 'UNLOCK', 'lock-1')).status).toBe(200);
    expect((await api(tom, 'GET', `/files/${file.id}`)).body.lock).toBeUndefined();
  });

  it('does not change what was shared for viewing only', async () => {
    const file = await document();
    await api(tom, 'POST', '/shares', { kind: 'person', itemId: file.id, userId: lena.id, rights: 'view' });
    const { token } = await open(lena, file.id);
    expect((await wopi(file.id, token)).body.UserCanWrite).toBe(false);
    expect((await lock(file.id, token, 'LOCK', 'L')).status).toBe(404);
    expect((await put(file.id, token, 'L', Buffer.from('x'))).status).toBe(404);
    expect((await wopi(file.id, token, 'GET', '/contents')).bytes.toString()).toBe('Version one');
  });

  it('says when the file was changed meanwhile, and keeps every version', async () => {
    const file = await document();
    const { token } = await open(tom, file.id);
    const seen = (await wopi(file.id, token)).body.LastModifiedTime;
    await new Promise((r) => setTimeout(r, 5));
    expect((await put(file.id, token, '', Buffer.from('Another program'))).status).toBe(200);
    const late = await put(file.id, token, '', Buffer.from('Old editor'), { 'X-COOL-WOPI-Timestamp': seen });
    expect([late.status, late.body]).toEqual([409, { COOLStatusCode: 1010 }]);
    // The person chose to write over it
    expect((await put(file.id, token, '', Buffer.from('Old editor'))).status).toBe(200);
    expect((await api(tom, 'GET', `/files/${file.id}/versions`)).body.items).toHaveLength(3);
  });

  it('stores large documents in pieces, and nothing of one that breaks off', async () => {
    const data = crypto.randomBytes(20 << 20);
    const file = await document(tom, Buffer.alloc(0));
    const { token } = await open(tom, file.id);
    expect((await put(file.id, token, '', data)).status).toBe(200);
    expect((await wopi(file.id, token, 'GET', '/contents')).bytes.equals(data)).toBe(true);
    const url = new URL(`${services.url}/wopi/files/${file.id}/contents?access_token=${encodeURIComponent(token)}`);
    await new Promise<void>((resolve) => {
      const req = http.request(url, { method: 'POST', headers: { 'X-WOPI-Override': 'PUT', 'Content-Length': 20 << 20 } });
      req.on('error', () => resolve());
      req.write(data.subarray(0, 10 << 20), () => setTimeout(() => req.destroy(), 300));
    });
    await expect.poll(async () => (await server.storage.pool.query('SELECT COUNT(*)::int AS n FROM uploads WHERE result IS NULL')).rows[0].n).toBe(0);
    expect((await api(tom, 'GET', `/files/${file.id}`)).body.size).toBe(data.length);
  });

  it('says so when the office server is away, and when there is none', async () => {
    const file = await document();
    const own = await startServices(server, { office: { url: `http://127.0.0.1:${(office.address() as AddressInfo).port}`, address: 'https://office.example.com' } });
    const without = await startServices(server);
    const ask = (url: string, path: string, body?: object) => fetch(`${url}/api/v1/office${path}`, { headers: { Cookie: tom.cookie, 'X-CSRF-Token': tom.csrf, 'Content-Type': 'application/json' }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) }).then(async (r) => ({ status: r.status, body: (await r.json()) as Body }));
    alive = false;
    expect((await ask(own.url, '')).body.code).toBe('OFFICE_UNREACHABLE');
    expect((await ask(own.url, '/session', { file: file.id })).status).toBe(502);
    alive = true;
    expect((await ask(own.url, '')).status).toBe(200);
    expect((await ask(without.url, '')).body).toEqual({ kinds: {} });
    expect((await ask(without.url, '/session', { file: file.id })).body.code).toBe('NO_OFFICE');
    await own.close();
    await without.close();
  });
});
