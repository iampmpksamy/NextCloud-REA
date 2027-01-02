import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../apps/api/src/config';
import { Backup } from '../../apps/api/src/modules/backup/backup';
import { listBackups } from '../../apps/api/src/modules/backup/repository';
import { S3Place, sign } from '../../apps/api/src/modules/backup/s3';
import { WorkerService } from '../../apps/api/src/modules/backup/worker.service';
import { createWorker } from '../../apps/api/src/worker';
import { SafeClient } from '../../packages/safe-http/src/index';
import { S3Server } from '../helpers/s3-server';
import { createStorage, type Person, startServer, type TestServer, type TestStorage } from '../helpers/test-server';

const call = (p: Person, method: 'get' | 'post' | 'put' | 'delete', url: string, body?: object) => {
  const r = p.agent[method](`/api/v1${url}`).set('X-CSRF-Token', p.csrf);
  return body === undefined ? r : r.send(body);
};
async function put(p: Person, name: string, data: Buffer) {
  const { id } = (await call(p, 'post', '/uploads', { parentId: null, name, size: data.length }).expect(201)).body;
  await p.agent.put(`/api/v1/uploads/${id}?offset=0`).set('X-CSRF-Token', p.csrf).set('Content-Type', 'application/octet-stream').send(data).expect(200);
  await call(p, 'post', `/uploads/${id}/complete`, { sha256: crypto.createHash('sha256').update(data).digest('hex') }).expect(200);
}
const bytes = async (r: Readable) => Buffer.concat(await r.toArray());
const source = (b: Buffer, piece = 1000) => Readable.from((function* () { for (let i = 0; i < b.length; i += piece) yield b.subarray(i, i + piece); })());

const policy = { allowedPrivateHosts: ['127.0.0.1'], timeoutMs: 1500 };
/** Also against real S3 storage: TEST_S3_URL, TEST_S3_BUCKET, TEST_S3_KEY_ID, TEST_S3_SECRET. */
const real = process.env['TEST_S3_URL'];

