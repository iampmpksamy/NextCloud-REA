import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileItem, FolderListing, NewAppPassword } from '@dainas/shared-types';
import { deviceToken } from '../helpers/device';
import { call, names, put, sha, text } from '../helpers/machine';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';

interface Answer {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}
const LOCK = '<?xml version="1.0"?><D:lockinfo xmlns:D="DAV:"><D:lockscope><D:exclusive/></D:lockscope><D:locktype><D:write/></D:locktype><D:owner><D:href>office</D:href></D:owner></D:lockinfo>';

describe('Files for other programs over WebDAV', () => {
  let server: TestServer;
  let tom: Person;
  let lena: Person;
  let port: number;
  const keys: Record<string, string> = {};
  const dav = (who: string | null, method: string, path: string, { body = '', ...headers }: { body?: string | null; [header: string]: unknown } = {}): Promise<Answer> =>
    new Promise((resolve, reject) => {
      const auth = who ? { Authorization: `Basic ${Buffer.from(`${who}:${keys[who] ?? ''}`).toString('base64')}` } : {};
      const length = body === null ? {} : { 'Content-Length': Buffer.byteLength(body) };
      const req = http.request({ port, method, path: encodeURI(path), headers: { ...auth, ...length, ...(headers as http.OutgoingHttpHeaders) } }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (d: Buffer) => parts.push(d));
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts).toString() }));
      });
      req.on('error', reject);
      req.end(body ?? 'x');
    });
  const status = async (...a: Parameters<typeof dav>) => (await dav(...a)).status;
  const hrefs = (a: Answer) => [...a.body.matchAll(/<d:response><d:href>([^<]*)/g)].map((m) => decodeURIComponent(m[1]!)).sort();
  const password = async (p: Person, name: string) => (await call(p, 'post', '/account/app-passwords', { name }).expect(201)).body as NewAppPassword;
  const items = async (p: Person, query = '') => ((await call(p, 'get', `/files${query}`).expect(200)).body as FolderListing).items;
  const to = (path: string) => ({ Destination: `http://localhost:${port}${encodeURI(path)}` });
  const signIn = async () => {
    [tom, lena] = [await server.signIn('tom'), await server.signIn('lena')];
  };

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    await server.app.listen(0, '127.0.0.1');
    port = (server.app.getHttpServer().address() as AddressInfo).port;
    await signIn();
    keys['tom'] = (await password(tom, 'Explorer')).password;
    keys['lena'] = (await password(lena, 'Finder')).password;
  });
  afterAll(() => server.close());

  describe('App passwords', () => {
    it('open WebDAV and nothing else, and the password of the account does not', async () => {
      expect(await dav('tom', 'PROPFIND', '/dav/files/', { Depth: '0' })).toMatchObject({ status: 207 });
      const without = await dav(null, 'PROPFIND', '/dav/files/', { Depth: '0' });
      expect([without.status, without.headers['www-authenticate']]).toEqual([401, 'Basic realm="6DAiNAS Cloud", charset="UTF-8"']);
      keys['wrong'] = keys['tom']!;
      for (const [who, key] of [['tom', PASSWORD], ['tom', keys['lena']!], ['lena', keys['tom']!], ['nobody', keys['tom']!], ['tom', '']]) {
        const Authorization = `Basic ${Buffer.from(`${who}:${key}`).toString('base64')}`;
        expect(await status(null, 'PROPFIND', '/dav/files/', { Depth: '0', Authorization })).toBe(401);
      }
      await server.http().post('/api/v1/auth/login').send({ username: 'tom', password: keys['tom'] }).expect(401);
      const Authorization = `Basic ${Buffer.from(`tom:${keys['tom']}`).toString('base64')}`;
      await server.http().get('/api/v1/files').set('Authorization', Authorization).expect(401);
      // A cookie opens the API, and not this
      expect((await tom.agent.get('/dav/files/')).status).toBe(401);
    });

    it('are shown once, kept only as a hash, and listed without their secret', async () => {
      const made = await password(tom, 'Old scanner');
      const { rows } = await server.storage.pool.query('SELECT row_to_json(a)::text AS row FROM app_passwords a');
      expect(rows.length).toBeGreaterThan(2);
      for (const { row } of rows) expect(row).not.toContain(made.password);
      const { body } = await call(tom, 'get', '/account/app-passwords').expect(200);
      expect(body.items.map((i: { name: string }) => i.name)).toEqual(['Old scanner', 'Explorer']);
      expect(body.items[1].lastUsedAt).toBeTruthy();
      expect(JSON.stringify(body)).not.toMatch(/password/i);
      expect((await call(lena, 'get', '/account/app-passwords').expect(200)).body.items).toHaveLength(1);

      await call(lena, 'delete', `/account/app-passwords/${made.id}`).expect(404);
      keys['scanner'] = made.password;
      const Authorization = `Basic ${Buffer.from(`TOM:${made.password.toLowerCase().replace(/-/g, ' ')}`).toString('base64')}`;
      expect(await status(null, 'PROPFIND', '/dav/files/', { Depth: '0', Authorization })).toBe(207);
      await call(tom, 'delete', `/account/app-passwords/${made.id}`).expect(204);
      expect(await status(null, 'PROPFIND', '/dav/files/', { Depth: '0', Authorization })).toBe(401);
      const audit = await server.storage.pool.query("SELECT action FROM audit_events WHERE action LIKE 'account.app_password%' ORDER BY id");
      expect(audit.rows.map((r) => r.action).slice(-2)).toEqual(['account.app_password_added', 'account.app_password_removed']);
    });

    it('need a recent sign-in, and end with the account', async () => {
      await server.storage.pool.query("UPDATE sessions SET confirmed_at = NOW() - INTERVAL '1 day' WHERE user_id = $1", [lena.id]);
      expect((await call(lena, 'post', '/account/app-passwords', { name: 'late' })).status).toBe(403);
      lena = await server.signIn('lena');
      await server.storage.pool.query('UPDATE users SET disabled_at = NOW() WHERE id = $1', [lena.id]);
      expect(await status('lena', 'PROPFIND', '/dav/files/', { Depth: '0' })).toBe(401);
      await server.storage.pool.query('UPDATE users SET disabled_at = NULL WHERE id = $1', [lena.id]);
      expect(await status('lena', 'PROPFIND', '/dav/files/', { Depth: '0' })).toBe(207);
    });

    it('stay when somebody changes the own password, unless asked to go', async () => {
      const used = await password(lena, 'Notes');
      const count = async () => (await call(lena, 'get', '/account/app-passwords').expect(200)).body.items.length;
      await call(lena, 'post', '/account/password', { current: PASSWORD, next: 'another fine password' }).expect((r) => expect(r.status).toBeLessThan(300));
      lena = await server.signIn('lena', 'another fine password');
      expect(await count()).toBe(2);
      await call(lena, 'post', '/account/password', { current: 'another fine password', next: PASSWORD, removeAppPasswords: true }).expect((r) => expect(r.status).toBeLessThan(300));
      lena = await server.signIn('lena');
      expect(await count()).toBe(0);
      expect(used.password).toMatch(/^[A-Z0-9-]+$/);
      keys['lena'] = (await password(lena, 'Finder')).password;
    });
  });

  it('answers what it can without a password, and refuses pages of others', async () => {
    const options = await dav(null, 'OPTIONS', '/dav/files/');
    expect([options.status, options.headers['dav'], options.headers['ms-author-via']]).toEqual([200, '1, 2', 'DAV']);
    expect(await status('tom', 'PROPFIND', '/dav/files/', { Depth: '0', Origin: 'https://evil.example' })).toBe(403);
    expect(await status('tom', 'DELETE', '/dav/files/My files/x', { 'Sec-Fetch-Site': 'cross-site' })).toBe(403);
    for (const path of ['/dav/files/My files/%2e%2e/x', '/dav/files/My files/a%2Fb', '/dav/files/My files/%ff', '/dav/files/My files/a%00b']) {
      const { status: s } = await new Promise<Answer>((resolve, reject) => {
        http.request({ port, method: 'PROPFIND', path: path.replace(/ /g, '%20'), headers: { Depth: '0', Authorization: `Basic ${Buffer.from(`tom:${keys['tom']}`).toString('base64')}` } }, (res) => {
          res.resume();
          res.on('end', () => resolve({ status: res.statusCode!, headers: {}, body: '' }));
        }).on('error', reject).end();
      });
      expect(s).toBe(400);
    }
    expect(await status('tom', 'PROPFIND', '/dav/files/', { Depth: 'infinity' })).toBe(403);
    // This password opens files, and no calendars
    expect(await status('tom', 'PROPFIND', '/dav/calendars/', { Depth: '0' })).toBe(403);
    expect(await status('tom', 'PROPFIND', '/dav/other/', { Depth: '0' })).toBe(404);
    expect(await status('tom', 'PATCH', '/dav/files/')).toBe(405);
  });

  it('refuses XML that is broken or names other documents', async () => {
    const evil = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]><propfind xmlns="DAV:"><prop><displayname>&a;</displayname></prop></propfind>';
    for (const body of [evil, '<!DOCTYPE propfind SYSTEM "http://127.0.0.1/x.dtd"><propfind xmlns="DAV:"><allprop/></propfind>', '<propfind xmlns="DAV:">', '<x/>', `<propfind xmlns="DAV:">${'<a>'.repeat(60)}${'</a>'.repeat(60)}</propfind>`]) {
      expect(await status('tom', 'PROPFIND', '/dav/files/', { Depth: '0', body })).toBe(400);
    }
    expect(await status('tom', 'PROPFIND', '/dav/files/', { Depth: '0', body: `<propfind xmlns="DAV:">${' '.repeat(300_000)}</propfind>` })).toBe(413);
  });

  it('writes, reads, lists and replaces files, and keeps the older version', async () => {
    expect(await status('tom', 'MKCOL', '/dav/files/My files/Häuser & Gärten')).toBe(201);
    expect(await status('tom', 'MKCOL', '/dav/files/My files/Häuser & Gärten')).toBe(405);
    expect(await status('tom', 'MKCOL', '/dav/files/My files/missing/x')).toBe(409);
    const path = '/dav/files/My files/Häuser & Gärten/plan <1>.json';
    const first = await dav('tom', 'PUT', path, { body: '{"a":1}' });
    expect([first.status, first.headers['etag']]).toEqual([201, `"${sha(Buffer.from('{"a":1}'))}"`]);
    expect(await status('tom', 'PUT', path, { body: '{"a":2}' })).toBe(204);
    expect((await dav('tom', 'GET', path)).body).toBe('{"a":2}');
    expect(await dav('tom', 'GET', path, { Range: 'bytes=1-3' })).toMatchObject({ status: 206, body: '"a"' });
    expect(await dav('tom', 'HEAD', path)).toMatchObject({ status: 200, body: '', headers: { 'content-length': '7' } });
    const listed = await dav('tom', 'PROPFIND', '/dav/files/My files/Häuser & Gärten', { Depth: '1' });
    expect(hrefs(listed)).toEqual(['/dav/files/My files/Häuser & Gärten/', path]);
    expect(listed.body).toContain('<d:getcontentlength>7</d:getcontentlength>');
    expect(listed.body).toContain('plan &lt;1&gt;.json');
    // macOS writes the signs of a name apart
    expect(await status('tom', 'PROPFIND', '/dav/files/My files/häuser & gärten'.normalize('NFD'), { Depth: '0' })).toBe(207);
    const [folder] = (await items(tom)).filter((i) => i.name.startsWith('Häuser'));
    const [file] = await items(tom, `?folder=${folder!.id}`);
    expect((await call(tom, 'get', `/files/${file!.id}/versions`).expect(200)).body.items).toHaveLength(2);
  });

  it('refuses what would lose something that the program has not seen', async () => {
    const path = '/dav/files/My files/guarded.txt';
    const { headers } = await dav('tom', 'PUT', path, { body: 'one' });
    expect(await status('tom', 'PUT', path, { body: 'two', 'If-None-Match': '*' })).toBe(412);
    expect(await status('tom', 'PUT', path, { body: 'two', 'If-Match': '"other"' })).toBe(412);
    expect(await status('tom', 'PUT', path, { body: 'two', If: '(["other"])' })).toBe(412);
    expect(await status('tom', 'PUT', path, { body: 'two', 'If-Match': String(headers['etag']) })).toBe(204);
    expect(await status('tom', 'PUT', '/dav/files/My files/new.txt', { body: 'x', 'If-Match': '*' })).toBe(412);
    expect(await status('tom', 'PUT', path, { body: 'part', 'Content-Range': 'bytes 0-3/9' })).toBe(400);
    expect(await status('tom', 'PUT', path, { body: null, 'Transfer-Encoding': 'chunked' })).toBe(411);
    expect(await status('tom', 'PUT', '/dav/files/My files', { body: 'x' })).toBe(405);
    expect(await status('tom', 'PUT', '/dav/files/new workspace', { body: 'x' })).toBe(409);
    expect(await status('tom', 'PUT', '/dav/files/My files/a\\b.txt', { body: 'x' })).toBe(400);
    expect((await dav('tom', 'GET', path)).body).toBe('two');
  });

  it('keeps nothing of a file that was cut off', async () => {
    await new Promise<void>((resolve) => {
      const req = http.request({ port, method: 'PUT', path: '/dav/files/My%20files/cut.bin', headers: { 'Content-Length': 5_000_000, Authorization: `Basic ${Buffer.from(`tom:${keys['tom']}`).toString('base64')}` } });
      req.on('error', () => resolve());
      req.write(Buffer.alloc(100_000));
      setTimeout(() => req.destroy(new Error('gone')), 300);
    });
    await expect.poll(async () => (await server.storage.pool.query('SELECT COUNT(*)::int AS n FROM uploads WHERE result IS NULL')).rows[0].n).toBe(0);
    expect(await names(tom)).not.toContain('cut.bin');
  });

  it('keeps nothing either when the program goes away at once', async () => {
    for (const size of [3, 1_000_000_000]) {
      await Promise.all([0, 0, 1, 2, 3, 5, 8, 12].map((ms, n) => new Promise<void>((resolve) => {
        const req = http.request({ port, method: 'PUT', path: `/dav/files/My%20files/gone-${size}-${n}.bin`, headers: { 'Content-Length': size, Authorization: `Basic ${Buffer.from(`tom:${keys['tom']}`).toString('base64')}` } });
        req.on('error', () => resolve());
        req.on('response', (r) => r.resume());
        req.on('close', () => resolve());
        req.flushHeaders();
        if (size === 3) req.write('abc');
        setTimeout(() => req.destroy(), ms);
      })));
    }
    await expect.poll(async () => (await server.storage.pool.query('SELECT COUNT(*)::int AS n FROM uploads WHERE result IS NULL')).rows[0].n).toBe(0);
    expect((await names(tom)).filter((n) => n.startsWith('gone-1'))).toEqual([]);
  });

  it('answers no question that would make an endless answer', async () => {
    const ask = (inside: string) => `<propfind xmlns="DAV:"><prop>${inside}</prop></propfind>`;
    expect(await status('tom', 'PROPFIND', '/dav/files/', { Depth: '0', body: ask('<displayname/>'.repeat(101)) })).toBe(413);
    expect(await status('tom', 'PROPFIND', '/dav/files/', { Depth: '0', body: ask(`<x xmlns="${'n'.repeat(9000)}"/>`) })).toBe(413);
    expect(await status('tom', 'PROPFIND', '/dav/files/', { Depth: '0', body: ask('<displayname/><x xmlns="urn:a"/>') })).toBe(207);
  });

  it('replaces a file by another one without losing its shares and versions', async () => {
    const at = '/dav/files/My files';
    await dav('tom', 'PUT', `${at}/report.txt`, { body: 'old' });
    const report = (await items(tom)).find((i) => i.name === 'report.txt')!;
    await call(tom, 'post', '/shares', { kind: 'person', itemId: report.id, userId: lena.id, rights: 'view' }).expect(201);
    // As programs save: a new file, which then gets the name of the old one
    await dav('tom', 'PUT', `${at}/report.tmp`, { body: 'new' });
    expect(await status('tom', 'MOVE', `${at}/report.tmp`, to(`${at}/report.txt`))).toBe(204);
    expect(await text(lena, report.id)).toBe('new');
    expect((await names(tom)).filter((n) => n.startsWith('report'))).toEqual(['report.txt']);
    expect((await call(tom, 'get', `/files/${report.id}/versions`).expect(200)).body.items.map((v: { current: boolean }) => v.current)).toEqual([true, false]);
    expect((await dav('tom', 'PROPFIND', `${at}/report.txt`, { Depth: '0' })).body).toContain('text/plain');
    await dav('tom', 'PUT', `${at}/other.txt`, { body: 'copied' });
    expect(await status('tom', 'COPY', `${at}/other.txt`, to(`${at}/report.txt`))).toBe(204);
    expect([await text(lena, report.id), (await dav('tom', 'GET', `${at}/other.txt`)).body]).toEqual(['copied', 'copied']);
    const held = String((await dav('tom', 'LOCK', `${at}/report.txt`, { body: LOCK })).headers['lock-token']);
    expect(await status('tom', 'MOVE', `${at}/other.txt`, to(`${at}/report.txt`))).toBe(423);
    expect(await status('tom', 'UNLOCK', `${at}/report.txt`, { 'Lock-Token': held })).toBe(204);
    expect(await status('tom', 'DELETE', `${at}/report.txt`)).toBe(204);
  });

  it('moves and deletes only the state that a program names', async () => {
    const path = '/dav/files/My files/known.txt';
    const old = String((await dav('tom', 'PUT', path, { body: 'one' })).headers['etag']);
    const now = String((await dav('tom', 'PUT', path, { body: 'two' })).headers['etag']);
    expect(await status('tom', 'DELETE', path, { 'If-Match': old })).toBe(412);
    expect(await status('tom', 'MOVE', path, { ...to('/dav/files/My files/known2.txt'), 'If-Match': old })).toBe(412);
    expect(await status('tom', 'PUT', path, { body: 'three', 'If-Unmodified-Since': 'Tue, 05 Mar 2024 10:11:12 GMT' })).toBe(412);
    expect(await status('tom', 'DELETE', path, { 'If-Match': now })).toBe(204);
  });

  it('copies a folder without its contents only where nothing is lost', async () => {
    const at = '/dav/files/My files/shallow';
    for (const p of ['', '/in', '/to']) await dav('tom', 'MKCOL', at + p);
    await dav('tom', 'PUT', `${at}/k.txt`, { body: 'keep' });
    expect(await status('tom', 'COPY', `${at}/in`, { ...to(at), Depth: '0' })).toBe(409);
    expect((await dav('tom', 'GET', `${at}/k.txt`)).body).toBe('keep');
    expect(await status('tom', 'COPY', `${at}/in`, { ...to(`${at}/to`), Depth: '0' })).toBe(204);
  });

  it('takes no file with a password that was removed meanwhile', async () => {
    const made = await password(tom, 'Lost laptop');
    const answer = await new Promise<number>((resolve, reject) => {
      const req = http.request({ port, method: 'PUT', path: '/dav/files/My%20files/too-late.txt', headers: { 'Content-Length': 4, Authorization: `Basic ${Buffer.from(`tom:${made.password}`).toString('base64')}` } }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      });
      req.on('error', reject);
      req.write('ab');
      setTimeout(() => void call(tom, 'delete', `/account/app-passwords/${made.id}`).expect(204).then(() => req.end('cd'), reject), 200);
    });
    expect(answer).toBe(401);
    expect(await names(tom)).not.toContain('too-late.txt');
  });

  it('moves, renames, copies and deletes, with the trash behind it', async () => {
    const at = '/dav/files/My files/moving';
    for (const p of ['', '/a', '/b']) await dav('tom', 'MKCOL', at + p);
    await dav('tom', 'PUT', `${at}/a/note.txt`, { body: 'words' });
    expect(await status('tom', 'MOVE', `${at}/a/note.txt`, to(`${at}/b/renamed.md`))).toBe(201);
    expect(await status('tom', 'PROPFIND', `${at}/a/note.txt`, { Depth: '0' })).toBe(404);
    const type = await dav('tom', 'PROPFIND', `${at}/b/renamed.md`, { Depth: '0' });
    expect(type.body).toContain('text/markdown');
    expect(await status('tom', 'COPY', `${at}/b/renamed.md`, to(`${at}/a/copy.csv`))).toBe(201);
    expect((await dav('tom', 'PROPFIND', `${at}/a/copy.csv`, { Depth: '0' })).body).toContain('text/csv');
    expect(await status('tom', 'COPY', `${at}/b/renamed.md`, { ...to(`${at}/a/copy.csv`), Overwrite: 'F' })).toBe(412);
    expect(await status('tom', 'COPY', `${at}/b/renamed.md`, to(`${at}/a/copy.csv`))).toBe(204);
    expect(await status('tom', 'MOVE', `${at}/b`, to(`${at}/b/inside`))).toBe(403);
    expect(await status('tom', 'COPY', `${at}/b`, to(`${at}/missing/x`))).toBe(409);
    expect(await status('tom', 'MOVE', `${at}/b`, to(`${at}/c`))).toBe(201);
    expect((await dav('tom', 'GET', `${at}/c/renamed.md`)).body).toBe('words');
    // Only another case of the name
    expect(await status('tom', 'MOVE', `${at}/c`, to(`${at}/C`))).toBe(201);
    expect(hrefs(await dav('tom', 'PROPFIND', at, { Depth: '1' }))).toEqual([`${at}/`, `${at}/C/`, `${at}/a/`]);
    expect(await status('tom', 'MOVE', `${at}/C`, { Destination: 'https://other.example/dav/files/My%20files/x' })).toBe(502);
    for (const p of ['/dav/files', '/dav/files/My files', '/dav/files/Shared with me']) expect(await status('tom', 'DELETE', p)).toBe(403);
    expect(await status('tom', 'DELETE', at)).toBe(204);
    expect((await call(tom, 'get', '/trash').expect(200)).body.items.map((i: { name: string }) => i.name)).toContain('moving');
  });

  it('takes the time that Windows sets, and says that it keeps nothing else', async () => {
    const path = '/dav/files/My files/dated.txt';
    await dav('tom', 'PUT', path, { body: 'x' });
    const change = (inside: string) => `<d:propertyupdate xmlns:d="DAV:" xmlns:z="urn:schemas-microsoft-com:"><d:set><d:prop>${inside}</d:prop></d:set></d:propertyupdate>`;
    const good = await dav('tom', 'PROPPATCH', path, { body: change('<z:Win32LastModifiedTime>Tue, 05 Mar 2024 10:11:12 GMT</z:Win32LastModifiedTime><z:Win32FileAttributes>00000020</z:Win32FileAttributes>') });
    expect(good.body).toContain('200 OK');
    expect((await dav('tom', 'PROPFIND', path, { Depth: '0' })).body).toContain('Tue, 05 Mar 2024 10:11:12 GMT');
    const bad = await dav('tom', 'PROPPATCH', path, { body: change('<z:Win32FileAttributes>0</z:Win32FileAttributes><x:mine xmlns:x="urn:x">1</x:mine>') });
    expect(bad.body).toMatch(/<mine xmlns="urn:x"\/>.*403 Forbidden.*424 Failed Dependency/);
  });

  describe('keeps two people apart', () => {
    let shared: { id: string };
    let hidden: { id: string };
    beforeAll(async () => {
      const folder = async (name: string, parentId: string | null = null) => (await call(tom, 'post', '/files/folders', { parentId, name }).expect(201)).body as FileItem;
      const above = await folder('tom only');
      shared = await folder('for lena', above.id);
      hidden = await put(tom, 'hidden.txt', 'secret', { parentId: above.id });
      await put(tom, 'seen.txt', 'open', { parentId: shared.id });
    });

    it('and shows only what was shared', async () => {
      expect(await status('lena', 'PROPFIND', '/dav/files/My files/tom only', { Depth: '0' })).toBe(404);
      expect(hrefs(await dav('lena', 'PROPFIND', '/dav/files/Shared with me', { Depth: '1' }))).toEqual(['/dav/files/Shared with me/']);
      const { id } = (await call(tom, 'post', '/shares', { kind: 'person', itemId: shared.id, userId: lena.id, rights: 'view' }).expect(201)).body;
      expect(hrefs(await dav('lena', 'PROPFIND', '/dav/files/Shared with me', { Depth: '1' }))).toEqual(['/dav/files/Shared with me/', '/dav/files/Shared with me/for lena/']);
      const at = '/dav/files/Shared with me/for lena';
      expect((await dav('lena', 'GET', `${at}/seen.txt`)).body).toBe('open');
      for (const [method, path, more] of [
        ['PUT', `${at}/seen.txt`, { body: 'changed' }], ['PUT', `${at}/new.txt`, { body: 'new' }], ['MKCOL', `${at}/x`, {}], ['DELETE', `${at}/seen.txt`, {}],
        ['MOVE', `${at}/seen.txt`, to(`${at}/y`)], ['LOCK', `${at}/seen.txt`, { body: LOCK }], ['DELETE', at, {}]
      ] as const) expect([method, await status('lena', method, path, more)]).toEqual([method, 403]);

      await call(tom, 'patch', `/shares/${id}`, { rights: 'edit' }).expect(200);
      expect(await status('lena', 'PUT', `${at}/seen.txt`, { body: 'changed' })).toBe(204);
      expect(await status('lena', 'MOVE', `${at}/seen.txt`, to('/dav/files/My files/taken.txt'))).toBe(403);
      expect(await status('lena', 'COPY', `${at}/seen.txt`, to('/dav/files/My files/taken.txt'))).toBe(201);
      expect(await names(lena)).toContain('taken.txt');
      expect((await dav('lena', 'PROPFIND', at, { Depth: '1' })).body).not.toMatch(/tom only|quota/);
      await call(tom, 'delete', `/shares/${id}`).expect(204);
      expect(await status('lena', 'GET', `${at}/seen.txt`)).toBe(404);
      expect(hidden.id).toBeTruthy();
    });

    it('and gives the role in a workspace its meaning', async () => {
      const make = async (name: string) => String((await call(tom, 'post', '/workspaces', { name, kind: 'family' }).expect(201)).body.id);
      const [one, two] = [await make('Office / Home'), await make('My files')];
      await dav('tom', 'PUT', '/dav/files/Office - Home/all.txt', { body: 'for all' });
      expect(hrefs(await dav('tom', 'PROPFIND', '/dav/files', { Depth: '1' }))).toEqual(['/dav/files/', `/dav/files/My files (${two.slice(0, 4)})/`, '/dav/files/My files/', '/dav/files/Office - Home/', '/dav/files/Shared with me/']);
      // Somebody else cannot slip a workspace of the same name under the address that a program uses
      expect(await status('lena', 'PROPFIND', '/dav/files/Office - Home', { Depth: '0' })).toBe(404);
      const theirs = String((await call(lena, 'post', '/workspaces', { name: 'office / home', kind: 'family' }).expect(201)).body.id);
      await server.storage.pool.query("INSERT INTO memberships (space_id, user_id, role) VALUES ($1, $2, 'member')", [theirs, tom.id]);
      expect(await status('tom', 'PUT', '/dav/files/Office - Home/all.txt', { body: 'where?' })).toBe(409);
      expect((await dav('tom', 'GET', `/dav/files/Office - Home (${one.slice(0, 4)})/all.txt`)).body).toBe('for all');
      await call(lena, 'delete', `/workspaces/${theirs}/members/${tom.id}`).expect(204);
      expect(await items(tom, `?space=${one}`)).toHaveLength(1);
    });
  });

  describe('Locks', () => {
    const path = '/dav/files/My files/contract.odt';
    let file: FileItem;
    let token: string;
    beforeAll(async () => {
      await dav('tom', 'PUT', path, { body: 'draft' });
      file = (await items(tom)).find((i) => i.name === 'contract.odt')!;
      const locked = await dav('tom', 'LOCK', path, { body: LOCK, Timeout: 'Infinite, Second-4100000000' });
      expect(locked.status).toBe(200);
      token = String(locked.headers['lock-token']).slice(1, -1);
      expect(token).toMatch(/^opaquelocktoken:[0-9a-f-]{36}$/);
      expect(locked.body).toMatch(/<d:timeout>Second-(1800|1799)</);
      expect(locked.body).toContain('<d:owner><d:href>office</d:href></d:owner>');
    });

    it('let only the program with the token write, and everybody read', async () => {
      expect(await status('tom', 'PUT', path, { body: 'no token' })).toBe(423);
      const refused = await call(tom, 'delete', `/files/${file.id}`);
      expect(refused.body).toMatchObject({ code: 'FILE_LOCKED', details: { item: { id: file.id, name: 'contract.odt' }, lock: { with: 'Explorer', by: { displayName: 'tom' }, mine: false } } });
      expect(refused.status).toBe(423);
      await call(tom, 'patch', `/files/${file.id}`, { name: 'other.odt' }).expect(423);
      await call(tom, 'post', '/uploads', { fileId: file.id, parentId: null, name: file.name, size: 1, replaces: file.versionId }).expect(423);
      expect(await text(tom, file.id)).toBe('draft');
      expect((await items(tom)).find((i) => i.id === file.id)!.lock).toMatchObject({ with: 'Explorer', mine: false });
      expect(await status('tom', 'PUT', path, { body: 'with token', If: `(<${token}>)` })).toBe(204);
      expect(await status('tom', 'PUT', path, { body: 'wrong', If: '(<opaquelocktoken:00000000-0000-4000-8000-000000000000>)' })).toBe(412);
      expect(await status('tom', 'LOCK', path, { body: LOCK })).toBe(423);
      expect((await dav('tom', 'LOCK', path, { If: `(<${token}>)`, Timeout: 'Second-60' })).body).toMatch(/Second-(60|59)</);
    });

    it('taken during an upload stop it at the end, and hold older versions and moves', async () => {
      const doc = await put(tom, 'slow.txt', 'one');
      const data = Buffer.from('from the browser');
      const { id } = (await call(tom, 'post', '/uploads', { fileId: doc.id, parentId: null, name: 'slow.txt', size: data.length, replaces: doc.versionId }).expect(201)).body;
      await tom.agent.put(`/api/v1/uploads/${id}?offset=0`).set('X-CSRF-Token', tom.csrf).set('Content-Type', 'application/octet-stream').send(data).expect(200);
      const at = '/dav/files/My files/slow.txt';
      const held = await dav('tom', 'LOCK', at, { body: LOCK });
      await call(tom, 'post', `/uploads/${id}/complete`, { sha256: sha(data) }).expect(423);
      expect(await text(tom, doc.id)).toBe('one');
      // Nothing is lost: when the lock ends, it goes on
      const If = `(${String(held.headers['lock-token'])})`;
      expect(await status('tom', 'UNLOCK', at, { 'Lock-Token': held.headers['lock-token'] })).toBe(204);
      const done = (await call(tom, 'post', `/uploads/${id}/complete`, { sha256: sha(data) }).expect(200)).body as FileItem;
      expect(await status('tom', 'LOCK', at, { body: LOCK })).toBe(200);
      await call(tom, 'post', `/files/${doc.id}/versions/${doc.versionId}/restore`).expect(423);
      const other = String((await call(tom, 'get', '/spaces').expect(200)).body.items.find((s: { kind: string }) => s.kind !== 'personal').id);
      await call(tom, 'patch', `/files/${doc.id}`, { parentId: null, spaceId: other }).expect(423);
      expect([done.name, await status('tom', 'PUT', at, { body: 'old token', If })]).toEqual(['slow.txt', 412]);
      await call(tom, 'delete', `/files/${doc.id}/lock`).expect(204);
    });

    it('are seen by others without the token, and also protect the folder around them', async () => {
      const outer = (await call(tom, 'post', '/files/folders', { parentId: null, name: 'outer' }).expect(201)).body as FileItem;
      const inner = await put(tom, 'inner.txt', 'x', { parentId: outer.id });
      const device = `Bearer ${await deviceToken(server, tom, 'laptop')}`;
      await server.http().put(`/api/v1/files/${inner.id}/lock`).set('Authorization', device).send({ minutes: 5 }).expect(200);
      await call(tom, 'delete', `/files/${outer.id}`).expect(423);
      await call(tom, 'patch', `/files/${outer.id}`, { name: 'renamed outer' }).expect(200);
      expect(await status('tom', 'DELETE', '/dav/files/My files/renamed outer')).toBe(423);
      await server.http().delete(`/api/v1/files/${inner.id}/lock`).set('Authorization', device).expect(204);
      await call(tom, 'delete', `/files/${outer.id}`).expect(204);
      keys['tom2'] = keys['tom']!;
      const other = await password(tom, 'Second program');
      const Authorization = `Basic ${Buffer.from(`tom:${other.password}`).toString('base64')}`;
      const seen = await dav(null, 'PROPFIND', path, { Depth: '0', Authorization });
      expect(seen.body).toContain('<d:activelock>');
      expect(seen.body).not.toContain(token);
      expect(await status(null, 'PUT', path, { Authorization, body: 'stolen', If: `(<${token}>)` })).toBe(423);
      expect(await status(null, 'UNLOCK', path, { Authorization, 'Lock-Token': `<${token}>` })).toBe(403);
    });

    it('end when released, when time is up, and with the password', async () => {
      expect(await status('tom', 'UNLOCK', path, { 'Lock-Token': `<${token}>` })).toBe(204);
      expect(await status('tom', 'UNLOCK', path, { 'Lock-Token': `<${token}>` })).toBe(409);
      expect(await status('tom', 'PUT', path, { body: 'free' })).toBe(204);
      expect(await status('tom', 'LOCK', path, { body: LOCK })).toBe(200);
      await server.storage.pool.query("UPDATE locks SET expires_at = NOW() - INTERVAL '1 second'");
      expect(await status('tom', 'PUT', path, { body: 'free again' })).toBe(204);
      const other = await password(tom, 'Lost phone');
      const Authorization = `Basic ${Buffer.from(`tom:${other.password}`).toString('base64')}`;
      expect(await status(null, 'LOCK', path, { Authorization, body: LOCK })).toBe(200);
      expect(await status('tom', 'PUT', path, { body: 'x' })).toBe(423);
      await call(tom, 'delete', `/account/app-passwords/${other.id}`).expect(204);
      expect(await status('tom', 'PUT', path, { body: 'x' })).toBe(204);
    });

    it('hold a new name, and never a folder', async () => {
      const fresh = '/dav/files/My files/not yet.txt';
      const made = await dav('tom', 'LOCK', fresh, { body: LOCK });
      expect(made.status).toBe(201);
      expect((await dav('tom', 'GET', fresh)).body).toBe('');
      expect(await status('tom', 'LOCK', '/dav/files/My files', { body: LOCK })).toBe(403);
      expect(await status('tom', 'LOCK', path, { body: LOCK.replace('exclusive', 'shared') })).toBe(409);
      const held = String(made.headers['lock-token']);
      expect(await status('tom', 'MOVE', fresh, { ...to('/dav/files/My files/now.txt'), If: `(${held})` })).toBe(201);
      expect(await status('tom', 'PUT', '/dav/files/My files/now.txt', { body: 'free' })).toBe(204);
    });

    it('of somebody else are ended only by an owner or manager, with a reason that the holder reads', async () => {
      const space = String((await call(tom, 'post', '/workspaces', { name: 'Team', kind: 'family' }).expect(201)).body.id);
      const doc = await put(tom, 'doc.txt', 'x', { spaceId: space });
      await server.storage.pool.query("INSERT INTO memberships (space_id, user_id, role) VALUES ($1, $2, 'member')", [space, lena.id]);
      await call(lena, 'put', `/files/${doc.id}/lock`, { minutes: 10 }).expect(200);
      await call(tom, 'delete', `/files/${doc.id}`).expect(423);
      await call(tom, 'delete', `/files/${doc.id}/lock`, {}).expect(409);
      await call(tom, 'delete', `/files/${doc.id}/lock`, { reason: 'Lena is on holiday' }).expect(204);
      const { body } = await call(lena, 'get', '/notifications').expect(200);
      expect(body.items[0]).toMatchObject({ kind: 'lock', by: 'tom', item: { id: doc.id, name: 'doc.txt' }, reason: 'Lena is on holiday' });
      await call(tom, 'put', `/files/${doc.id}/lock`, { minutes: 10 }).expect(200);
      await call(lena, 'delete', `/files/${doc.id}/lock`, { reason: 'mine now' }).expect(403);
      await call(tom, 'delete', `/files/${doc.id}/lock`).expect(204);
    });
  });
});
