import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FileItem, SyncChange } from '@dainas/shared-types';
import { Lifecycle } from '../../apps/api/src/app.module';
import { MIGRATIONS } from '../../apps/api/src/database/migrations';
import { migrateDown, migrateUp } from '../../apps/api/src/database/migrator';
import { BlobStore } from '../../apps/api/src/modules/files/blob-store';
import { createStorage, startServer, type Person, type TestServer } from '../helpers/test-server';

const sha = (data: Buffer | string) => crypto.createHash('sha256').update(data).digest('hex');

describe('Files on the own server', () => {
  let server: TestServer;
  let tom: Person;
  let lena: Person;
  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena', 'quota'] });
    tom = await server.signIn('tom');
    lena = await server.signIn('lena');
  });
  afterAll(() => server.close());

  const write = (p: Person, method: 'post' | 'put' | 'patch' | 'delete', url: string) =>
    p.agent[method](`/api/v1${url}`).set('X-CSRF-Token', p.csrf);
  const send = (p: Person, id: string, offset: number, data: Buffer) =>
    write(p, 'put', `/uploads/${id}?offset=${offset}`).set('Content-Type', 'application/octet-stream').send(data);
  const begin = async (p: Person, name: string, size: number, more: object = {}) =>
    (await write(p, 'post', '/uploads').send({ parentId: null, name, size, ...more }).expect(201)).body.id as string;
  const put = async (p: Person, name: string, data: string | Buffer, more: object = {}): Promise<FileItem> => {
    const buf = Buffer.from(data);
    const id = await begin(p, name, buf.length, more);
    if (buf.length) await send(p, id, 0, buf).expect(200);
    return (await write(p, 'post', `/uploads/${id}/complete`).send({ sha256: sha(buf) }).expect(200)).body;
  };
  const complete = (p: Person, id: string, data: string | Buffer, more: object = {}) =>
    write(p, 'post', `/uploads/${id}/complete`).send({ sha256: sha(data), ...more });
  const folder = async (p: Person, name: string, parentId: string | null = null): Promise<FileItem> =>
    (await write(p, 'post', '/files/folders').send({ name, parentId }).expect(201)).body;
  const list = async (p: Person, id?: string) =>
    (await p.agent.get(`/api/v1/files${id ? `?folder=${id}` : ''}`).expect(200)).body as {
      path: Array<{ name: string }>;
      items: FileItem[];
    };
  const read = async (p: Person, id: string) =>
    (await p.agent.get(`/api/v1/files/${id}/content`).buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => done(null, Buffer.concat(parts)));
    }).expect(200)).body as Buffer;
  const blobs = async () => {
    const all = await fs.readdir(path.join(server.storage.dataDir, 'blobs'), { recursive: true, withFileTypes: true });
    return all.filter((e) => e.isFile()).map((e) => e.name);
  };

  it('stores a large file in chunks and gives back the same bytes', async () => {
    const data = crypto.randomBytes(5_000_003);
    const id = await begin(tom, 'Größe & 100%.bin', data.length);
    for (let at = 0; at < data.length; at += 2_000_000) {
      const res = await send(tom, id, at, data.subarray(at, at + 2_000_000)).expect(200);
      expect(res.body.received).toBe(Math.min(at + 2_000_000, data.length));
    }
    const done = await write(tom, 'post', `/uploads/${id}/complete`).send({ sha256: sha(data) }).expect(200);
    expect(done.body).toMatchObject({ name: 'Größe & 100%.bin', size: data.length, sha256: sha(data) });
    expect(sha(await read(tom, done.body.id))).toBe(sha(data));
    expect(await fs.readdir(path.join(server.storage.dataDir, 'uploads'))).toEqual([]);
    expect((await put(tom, 'empty.txt', '')).size).toBe(0);
  });

  it('continues after the connection broke in the middle of a chunk', async () => {
    const data = crypto.randomBytes(3_000_000);
    const id = await begin(tom, 'interrupted.bin', data.length);
    const listener = server.app.getHttpServer() as http.Server;
    if (!listener.listening) await new Promise<void>((r) => listener.listen(0, '127.0.0.1', r));
    const device = await server.storage.pool.query('SELECT 1'); // Pool warm, so timing below is about HTTP
    expect(device.rowCount).toBe(1);
    const cookie = String((await server.http().post('/api/v1/auth/login').send({ username: 'tom', password: 'correct horse battery' })).headers['set-cookie']);
    const sid = /dainas_sid=[^;]+/.exec(cookie)![0];
    const csrf = (await server.http().get('/api/v1/auth/session').set('Cookie', sid)).body.csrfToken as string;
    await new Promise<void>((resolve) => {
      const req = http.request({
        port: (listener.address() as AddressInfo).port,
        method: 'PUT',
        path: `/api/v1/uploads/${id}?offset=0`,
        headers: { Cookie: sid, 'X-CSRF-Token': csrf, 'Content-Type': 'application/octet-stream', 'Content-Length': data.length }
      });
      req.on('error', () => resolve());
      req.write(data.subarray(0, 1_000_000), () => setTimeout(() => req.destroy(new Error('cable pulled')), 150));
    });
    let received = 0;
    await vi.waitFor(async () => {
      received = (await tom.agent.get(`/api/v1/uploads/${id}`).expect(200)).body.received;
      expect(received).toBeGreaterThan(0);
      await send(tom, id, received, data.subarray(received)).expect(200);
    });
    expect(received).toBeLessThan(data.length);
    await write(tom, 'post', `/uploads/${id}/complete`).send({ sha256: sha(data) }).expect(200);
  });

  it('refuses wrong positions, too much data, missing parts and damaged content', async () => {
    const id = await begin(tom, 'strict.txt', 10);
    expect((await send(tom, id, 5, Buffer.from('abc')).expect(409)).body).toMatchObject({ code: 'WRONG_OFFSET', details: { received: 0 } });
    await send(tom, id, 0, Buffer.from('12345')).expect(200);
    await send(tom, id, 5, Buffer.from('1234567890')).expect(413);
    expect((await tom.agent.get(`/api/v1/uploads/${id}`)).body.received).toBe(5);
    expect((await complete(tom, id, '1234567890').expect(409)).body.code).toBe('INCOMPLETE');
    await send(tom, id, 5, Buffer.from('67890')).expect(200);
    await write(tom, 'post', `/uploads/${id}/complete`).send({}).expect(400); // The checksum is no option
    const bad = await write(tom, 'post', `/uploads/${id}/complete`).send({ sha256: '0'.repeat(64) }).expect(422);
    expect(bad.body.code).toBe('CHECKSUM_MISMATCH');
    expect((await list(tom)).items.some((i) => i.name === 'strict.txt')).toBe(false);
    await write(tom, 'put', `/uploads/${await begin(tom, 'x', 2)}?offset=0`).send({ a: 1 }).expect(415);
  });

  it('never overwrites silently', async () => {
    const first = await put(tom, 'Plan.txt', 'one');
    const id = await begin(tom, 'plan.TXT', 3); // Same name on Windows
    await send(tom, id, 0, Buffer.from('two')).expect(200);
    const taken = await complete(tom, id, 'two').expect(409);
    expect(taken.body).toMatchObject({ code: 'NAME_TAKEN', details: { existing: { id: first.id } } });

    // Settled without sending the data again
    const second = await complete(tom, id, 'two', { replaces: first.versionId }).expect(200);
    expect(second.body).toMatchObject({ id: first.id, sha256: sha('two') });

    // Somebody still working from the first version
    const late = await begin(tom, 'Plan.txt', 5, { replaces: first.versionId });
    await send(tom, late, 0, Buffer.from('three')).expect(200);
    const conflict = await complete(tom, late, 'three').expect(409);
    expect(conflict.body.code).toBe('VERSION_CONFLICT');
    await complete(tom, late, 'three', { name: 'Plan (conflicted copy).txt' }).expect(200);
    expect((await read(tom, first.id)).toString()).toBe('two');
    const kept = await server.storage.pool.query('SELECT blob_hash FROM versions WHERE node_id = $1', [first.id]);
    expect(kept.rows.map((r) => r.blob_hash).sort()).toEqual([sha('one'), sha('two')].sort());
  });

  it('lets only one of two simultaneous uploads win, and finishes an upload only once', async () => {
    const base = await put(tom, 'race.txt', 'base');
    const texts = ['left!', 'right'];
    const ids = await Promise.all(
      texts.map(async (text) => {
        const id = await begin(tom, 'race.txt', 5, { replaces: base.versionId });
        await send(tom, id, 0, Buffer.from(text)).expect(200);
        return id;
      })
    );
    const results = await Promise.all(ids.map((id, i) => complete(tom, id, texts[i]!)));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);

    const once = await begin(tom, 'once.txt', 4);
    await send(tom, once, 0, Buffer.from('once')).expect(200);
    const twice = await Promise.all([1, 2].map(() => complete(tom, once, 'once')));
    expect(twice.map((r) => r.status)).toContain(200);
    for (const other of twice.filter((r) => r.status !== 200)) expect(other.body.code).toBe('UPLOAD_BUSY');
    expect((await list(tom)).items.filter((i) => i.name === 'once.txt')).toHaveLength(1);
  });

  it('keeps everybody out of the files of others, on every route', async () => {
    const dir = await folder(tom, 'Private');
    const file = await put(tom, 'secret.txt', 'for tom', { parentId: dir.id });
    const upload = await begin(tom, 'pending.txt', 4);
    const trashed = await put(tom, 'old.txt', 'old');
    await write(tom, 'delete', `/files/${trashed.id}`).expect(204);

    await lena.agent.get(`/api/v1/files?folder=${dir.id}`).expect(404);
    await lena.agent.get(`/api/v1/files/${file.id}`).expect(404);
    await lena.agent.get(`/api/v1/files/${file.id}/content`).expect(404);
    await write(lena, 'patch', `/files/${file.id}`).send({ name: 'mine.txt' }).expect(404);
    await write(lena, 'delete', `/files/${file.id}`).expect(404);
    await write(lena, 'post', '/files/folders').send({ name: 'in', parentId: dir.id }).expect(404);
    await write(lena, 'post', '/uploads').send({ name: 'in', size: 1, parentId: dir.id }).expect(404);
    await lena.agent.get(`/api/v1/uploads/${upload}`).expect(404);
    await send(lena, upload, 0, Buffer.from('evil')).expect(404);
    await complete(lena, upload, 'evil').expect(404);
    await write(lena, 'delete', `/uploads/${upload}`).expect(404);
    await write(lena, 'post', `/trash/${trashed.id}/restore`).expect(404);
    await write(lena, 'delete', `/trash/${trashed.id}`).expect(404);
    const mine = await put(lena, 'mine.txt', 'x');
    await write(lena, 'patch', `/files/${mine.id}`).send({ parentId: dir.id }).expect(404);
    expect((await lena.agent.get('/api/v1/trash')).body.items).toEqual([]);
    const seen = (await lena.agent.get('/api/v1/sync/changes')).body.changes as SyncChange[];
    expect(seen.map((c) => c.item?.name)).toEqual(['mine.txt']);
    await write(lena, 'delete', '/trash').expect(200, { deleted: 0 });
    expect((await tom.agent.get('/api/v1/trash')).body.items.length).toBeGreaterThan(0);
  });

  it('moves and renames, but not into itself, onto another name, or to a bad name', async () => {
    const a = await folder(tom, 'A');
    const b = await folder(tom, 'B', a.id);
    const c = await folder(tom, 'C', b.id);
    expect((await write(tom, 'patch', `/files/${a.id}`).send({ parentId: c.id }).expect(400)).body.code).toBe('MOVE_INTO_ITSELF');
    await write(tom, 'patch', `/files/${a.id}`).send({ parentId: a.id }).expect(400);
    // Two moves that together would make a circle
    const x = await folder(tom, 'X');
    const y = await folder(tom, 'Y');
    const both = await Promise.all([
      write(tom, 'patch', `/files/${x.id}`).send({ parentId: y.id }),
      write(tom, 'patch', `/files/${y.id}`).send({ parentId: x.id })
    ]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);

    await write(tom, 'patch', `/files/${c.id}`).send({ parentId: null, name: 'c renamed' }).expect(200);
    expect((await write(tom, 'patch', `/files/${c.id}`).send({ name: 'a' }).expect(409)).body.code).toBe('NAME_TAKEN');
    await write(tom, 'patch', `/files/${c.id}`).send({ name: 'C Renamed' }).expect(200); // Only the case
    for (const name of ['', '.', '..', 'a/b', 'a\\b', 'x\u0000y', 'ü'.repeat(200)]) {
      await write(tom, 'patch', `/files/${c.id}`).send({ name }).expect(400);
    }
    expect((await list(tom, b.id)).path.map((p) => p.name)).toEqual(['A', 'B']);
  });

  it('hides what lies in a trashed folder, restores it, and gives a taken name a number', async () => {
    const dir = await folder(tom, 'Trip');
    const inside = await put(tom, 'ticket.pdf', 'ticket', { parentId: dir.id });
    await write(tom, 'delete', `/files/${dir.id}`).expect(204);
    await tom.agent.get(`/api/v1/files/${inside.id}/content`).expect(404);
    await tom.agent.get(`/api/v1/files?folder=${dir.id}`).expect(404);
    await folder(tom, 'trip');
    const back = await write(tom, 'post', `/trash/${dir.id}/restore`).expect(200);
    expect(back.body.name).toBe('Trip (2)');
    expect((await read(tom, inside.id)).toString()).toBe('ticket');

    // The folder it came from is gone: somebody has to choose
    await write(tom, 'delete', `/files/${inside.id}`).expect(204);
    const shown = (await tom.agent.get('/api/v1/trash')).body.items.find((i: FileItem) => i.id === inside.id);
    expect(shown.from).toBe('/Trip (2)');
    await write(tom, 'delete', `/files/${dir.id}`).expect(204);
    const restore = (body: object) => write(tom, 'post', `/trash/${inside.id}/restore`).send(body);
    expect((await restore({}).expect(409)).body.code).toBe('FOLDER_GONE');
    expect((await tom.agent.get('/api/v1/trash')).body.items.map((i: FileItem) => i.id)).toContain(inside.id);
    const hers = await folder(lena, 'Hers');
    const file = await put(tom, 'no folder.txt', 'x');
    for (const parentId of [dir.id, hers.id]) await restore({ parentId }).expect(404);
    await restore({ parentId: file.id }).expect(400);
    await restore({ parentId: 'nonsense' }).expect(400);
    const other = await folder(tom, 'Other place');
    expect((await restore({ parentId: other.id }).expect(200)).body).toMatchObject({ parentId: other.id, name: 'ticket.pdf' });
    await write(tom, 'delete', `/files/${inside.id}`).expect(204);
    expect((await restore({ parentId: null }).expect(200)).body).toMatchObject({ parentId: null, name: 'ticket.pdf' });
  });

  it('frees disk space only when nobody uses the content any more', async () => {
    const text = 'the same content twice';
    const mine = await put(tom, 'copy-a.txt', text);
    const hers = await put(lena, 'copy-b.txt', text);
    expect((await blobs()).filter((h) => h === sha(text))).toHaveLength(1);

    await write(tom, 'delete', `/files/${mine.id}`).expect(204);
    await write(tom, 'delete', `/trash/${mine.id}`).expect(200, { deleted: 1 });
    expect((await read(lena, hers.id)).toString()).toBe(text);
    await write(lena, 'delete', `/files/${hers.id}`).expect(204);
    await write(lena, 'delete', '/trash').expect(200, { deleted: 1 });
    expect(await blobs()).not.toContain(sha(text));
  });

  it('does not lose content that is uploaded while the same content is being removed', async () => {
    const text = 'removed and uploaded at once';
    for (let round = 0; round < 15; round += 1) {
      const old = await put(tom, `gc-${round}.txt`, text);
      await write(tom, 'delete', `/files/${old.id}`).expect(204);
      const [, fresh] = await Promise.all([
        write(tom, 'delete', `/trash/${old.id}`).expect(200),
        put(lena, `gc-${round}.txt`, text)
      ]);
      expect((await read(lena, fresh.id)).toString()).toBe(text);
      await write(lena, 'delete', `/files/${fresh.id}`).expect(204);
      await write(lena, 'delete', '/trash').expect(200);
    }
  });

  it('waits when content is removed at the very moment another upload starts to use it', async () => {
    const text = 'shared at the last moment';
    const old = await put(tom, 'last.txt', text);
    await write(tom, 'delete', `/files/${old.id}`).expect(204);
    const store = server.app.get(BlobStore);
    const adopt = store.adopt.bind(store);
    let removal: Promise<{ status: number }> | undefined;
    const slow = vi.spyOn(store, 'adopt').mockImplementationOnce(async (...args) => {
      // The new version is recorded but not committed yet: now somebody empties the trash
      removal = Promise.resolve(write(tom, 'delete', `/trash/${old.id}`));
      await new Promise((done) => setTimeout(done, 400));
      return adopt(...args);
    });
    const fresh = await put(lena, 'last.txt', text);
    expect((await removal!).status).toBe(200);
    slow.mockRestore();
    expect((await read(lena, fresh.id)).toString()).toBe(text);
  });

  it('sends parts of a file, and always as a download', async () => {
    const item = await put(tom, 'page "x".html', '<script>alert(1)</script>');
    const url = `/api/v1/files/${item.id}/content`;
    const part = await tom.agent.get(url).set('Range', 'bytes=1-6').expect(206);
    expect(part.headers['content-range']).toBe('bytes 1-6/25');
    expect(part.headers['content-length']).toBe('6');
    expect((await tom.agent.get(url).set('Range', 'bytes=-9').expect(206)).headers['content-range']).toBe('bytes 16-24/25');
    await tom.agent.get(url).set('Range', 'bytes=25-').expect(416);
    const whole = await tom.agent.get(url).expect(200);
    expect(whole.headers['content-disposition']).toBe(`attachment; filename*=UTF-8''page%20%22x%22.html`);
    expect(whole.headers['x-content-type-options']).toBe('nosniff');
    expect(whole.headers['content-security-policy']).toContain("default-src 'none'");
    const head = await tom.agent.head(url).expect(200);
    expect(head.headers['content-length']).toBe('25');
    await tom.agent.get(url).set('If-None-Match', String(whole.headers['etag'])).expect(304);
    await tom.agent.get(url).set('Range', 'bytes=0-3').set('If-Range', '"other"').expect(200);
  });

  it('enforces the storage limit, trash included', async () => {
    const admin = await server.signIn('admin');
    const p = await server.signIn('quota');
    await write(admin, 'patch', `/admin/users/${p.id}`).send({ quotaBytes: 10 }).expect(200);
    const six = await put(p, 'six.txt', '123456');
    const over = await write(p, 'post', '/uploads').send({ parentId: null, name: 'five.txt', size: 5 }).expect(507);
    expect(over.body).toMatchObject({ code: 'QUOTA_EXCEEDED', details: { missingBytes: 1 } });
    // Two uploads that each fit, but not together: the space of an open upload is taken already
    const both = await Promise.all(['a.txt', 'b.txt'].map((name) => write(p, 'post', '/uploads').send({ parentId: null, name, size: 4 })));
    expect(both.map((r) => r.status).sort()).toEqual([201, 507]);
    const id = both.find((r) => r.status === 201)!.body.id as string;
    await send(p, id, 0, Buffer.from('abcd')).expect(200);
    await complete(p, id, 'abcd').expect(200);
    await write(p, 'delete', `/files/${six.id}`).expect(204);
    await write(p, 'post', '/uploads').send({ parentId: null, name: 'c.txt', size: 5 }).expect(507);
    await write(p, 'delete', '/trash').expect(200);
    await write(p, 'post', '/uploads').send({ parentId: null, name: 'c.txt', size: 5 }).expect(201);
  });

  it('gives a clear error, not half a file, when stored content is missing', async () => {
    const item = await put(tom, 'lost.png', 'gone from the disk');
    const hash = item.sha256!;
    await fs.rm(path.join(server.storage.dataDir, 'blobs', hash.slice(0, 2), hash.slice(2, 4), hash));
    const res = await tom.agent.get(`/api/v1/files/${item.id}/content`).expect(500);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.headers['etag'] ?? '').not.toContain(hash);
    expect(res.headers['content-disposition']).toBeUndefined();
    await put(lena, 'found.png', 'gone from the disk'); // The same content again repairs it
    await tom.agent.get(`/api/v1/files/${item.id}/content`).expect(200);
  });

  it('refuses uploads that would fill the disk', async () => {
    const free = vi.spyOn(server.app.get(BlobStore), 'freeBytes').mockResolvedValue(100);
    try {
      const res = await write(tom, 'post', '/uploads').send({ parentId: null, name: 'big', size: 101 }).expect(507);
      expect(res.body.code).toBe('DISK_FULL');
    } finally {
      free.mockRestore();
    }
  });

  it('keeps the old version when the database fails at the last moment', async () => {
    const before = await put(tom, 'safe.txt', 'before');
    const id = await begin(tom, 'safe.txt', 5, { replaces: before.versionId });
    await send(tom, id, 0, Buffer.from('after')).expect(200);
    const broken = vi.spyOn(server.app.get(BlobStore), 'adopt').mockRejectedValueOnce(new Error('disk error'));
    await complete(tom, id, 'after').expect(500);
    broken.mockRestore();
    expect((await read(tom, before.id)).toString()).toBe('before');
    // Nothing was lost: the same upload can be finished now
    await complete(tom, id, 'after').expect(200);
    expect((await read(tom, before.id)).toString()).toBe('after');
  });

  it('tidies up expired uploads, old trash and unused content, and nothing else', async () => {
    const keep = await put(tom, 'keep.txt', 'keep me');
    const stale = await put(tom, 'stale.txt', 'stale trash');
    const recent = await put(tom, 'recent.txt', 'recent trash');
    for (const i of [stale, recent]) await write(tom, 'delete', `/files/${i.id}`).expect(204);
    await server.storage.pool.query(`UPDATE nodes SET trashed_at = NOW() - INTERVAL '31 days' WHERE id = $1`, [stale.id]);
    const running = await begin(tom, 'running.bin', 3);
    const expired = await begin(tom, 'expired.bin', 3);
    await server.storage.pool.query(`UPDATE uploads SET expires_at = NOW() WHERE id = $1`, [expired]);

    const lifecycle = server.app.get(Lifecycle);
    await lifecycle.tidy();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 60 * 60_000 });
    try {
      await lifecycle.tidy();
    } finally {
      vi.useRealTimers();
    }
    const parts = await fs.readdir(path.join(server.storage.dataDir, 'uploads'));
    expect(parts).toContain(running);
    expect(parts).not.toContain(expired);
    expect((await read(tom, keep.id)).toString()).toBe('keep me');
    const trash = (await tom.agent.get('/api/v1/trash')).body.items.map((i: FileItem) => i.id);
    expect(trash).toContain(recent.id);
    expect(trash).not.toContain(stale.id);
    expect(await blobs()).not.toContain(sha('stale trash'));

    // Every version the database knows is on disk with the right content, and nothing is left over
    const { rows } = await server.storage.pool.query('SELECT hash FROM blobs');
    expect((await blobs()).sort()).toEqual(rows.map((r) => r.hash as string).sort());
    for (const { hash } of rows as Array<{ hash: string }>) {
      const file = path.join(server.storage.dataDir, 'blobs', hash.slice(0, 2), hash.slice(2, 4), hash);
      expect(sha(await fs.readFile(file))).toBe(hash);
    }
  });
});

describe('Migrations', () => {
  it('go up once, survive parallel starts, roll back when they fail, and go down', async () => {
    const ids = MIGRATIONS.map((m) => m.id);
    const storage = await createStorage();
    try {
      const all = await Promise.all([migrateUp(storage.pool), migrateUp(storage.pool)]);
      expect(all.flat()).toEqual(ids);
      const broken = [...MIGRATIONS, { id: MIGRATIONS.length + 1, name: 'broken', up: 'CREATE TABLE half (x INT); SELECT * FROM nowhere;', down: '' }];
      await expect(migrateUp(storage.pool, broken)).rejects.toThrow(/nowhere/);
      expect((await storage.pool.query(`SELECT to_regclass('half') AS t`)).rows[0].t).toBeNull();
      expect(await migrateDown(storage.pool, 0)).toEqual([...ids].reverse());
      expect(await migrateUp(storage.pool)).toEqual(ids);
    } finally {
      await storage.remove();
    }
  });
});
