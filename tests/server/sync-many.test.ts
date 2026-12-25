import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Space } from '@dainas/shared-types';
import { call } from '../helpers/machine';
import { SyncClient } from '../helpers/sync-client';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

/** Only rows: nobody opens these files. 1000 folders with 200 files each; the first ten folders lie in a shared one. */
const FILES = 200_000;
let server: TestServer;
let tom: Person;
let lena: Person;
let space: string;
let shared: string;
beforeAll(async () => {
  server = await startServer({ people: ['admin', 'tom', 'lena'], config: { storageLimitBytes: 1e15 } });
  [tom, lena] = [await server.signIn('tom'), await server.signIn('lena')];
  space = ((await call(tom, 'get', '/spaces').expect(200)).body.items as Space[])[0]!.id;
  shared = String((await call(tom, 'post', '/files/folders', { parentId: null, name: 'shared' }).expect(201)).body.id);
  await server.storage.pool.query(`
    SET LOCAL session_replication_role = replica;
    INSERT INTO blobs (hash, size) VALUES (repeat('a', 64), 0);
    INSERT INTO nodes (id, space_id, parent_id, name, name_key, kind, revision)
      SELECT md5('d' || i)::uuid, '${space}', CASE WHEN i <= 10 THEN '${shared}'::uuid END, 'd' || i, 'd' || i, 'folder', 1 FROM generate_series(1, 1000) i;
    INSERT INTO nodes (id, space_id, parent_id, name, name_key, kind, version_id, revision)
      SELECT md5('n' || i)::uuid, '${space}', md5('d' || (1 + i % 1000))::uuid, 'f' || i, 'f' || i, 'file', md5('v' || i)::uuid, 1 + i / 100 FROM generate_series(1, ${FILES}) i;
    INSERT INTO versions (id, node_id, blob_hash, size, mime_type)
      SELECT md5('v' || i)::uuid, md5('n' || i)::uuid, repeat('a', 64), 0, 'text/plain' FROM generate_series(1, ${FILES}) i;
    UPDATE spaces SET revision = 3000 WHERE id = '${space}'`);
  await server.storage.pool.query('ANALYZE');
  await call(tom, 'post', '/shares', { kind: 'person', itemId: shared, userId: lena.id, rights: 'view' }).expect(201);
}, 60_000);
afterAll(() => server.close());

it('a new device learns very many files, and a small change stays small', async () => {
  const timed = async (work: () => Promise<unknown>) => {
    const from = performance.now();
    await work();
    return Math.round(performance.now() - from);
  };
  const [owner, guest] = [new SyncClient(tom, { type: 'space', id: space }), new SyncClient(lena, { type: 'share', id: shared })];
  const all = await timed(() => owner.pull());
  const part = await timed(() => guest.pull());
  expect(owner.known.size).toBe(FILES + 1001);
  expect(guest.known.size).toBe(2011);

  // A big folder comes back from the trash: many changes under one number
  await server.storage.pool.query(`UPDATE nodes SET parent_id = md5('d11')::uuid WHERE id IN (SELECT md5('d' || i)::uuid FROM generate_series(12, 500) i)`);
  const big = await server.storage.pool.query(`SELECT md5('d11')::uuid AS id`).then((r) => String(r.rows[0].id));
  await call(tom, 'delete', `/files/${big}`).expect(204);
  await owner.pull();
  await call(tom, 'post', `/trash/${big}/restore`).expect(200);
  let answers = 0;
  const back = await timed(async () => (answers = await owner.pull()));
  expect(answers).toBeGreaterThan(150);
  expect(Math.max(...owner.answers.map((a) => a.changes.length))).toBe(500);

  const elsewhere = await timed(() => guest.pull()); // Nothing of it is for the guest, but all of it is looked at

  await call(tom, 'patch', `/files/${big}`, { name: 'one small change' }).expect(200);
  const one = await timed(() => owner.pull());
  const other = await timed(() => guest.pull());
  console.log(`all ${all} ms, a small shared folder among them ${part} ms, a large folder again ${back} ms, for the guest ${elsewhere} ms, one change ${one} ms, for the guest ${other} ms`);
  expect(owner.answers.at(-1)!.changes).toHaveLength(1);
  expect(guest.answers.at(-1)!.changes).toEqual([]);
  expect(all).toBeLessThan(60_000);
  expect(part).toBeLessThan(60_000);
  expect(elsewhere).toBeLessThan(12_000); // It was 22 seconds
  expect(Math.max(one, other)).toBeLessThan(1000);
}, 120_000);
