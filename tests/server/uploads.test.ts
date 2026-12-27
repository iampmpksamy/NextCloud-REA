import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FileItem, UnfinishedUpload } from '@dainas/shared-types';
import { Database } from '../../apps/api/src/database/database.service';
import { BlobStore } from '../../apps/api/src/modules/files/blob-store';
import { numberedName } from '../../apps/api/src/modules/files/files.service';
import { startServer, type Person, type TestServer } from '../helpers/test-server';

const sha = (data: Buffer | string) => crypto.createHash('sha256').update(data).digest('hex');

describe('Uploads under attack and after accidents', () => {
  let server: TestServer;
  let tom: Person;
  let lena: Person;
  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'], config: { storageLimitBytes: 60_000_000 } });
    tom = await server.signIn('tom');
    lena = await server.signIn('lena');
  });
  afterAll(() => server.close());

  const call = (p: Person, method: 'post' | 'put' | 'delete', url: string) =>
    p.agent[method](`/api/v1${url}`).set('X-CSRF-Token', p.csrf);
  const start = (p: Person, name: string, size: number, more: object = {}) =>
    call(p, 'post', '/uploads').send({ parentId: null, name, size, ...more });
  const begin = async (p: Person, name: string, size: number, more: object = {}) =>
    (await start(p, name, size, more).expect(201)).body.id as string;
  const send = (p: Person, id: string, offset: number, data: Buffer) =>
    call(p, 'put', `/uploads/${id}?offset=${offset}`).set('Content-Type', 'application/octet-stream').send(data);
  const complete = (p: Person, id: string, data: Buffer | string, more: object = {}) =>
    call(p, 'post', `/uploads/${id}/complete`).send({ sha256: sha(data), ...more });
  const put = async (p: Person, name: string, data: Buffer, more: object = {}): Promise<FileItem> => {
    const id = await begin(p, name, data.length, more);
    await send(p, id, 0, data).expect(200);
    return (await complete(p, id, data).expect(200)).body;
  };
  const names = async (p: Person) =>
    ((await p.agent.get('/api/v1/files').expect(200)).body.items as FileItem[]).map((i) => `${i.kind} ${i.name}`);

  it('does not swallow a file that has the name of a folder', async () => {
    await call(tom, 'post', '/files/folders').send({ parentId: null, name: 'build' }).expect(201);
    const data = Buffer.from('important');
    const id = await begin(tom, 'Build', data.length);
    await send(tom, id, 0, data).expect(200);
    const taken = await complete(tom, id, data).expect(409);
    expect(taken.body).toMatchObject({ code: 'NAME_TAKEN', details: { existing: { kind: 'folder' } } });
    expect((await complete(tom, id, data, { name: 'build.txt' }).expect(200)).body.kind).toBe('file');
    expect(await names(tom)).toEqual(['folder build', 'file build.txt']);
  });

  it('protects content that somebody else has too, while an upload of it is being finished', async () => {
    const data = crypto.randomBytes(3_000_000);
    const hers = await put(lena, 'shared.bin', data);

    const id = await begin(tom, 'mine.bin', data.length);
    await send(tom, id, 0, data.subarray(0, 2_000_000)).expect(200);
    const store = server.app.get(BlobStore);
    const seal = store.seal.bind(store);
    // The last bytes, and one too many, arrive while the server computes the checksum
    let late: Promise<{ status: number }> | undefined;
    const spy = vi.spyOn(store, 'seal').mockImplementationOnce(async (...args) => {
      late = Promise.resolve(send(tom, id, 2_000_000, Buffer.concat([data.subarray(2_000_000), Buffer.from('x')])));
      expect((await late).status).toBe(409);
      return seal(...args);
    });
    await complete(tom, id, data).expect(409); // Not complete: nothing slipped in
    expect(late).toBeDefined();
    spy.mockRestore();

    const cancelling = vi.spyOn(store, 'adopt').mockImplementationOnce(async (...args) => {
      await call(tom, 'delete', `/uploads/${id}`).expect(409); // Nor can it be cancelled half way
      return BlobStore.prototype.adopt.apply(store, args);
    });
    await send(tom, id, 2_000_000, data.subarray(2_000_000)).expect(200);
    await complete(tom, id, data).expect(200);
    cancelling.mockRestore();
    const file = path.join(server.storage.dataDir, 'blobs', hers.sha256!.slice(0, 2), hers.sha256!.slice(2, 4), hers.sha256!);
    expect(sha(await fs.readFile(file))).toBe(hers.sha256);
  });

  it('gives the same answer again when the first one got lost', async () => {
    const data = Buffer.from('answer lost on the way');
    const id = await begin(tom, 'once.txt', data.length);
    await send(tom, id, 0, data).expect(200);
    const first = (await complete(tom, id, data).expect(200)).body;
    expect((await tom.agent.get(`/api/v1/uploads/${id}`).expect(200)).body.received).toBe(data.length);
    expect((await complete(tom, id, data).expect(200)).body).toEqual(first);
    expect((await complete(tom, id, 'something else').expect(409)).body.code).toBe('ALREADY_FINISHED');
    await complete(lena, id, data).expect(404);
    await call(tom, 'delete', `/uploads/${id}`).expect(204); // Too late: the file stays
    expect((await names(tom)).filter((n) => n.includes('once'))).toEqual(['file once.txt']);
    await tom.agent.get(`/api/v1/files/${first.id}/content`).expect(200);
  });

  it('continues after a crash between moving the file and the commit', async () => {
    const data = crypto.randomBytes(100_000);
    const id = await begin(tom, 'crash.bin', data.length);
    await send(tom, id, 0, data).expect(200);
    const store = server.app.get(BlobStore);
    const spy = vi.spyOn(store, 'adopt').mockImplementationOnce(async (...args) => {
      await BlobStore.prototype.adopt.apply(store, args);
      throw new Error('power failure');
    });
    await complete(tom, id, data).expect(500);
    spy.mockRestore();
    expect((await names(tom)).some((n) => n.includes('crash'))).toBe(false);
    expect((await tom.agent.get(`/api/v1/uploads/${id}`).expect(200)).body.received).toBe(data.length);
    const done = (await complete(tom, id, data).expect(200)).body as FileItem;
    const body = await tom.agent.get(`/api/v1/files/${done.id}/content`).buffer(true).expect(200);
    expect(sha(body.body as Buffer)).toBe(sha(data));
  });

  it('stays up when the database goes away in the middle of a change', async () => {
    const data = Buffer.from('written while the database dies');
    const id = await begin(tom, 'survivor.txt', data.length);
    await send(tom, id, 0, data).expect(200);
    const uncaught = vi.fn();
    process.prependListener('uncaughtException', uncaught);
    const store = server.app.get(BlobStore);
    // Between two queries nobody waits for the connection, so its error reaches the process
    const spy = vi.spyOn(store, 'adopt').mockImplementationOnce(async (...args) => {
      await server.storage.pool.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()'
      );
      await new Promise((r) => setTimeout(r, 200));
      return BlobStore.prototype.adopt.apply(store, args);
    });
    try {
      expect((await complete(tom, id, data).expect(503)).body.code).toBe('DATABASE_UNAVAILABLE');
      expect(uncaught).not.toHaveBeenCalled();
    } finally {
      process.removeListener('uncaughtException', uncaught);
      spy.mockRestore();
    }
    await complete(tom, id, data).expect(200);
  });

  it('counts announced uploads, so that one person cannot fill the disk with unfinished ones', async () => {
    const full = await start(tom, 'huge.bin', 60_000_000).expect(507);
    expect(full.body.code).toBe('NEEDS_BACKUP');
    const first = await begin(tom, 'half.bin', 30_000_000);
    await start(lena, 'other-half.bin', 30_000_000).expect(507); // Reserved, though nothing has arrived
    await call(tom, 'delete', `/uploads/${first}`).expect(204);
    await call(lena, 'delete', `/uploads/${await begin(lena, 'other-half.bin', 30_000_000)}`).expect(204);

    const store = server.app.get(BlobStore);
    const free = vi.spyOn(store, 'freeBytes').mockResolvedValue(1000);
    try {
      const id = await begin(tom, 'fits.bin', 800);
      expect((await start(lena, 'too-much.bin', 300).expect(507)).body.code).toBe('DISK_FULL');
      free.mockResolvedValue(100); // Something else has filled the disk since
      expect((await send(tom, id, 0, Buffer.alloc(800)).expect(507)).body.code).toBe('DISK_FULL');
      await call(tom, 'delete', `/uploads/${id}`).expect(204);
    } finally {
      free.mockRestore();
    }
  });

  it('gives the space of a forgotten upload to others, and asks again when it goes on', async () => {
    const data = Buffer.alloc(100, 'a');
    const id = await begin(tom, 'forgotten.bin', 40_000_000);
    await send(tom, id, 0, data).expect(200);
    expect((await start(lena, 'waiting.bin', 40_000_000).expect(507)).body.code).toBe('NEEDS_BACKUP');
    await server.storage.pool.query(`UPDATE uploads SET touched_at = NOW() - INTERVAL '61 minutes' WHERE id = $1`, [id]);
    const hers = await begin(lena, 'waiting.bin', 40_000_000);
    // Coming back while somebody else uses the space
    expect((await send(tom, id, 100, data).expect(507)).body.code).toBe('NEEDS_BACKUP');
    await call(lena, 'delete', `/uploads/${hers}`).expect(204);
    expect((await send(tom, id, 100, data).expect(200)).body.received).toBe(200);
    await start(lena, 'waiting.bin', 40_000_000).expect(507); // Reserved again
    await call(tom, 'delete', `/uploads/${id}`).expect(204);
  });

  it('can be begun twice with the same ID, and give nothing to others who know it', async () => {
    const id = crypto.randomUUID();
    const data = Buffer.from('begun twice');
    const both = await Promise.all([start(tom, 'twice.txt', data.length, { id }), start(tom, 'twice.txt', data.length, { id })]);
    expect(both.map((r) => [r.status, r.body.id])).toEqual([[201, id], [201, id]]);
    await send(tom, id, 0, data.subarray(0, 4)).expect(200);
    expect((await start(tom, 'twice.txt', data.length, { id }).expect(201)).body.received).toBe(4);
    for (const [p, name, size] of [[lena, 'twice.txt', data.length], [tom, 'other.txt', data.length], [tom, 'twice.txt', 5]] as const) {
      expect((await start(p, name, size, { id }).expect(409)).body.code).toBe('ID_TAKEN');
    }
    expect((await server.storage.pool.query('SELECT 1 FROM uploads WHERE name = $1', ['twice.txt'])).rowCount).toBe(1);
    // Also not to somebody who may write into the same folder
    const folder = (await call(tom, 'post', '/files/folders').send({ parentId: null, name: 'together' }).expect(201)).body.id as string;
    await call(tom, 'post', '/shares').send({ kind: 'person', itemId: folder, userId: lena.id, rights: 'edit' }).expect(201);
    const shared = { id: crypto.randomUUID(), parentId: folder };
    await start(tom, 'shared.txt', data.length, shared).expect(201);
    expect((await start(lena, 'shared.txt', data.length, shared).expect(409)).body.code).toBe('ID_TAKEN');
    await call(tom, 'delete', `/uploads/${shared.id}`).expect(204);
    await send(tom, id, 4, data.subarray(4)).expect(200);
    await complete(tom, id, data).expect(200);
    await start(tom, 'twice.txt', data.length, { id }).expect(409); // Finished: the ID is used up
    await start(tom, 'x', 1, { id: 'nonsense' }).expect(400);
  });

  it('lists what a browser has begun, to its owner only, and only where they may still upload', async () => {
    const list = async (p: Person) => (await p.agent.get('/api/v1/uploads').expect(200)).body.items as UnfinishedUpload[];
    const json = (p: Person, method: 'post' | 'patch' | 'put', url: string, body: object) => p.agent[method](`/api/v1${url}`).set('X-CSRF-Token', p.csrf).send(body);
    for (const p of [tom, lena]) for (const u of await list(p)) await call(p, 'delete', `/uploads/${u.id}`).expect(204);
    const modifiedAt = '2026-05-04T03:02:01.123Z';
    const top = await begin(tom, 'video.bin', 1000, { modifiedAt });
    await send(tom, top, 0, crypto.randomBytes(300)).expect(200);
    const box = (await json(tom, 'post', '/files/folders', { parentId: null, name: 'Tom only' }).expect(201)).body.id as string;
    const share = (await json(tom, 'post', '/shares', { kind: 'person', itemId: box, userId: lena.id, rights: 'edit' }).expect(201)).body.id as string;
    const guest = await begin(lena, 'for tom.bin', 10, { parentId: box });
    expect(await list(tom)).toMatchObject([{ id: top, name: 'video.bin', size: 1000, received: 300, modifiedAt, spaceId: null, parentId: null, fileId: null, where: 'My files', active: true }]);
    expect(await list(lena)).toMatchObject([{ id: guest, parentId: box, where: 'Tom only' }]);
    await server.storage.pool.query(`UPDATE uploads SET touched_at = NOW() - INTERVAL '3 minutes'`);
    expect((await list(tom))[0]!.active).toBe(false);
    // An app looks after its own
    await server.storage.pool.query('UPDATE uploads SET by_browser = FALSE WHERE id = $1', [top]);
    expect(await list(tom)).toEqual([]);
    await server.storage.pool.query('UPDATE uploads SET by_browser = TRUE WHERE id = $1', [top]);
    // Only for viewing now: neither the upload nor the name of the folder
    await server.storage.pool.query(`UPDATE shares SET rights = 'view' WHERE id = $1`, [share]);
    expect(await list(lena)).toEqual([]);
    await server.storage.pool.query(`UPDATE shares SET rights = 'edit' WHERE id = $1`, [share]);
    const inside = await begin(tom, 'inside.bin', 10, { parentId: box });
    await call(tom, 'delete', `/files/${box}`).expect(204);
    for (const p of [tom, lena]) expect((await list(p)).map((u) => u.id)).not.toContain(p === tom ? inside : guest);
    await call(tom, 'delete', `/uploads/${top}`).expect(204);
    expect(await list(tom)).toEqual([]);
    await call(tom, 'delete', `/uploads/${inside}`).expect(204);
  });

  it('allows a limited number of open uploads', async () => {
    const db = server.app.get(Database);
    await db.query(
      `INSERT INTO uploads (user_id, space_id, name, size, expires_at)
       SELECT $1, s.id, 'x' || n, 0, NOW() + INTERVAL '1 day' FROM spaces s, generate_series(1, 200) n WHERE s.person_id = $1`,
      [lena.id]
    );
    expect((await start(lena, 'one-more.txt', 1).expect(429)).body.code).toBe('TOO_MANY_UPLOADS');
    await begin(tom, 'not-affected.txt', 1);
    await db.query('DELETE FROM uploads WHERE user_id = $1', [lena.id]);
  });

  it('numbers names without breaking them', () => {
    expect(numberedName('Plan.txt', 2, true)).toBe('Plan (2).txt');
    expect(numberedName('v1.2 notes', 3, false)).toBe('v1.2 notes (3)');
    const long = numberedName(`${'😀'.repeat(62)}.txt`, 12, true);
    expect(Buffer.byteLength(long)).toBeLessThanOrEqual(255);
    expect(long).toMatch(/^(😀)+ \(12\)\.txt$/u);
    expect(Buffer.byteLength(numberedName(`a.${'b'.repeat(253)}`, 2, true))).toBeLessThanOrEqual(255);
  });
});