describe('Signature for S3', () => {
  it('is the one from the example of Amazon', () => {
    const s = { keyId: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1' };
    const now = new Date('2013-05-24T00:00:00Z');
    const list = sign(s, { method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/', query: { 'max-keys': '2', prefix: 'J' }, headers: {} }, now);
    expect(list.headers['authorization']).toContain('Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7');
    const get = sign(s, { method: 'GET', host: 'examplebucket.s3.amazonaws.com', path: '/test.txt', query: {}, headers: { range: 'bytes=0-9' } }, now);
    expect(get.headers['authorization']).toContain('Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
  });
});

describe('S3 storage', () => {
  const s3 = new S3Server();
  let url: string;
  let place: S3Place;
  const waits: number[] = [];
  const open = (more: object = {}) => {
    const p = new S3Place({ url, bucket: s3.bucket, folder: 'home/6dainas', keyId: s3.keyId, secret: s3.secret, ...more }, policy);
    p.partSize = 5000;
    p.wait = (n) => Promise.resolve(void waits.push(n));
    return p;
  };
  beforeAll(async () => {
    url = await s3.start();
  });
  afterAll(() => s3.stop());
  beforeEach(() => {
    s3.files.clear();
    s3.uploads.clear();
    s3.seen.length = waits.length = 0;
    s3.trouble = () => undefined;
    place = open();
  });

  it('keeps files of every size, and gives whole lists', async () => {
    for (const size of [0, 1, 4999, 5000, 5001, 10_000, 12_345]) {
      const data = crypto.randomBytes(size);
      await place.write(`a/b/${size}`, source(data), size);
      expect((await bytes(place.read(`a/b/${size}`))).equals(data), String(size)).toBe(true);
      expect(await place.size(`a/b/${size}`)).toBe(size);
    }
    expect(s3.uploads.size).toBe(0);
    for (let i = 0; i < 20; i += 1) await place.write(`many/${i}/x & y`, source(Buffer.from('1')));
    expect(await place.list('many')).toHaveLength(20);
    expect((await place.sizes('a')).get('12345')).toBe(12_345);
    expect(await place.list('')).toEqual(['a', 'many']);
    expect(await place.exists('man')).toBe(false); // The beginning of a name is no folder
    await place.rename('a/b/12345', 'a/c');
    place.copyAtOnce = 3000;
    await place.rename('a/c', 'a/d'); // In parts
    expect((await place.sizes('a')).get('d')).toBe(12_345);
    expect(await place.size('a/c')).toBeNull();
    await place.remove('a/d');
    await place.remove('a/d');
    await expect(bytes(place.read('a/d'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(place.rename('a/d', 'x')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('goes on after trouble on the way, and never takes it for something missing', async () => {
    const data = crypto.randomBytes(50_000);
    let n = 0;
    s3.trouble = () => ((n += 1) % 3 === 0 ? 'hang up' : n % 3 === 1 ? { status: 503, code: 'SlowDown' } : undefined);
    await place.write('f', source(data), data.length);
    n = 0;
    s3.trouble = (method) => (method === 'GET' && (n += 1) < 4 ? 'half' : undefined);
    expect((await bytes(place.read('f'))).equals(data)).toBe(true);
    expect(s3.seen.filter((l) => l.startsWith('GET')).length).toBeGreaterThan(3);

    s3.trouble = () => ({ status: 500, code: 'InternalError' });
    const away = 'cannot be reached: The S3 storage says: 500 InternalError';
    await expect(place.size('f')).rejects.toThrow(away);
    await expect(bytes(place.read('f'))).rejects.toThrow(away);
    await expect(place.list('')).rejects.toThrow(away);
    expect(Math.max(...waits)).toBe(24);

    // Joining the parts can fail with the status 200. Nothing may look finished then, and no part stays
    s3.trouble = (method, _key, q) => (method === 'POST' && q.has('uploadId') ? 'join fails' : undefined);
    await expect(place.write('g', source(data), data.length)).rejects.toThrow('InternalError');
    s3.trouble = () => undefined;
    expect(await place.size('g')).toBeNull();
    expect(s3.uploads.size).toBe(0);
  });

  it('does not take another file for the rest of this one', async () => {
    await place.write('f', source(Buffer.alloc(20_000, 1)));
    let first = true;
    s3.trouble = (method) => {
      if (method !== 'GET' || !first) return;
      first = false;
      setTimeout(() => s3.files.set('home/6dainas/f', Buffer.alloc(20_000, 2)), 5);
      return 'half';
    };
    place.wait = () => new Promise((done) => setTimeout(done, 50));
    await expect(bytes(place.read('f'))).rejects.toThrow('412');
  });

  it('says what is wrong, without the secret and without what the other side writes', async () => {
    const says = async (p: S3Place, text: RegExp | string) => {
      const err = (await p.check().then(() => new Error('it worked'), (e: unknown) => e)) as Error;
      expect(err.message).toMatch(text);
      expect(err.message).not.toMatch(/secret things|a secret/);
      expect(err.name).toBe('Error');
    };
    await says(place, 'it worked');
    expect(s3.files.size).toBe(0);
    await says(open({ secret: 'wrong' }), '403 SignatureDoesNotMatch. Are key, secret');
    await says(open({ bucket: 'other' }), 'no bucket "other"');
    await says(open({ secret: '' }), 'BACKUP_S3_SECRET is missing. Look into the file .env');
    await says(open({ url: `${url}/backups` }), 'only the address of the service');
    await says(open({ url: 'not an address' }), 'not an address');
    await says(open({ folder: '../x' }), 'BACKUP_S3_FOLDER');
    s3.trouble = () => ({ status: 403, code: 'RequestTimeTooSkewed' });
    await says(place, 'clock of this server');
    s3.trouble = () => ({ status: 301, code: 'PermanentRedirect' });
    await says(place, 'region is not the right one');
    s3.trouble = () => ({ status: 507, code: '' });
    await expect(place.write('f', source(Buffer.from('x')))).rejects.toMatchObject({ code: 'ENOSPC' });
  });

  it('calls no address in the own network that is not allowed, and no plain HTTP', async () => {
    const other = (address: string) => new S3Place({ url: address, bucket: 'b-1', keyId: 'k', secret: 's' }, {});
    await expect(other(url).list('')).rejects.toThrow('inside your own network');
    await expect(other('https://169.254.169.254').list('')).rejects.toThrow('never calls');
    expect(s3.seen).toEqual([]);
  });

  it('does not take the words of something in between for those of the storage', async () => {
    await place.write('f', source(Buffer.from('content')));
    for (const page of ['', '<html>Not found</html>', '<Error><Code>Other</Code></Error>']) {
      s3.trouble = () => ({ status: 404, say: page });
      await expect(bytes(place.read('f')), page).rejects.toThrow('cannot be reached');
      // Looks like success, but nothing was copied
      s3.trouble = (method, key) => (method === 'PUT' && key.endsWith('/g') ? { status: 200, say: page } : undefined);
      await expect(place.rename('f', 'g'), page).rejects.toThrow('cannot be reached');
      s3.trouble = () => undefined;
      expect((await bytes(place.read('f'))).toString()).toBe('content');
    }
    s3.trouble = () => ({ status: 200, say: `<ListBucketResult><IsTruncated>false</IsTruncated>${'<Contents>'.repeat(200_000)}</ListBucketResult>` });
    const began = Date.now();
    await place.list('');
    expect(Date.now() - began).toBeLessThan(2000);
  });

  it('survives wrong characters in the settings and in headers', async () => {
    await expect(open({ region: 'eu–central–1' }).list('')).rejects.toThrow('BACKUP_S3_REGION has a character');
    const client = new SafeClient({ allowedPrivateHosts: ['127.0.0.1'], timeoutMs: 50 });
    await expect(client.send({ method: 'GET', url, headers: { a: '–' } })).rejects.toThrow();
    await new Promise((done) => setTimeout(done, 100)); // A forgotten timer would end the process now
  });

  it('knows an upload whose last answer was lost', async () => {
    const data = crypto.randomBytes(12_000);
    let lost = false;
    s3.trouble = (method, key, q) => {
      if (method !== 'POST' || !q.has('uploadId') || lost) return;
      lost = true;
      s3.files.set(key, data);
      s3.uploads.delete(q.get('uploadId')!);
      return 'hang up';
    };
    await place.write('f', source(data), data.length);
    expect((await bytes(place.read('f'))).equals(data)).toBe(true);
  });
});

describe('Backup to S3 storage', () => {
  const s3 = new S3Server();
  let server: TestServer;
  let tom: Person;
  const fresh: TestStorage[] = [];
  let settings: { url: string; bucket: string; folder: string; keyId: string; secret: string };
  const open = () => {
    const p = new S3Place(settings, { allowedPrivateHosts: ['127.0.0.1'] });
    p.partSize = 5 * 1024 * 1024; // The least that S3 takes
    if (!real) p.wait = () => Promise.resolve();
    return p;
  };
  beforeAll(async () => {
    settings = {
      url: real ?? (await s3.start()),
      bucket: process.env['TEST_S3_BUCKET'] ?? s3.bucket,
      folder: `test-${Date.now()}`,
      keyId: process.env['TEST_S3_KEY_ID'] ?? s3.keyId,
      secret: process.env['TEST_S3_SECRET'] ?? s3.secret
    };
    server = await startServer({ people: ['admin', 'tom'] });
    tom = await server.signIn('tom');
    await put(tom, 'small.txt', Buffer.from('small'));
    await put(tom, 'big.bin', crypto.randomBytes(12 * 1024 * 1024 + 7));
    await put(tom, 'empty.txt', Buffer.alloc(0));
  });
  afterAll(async () => {
    await server.close();
    await Promise.all(fresh.map((s) => s.remove()));
    if (!real) await s3.stop();
  });

  it('makes, checks, heals, restores and takes over backups', async () => {
    const place = open();
    const backup = new Backup(server.storage.pool, server.storage.dataDir, place);
    await backup.useTarget(false);
    const { key } = await backup.newKey();
    await backup.confirmKey(key.slice(-4));
    const first = await backup.create();
    expect(first.report).toMatchObject({ files: 3, copied: 3, unreadable: [] });
    expect((await backup.create()).report.copied).toBe(0);
    expect(await backup.check(first.name)).toEqual({ files: 3, damaged: [], listDamaged: false });

    // One file changed there
    const own = `server-${await backup.owner()}-key-1`;
    const [victim] = [...(await place.sizes(`${own}/content`))].find(([, size]) => size === 36 + 16 + 5)!;
    const file = `${own}/content/${victim.slice(0, 2)}/${victim}`;
    const bad = await bytes(place.read(file));
    bad[bad.length - 1]! ^= 1;
    await place.write(file, source(bad));
    expect((await backup.check(first.name)).damaged).toHaveLength(1);
    expect((await backup.holes([first.name])).get(first.name)).toBe(1);
    expect((await backup.create()).report.copied).toBe(1);
    expect((await backup.check(first.name)).damaged).toEqual([]);

    // An old one goes, and with it what only it needed. Nothing that others need
    const items = (await call(tom, 'get', '/files')).body.items as Array<{ id: string; name: string }>;
    await call(tom, 'delete', `/files/${items.find((i) => i.name === 'big.bin')!.id}`).expect(204);
    await backup.remove([first.name]);
    const left = (await listBackups(place)).map((b) => b.name);
    expect(left).toHaveLength(2);
    expect((await backup.check(left[0]!)).damaged).toEqual([]);

    // Onto an empty machine, which then goes on with these backups
    const storage = await createStorage();
    fresh.push(storage);
    const machine = new Backup(storage.pool, storage.dataDir, open());
    expect(await machine.restore(left[0]!, key)).toMatchObject({ files: 3, missing: [] });
    await machine.useTarget(false, true);
    expect((await machine.create()).report).toMatchObject({ copied: 0, unreadable: [] });
    expect(await machine.owner()).toBe(await backup.owner());
    // If the old one is alive after all, it touches nothing, and can begin anew beside it
    await expect(backup.create()).rejects.toThrow('Another server goes on');
    await expect(backup.remove([])).rejects.toThrow('Another server goes on');
    expect((await listBackups(place)).map((b) => b.server)).toEqual(Array(3).fill(await machine.owner()));
    for (const name of [...(await place.list(`server-${await machine.owner()}-key-1/backups`))]) expect(name).toMatch(/\.(backup|report)$/);
    await backup.useTarget(false);
    expect(await backup.owner()).not.toBe(await machine.owner());
    expect((await backup.create()).report.copied).toBe(3);
    await machine.remove([]);
    expect((await machine.check(left[0]!)).damaged).toEqual([]);
  }, 120_000);

  it.skipIf(real)('calls an outage an outage: nothing is set aside, removed or called damaged', async () => {
    settings.folder = 'outage';
    const place = open();
    const backup = new Backup(server.storage.pool, server.storage.dataDir, place);
    await backup.useTarget(false);
    const { name } = await backup.create();
    const before = [...s3.files.keys()].sort();
    for (const trouble of ['hang up', { status: 503, code: 'SlowDown' }, { status: 403, code: 'AccessDenied' }] as const) {
      for (const from of [0, 2, 3, 4, 6]) {
        let n = 0;
        s3.trouble = () => ((n += 1) > from ? trouble : undefined);
        const what = `${JSON.stringify(trouble)} after ${from}`;
        await expect(backup.check(name), what).rejects.toThrow(/S3 storage/);
        n = 0;
        await expect(backup.holes([name]), what).rejects.toThrow(/S3 storage/);
        n = 0;
        await expect(backup.create(), what).rejects.toThrow(/S3 storage/);
        n = 0;
        await expect(backup.remove([name]), what).rejects.toThrow();
        s3.trouble = () => undefined;
        await backup.remove([]);
      }
    }
    expect([...s3.files.keys()].sort()).toEqual(before);
    expect((await backup.check(name)).damaged).toEqual([]);

    // Only the list does not come, the rest answers: no damage either
    s3.trouble = (method, key) => (method === 'GET' && key.endsWith('.backup') ? { status: 503, code: 'SlowDown' } : undefined);
    await expect(backup.check(name)).rejects.toThrow('cannot be reached');
    // The finished list is there, but its old name cannot be removed: it counts
    s3.trouble = (method, key) => (method === 'DELETE' && key.endsWith('.unfinished') ? { status: 403, code: 'AccessDenied' } : undefined);
    const made = await backup.create();
    expect((await backup.readReport(made.name))?.files).toBe(made.report.files);
    s3.trouble = (method, key) => (method === 'PUT' && key.includes('.backup') ? { status: 507, code: 'QuotaExceeded' } : undefined);
    await expect(backup.create()).rejects.toThrow('is full');
    s3.trouble = () => undefined;
  }, 120_000);

  it.skipIf(real)('is named in .env, and the page speaks of storage', async () => {
    const env = { BACKUP_S3_URL: settings.url, BACKUP_S3_BUCKET: s3.bucket, BACKUP_S3_FOLDER: 'page', BACKUP_S3_KEY_ID: s3.keyId, BACKUP_S3_SECRET: '' };
    Object.assign(process.env, env);
    const config = loadConfig({ nodeEnv: 'test', databaseUrl: server.storage.databaseUrl, dataDir: server.storage.dataDir, webOrigin: 'http://localhost', allowedPrivateHosts: ['127.0.0.1'] });
    const admin = await server.signIn('admin');
    const useIt = async () => {
      const app = await createWorker(config);
      await app.init();
      const { id } = (await call(admin, 'post', '/admin/backups/disk').expect(202)).body;
      await app.get(WorkerService).step();
      await app.close();
      return (await call(admin, 'get', `/admin/backups/jobs/${id}`).expect(200)).body as { state: string; error: string | null };
    };
    try {
      expect(await useIt()).toMatchObject({ state: 'failed', error: expect.stringContaining('BACKUP_S3_SECRET is missing') });
      process.env['BACKUP_S3_SECRET'] = s3.secret;
      expect(await useIt()).toMatchObject({ state: 'done' });
      const shown = (await call(admin, 'get', '/admin/backups').expect(200)).body;
      expect(shown.place).toEqual({ kind: 's3', label: `backups/page, ${new URL(settings.url).host}` });
      expect(JSON.stringify(shown)).not.toContain(s3.keyId);
    } finally {
      for (const name of Object.keys(env)) delete process.env[name];
    }
  });
});
