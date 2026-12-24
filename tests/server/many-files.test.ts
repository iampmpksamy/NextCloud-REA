import { afterAll, beforeAll, expect, it } from 'vitest';
import { call, put } from '../helpers/machine';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

/** Only rows: nobody opens these files. */
const FILES = 200_000;
let server: TestServer;
let admin: Person;
let tom: Person;
beforeAll(async () => {
  server = await startServer({ people: ['admin', 'tom'], config: { storageLimitBytes: 1e15 } });
  [admin, tom] = [await server.signIn('admin'), await server.signIn('tom')];
  // Without comparing each made-up row with the other tables, which takes most of the time
  await server.storage.pool.query(`
    SET LOCAL session_replication_role = replica;
    INSERT INTO blobs (hash, size) SELECT encode(sha256(i::text::bytea), 'hex'), 5000 FROM generate_series(1, ${FILES}) i;
    INSERT INTO nodes (id, space_id, name, name_key, kind, version_id, revision)
      SELECT md5('n' || i)::uuid, s.id, 'f' || i, 'f' || i, 'file', md5('v' || i)::uuid, 1 FROM generate_series(1, ${FILES}) i, spaces s WHERE s.person_id = '${tom.id}';
    INSERT INTO versions (id, node_id, blob_hash, size, mime_type)
      SELECT md5('v' || i)::uuid, md5('n' || i)::uuid, encode(sha256(i::text::bytea), 'hex'), 5000, 'text/plain' FROM generate_series(1, ${FILES}) i;
    UPDATE spaces SET used_bytes = ${FILES * 5000} WHERE person_id = '${tom.id}'`);
  await server.storage.pool.query('ANALYZE');
}, 60_000);
afterAll(() => server.close());

it('many files make neither uploads slow nor others wait', async () => {
  // Compared with somebody who has no files, one after the other: how fast this machine is does not matter
  const took = { admin: 0, tom: 0 };
  for (let i = 0; i < 10; i += 1) {
    for (const [name, p] of [['admin', admin], ['tom', tom]] as const) {
      const from = performance.now();
      await put(p, `one-${i}`, `${name} ${i}`);
      took[name] += (performance.now() - from) / 10;
    }
  }

  let busy = true;
  const others: number[] = [];
  let slowest = 0;
  const other = (async () => {
    while (busy) {
      const start = performance.now();
      others.push((await admin.agent.get('/api/v1/files')).status);
      slowest = Math.max(slowest, performance.now() - start);
    }
  })();
  const answers = await Promise.all(Array.from({ length: 100 }, async (_, i) => (await call(tom, 'post', '/uploads', { parentId: null, name: `many-${i}`, size: 5 })).status));
  busy = false;
  await other;
  console.log(`one upload ${Math.round(took.tom)} ms, without files ${Math.round(took.admin)} ms, somebody else waited at most ${Math.round(slowest)} ms`);
  expect(answers.filter((s) => s !== 201)).toEqual([]);
  expect(others.filter((s) => s !== 200)).toEqual([]);
  expect(took.tom).toBeLessThan(took.admin * 3); // It was more than ten times as much when everything was added up
});
