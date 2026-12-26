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
  // Words in half of them, one in all of these
  await server.storage.pool.query(`INSERT INTO texts (hash, words, read_at) SELECT encode(sha256(i::text::bytea), 'hex'), array_to_tsvector(ARRAY['everywhere', 'only' || i, 'w' || i % 1000]), NOW() FROM generate_series(1, ${FILES / 2}) i`);
  await server.storage.pool.query('ANALYZE');
}, 60_000);
afterAll(() => server.close());

it('a folder with very many shared items opens without holding up everybody', async () => {
  await server.storage.pool.query(`INSERT INTO shares (node_id, kind, rights, token_hash, created_by)
    SELECT md5('n' || i)::uuid, 'link', 'view', md5('t' || i), '${tom.id}' FROM generate_series(1, 20000) i`);
  let longest = 0;
  let last = performance.now();
  const pulse = setInterval(() => {
    longest = Math.max(longest, performance.now() - last);
    last = performance.now();
  }, 10);
  const { items } = (await call(tom, 'get', '/files').expect(200)).body as { items: Array<{ access: { link: boolean } }> };
  clearInterval(pulse);
  longest = Math.max(longest, performance.now() - last);
  expect(items.filter((i) => i.access.link)).toHaveLength(20_000);
  expect(longest).toBeLessThan(4000); // It was more than eight seconds for 20,000 items alone; these are 200,000
  await server.storage.pool.query('DELETE FROM shares');
});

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

it('words inside very many files are found in time, also those that are everywhere', async () => {
  for (const [q, count] of [['only777', 50], ['w5', 50], ['everywhere', 50], ['everywhere only99999', 1], ['nowhere', 0]] as const) {
    const from = performance.now();
    const { items } = (await call(tom, 'get', `/search?q=${encodeURIComponent(q)}`).expect(200)).body as { items: unknown[] };
    expect([q, items.length]).toEqual([q, count]);
    expect(performance.now() - from).toBeLessThan(8000);
    console.log(q, Math.round(performance.now() - from), 'ms');
  }
});

it('a tag on very many files stays fast', async () => {
  const id = String((await call(tom, 'post', '/tags', { name: 'half' }).expect(201)).body.id);
  await server.storage.pool.query(`INSERT INTO node_tags SELECT md5('n' || i)::uuid, $1 FROM generate_series(1, ${FILES / 2}) i`, [id]);
  await server.storage.pool.query('ANALYZE node_tags');
  const timed = async (url: string) => {
    const from = performance.now();
    const { items } = (await call(tom, 'get', url).expect(200)).body as { items: Array<{ items: number }> };
    console.log(url, Math.round(performance.now() - from), 'ms');
    expect(performance.now() - from).toBeLessThan(8000);
    return items;
  };
  expect((await timed('/tags'))[0]!.items).toBe(FILES / 2);
  expect(await timed(`/search?tag=${id}`)).toHaveLength(50);
  expect(await timed(`/search?tag=${id}&q=f777`)).toHaveLength(50);
  // Many of them in the trash, each by itself
  await server.storage.pool.query(`INSERT INTO node_tags SELECT md5('n' || i)::uuid, $1 FROM generate_series(${FILES / 2 + 1}, ${FILES}) i`, [id]);
  await server.storage.pool.query(`UPDATE nodes SET trashed_at = NOW() WHERE id IN (SELECT md5('n' || i)::uuid FROM generate_series(1, 100000) i)`);
  expect((await timed('/tags'))[0]!.items).toBe(FILES / 2);
});

it('recent files, details of a large folder and a large trash stay fast', async () => {
  const time = async (url: string) => {
    const from = performance.now();
    const { body } = await call(tom, 'get', url).expect(200);
    return { body, ms: performance.now() - from };
  };
  const newest = await put(tom, 'newest.txt', 'x');
  const recent = await time('/recent');
  expect(recent.body.items[0].id).toBe(newest.id);
  expect(recent.ms).toBeLessThan(1000);
  const box = String((await call(tom, 'post', '/files/folders', { parentId: null, name: 'large' }).expect(201)).body.id);
  await server.storage.pool.query('UPDATE nodes SET trashed_at = NULL');
  await server.storage.pool.query(`UPDATE nodes SET parent_id = $1 WHERE id IN (SELECT md5('n' || i)::uuid FROM generate_series(1, 100000) i)`, [box]);
  const large = await time(`/files/${box}/details`);
  expect(large.body.contents).toEqual({ files: 100_000, folders: 0, bytes: 500_000_000 });
  expect(large.ms).toBeLessThan(3000);
  await call(tom, 'delete', `/files/${box}`).expect(204);
  const trash = await time('/trash');
  expect(trash.body.items).toMatchObject([{ id: box, bytes: 500_000_000 }]);
  expect(trash.ms).toBeLessThan(3000);
  const again = await time('/recent'); // The last changed ones lie in the trash now
  expect(again.body.items[0].id).toBe(newest.id);
  expect(again.ms).toBeLessThan(1000);
  console.info(`recent ${Math.round(recent.ms)} and ${Math.round(again.ms)} ms, details ${Math.round(large.ms)} ms, trash ${Math.round(trash.ms)} ms`);
});

it('a trash with very many separate items stays fast', async () => {
  await server.storage.pool.query(`UPDATE nodes SET trashed_at = NULL`);
  await server.storage.pool.query(`UPDATE nodes SET trashed_at = NOW() WHERE id IN (SELECT md5('n' || i)::uuid FROM generate_series(1, 100000) i)`);
  const box = (await server.storage.pool.query(`SELECT id FROM nodes WHERE name = 'large'`)).rows[0].id as string;
  await call(tom, 'delete', `/files/${box}`).expect(204);
  const from = performance.now();
  const { items } = (await call(tom, 'get', '/trash').expect(200)).body as { items: Array<{ id: string; bytes: number; before: object }> };
  expect(performance.now() - from).toBeLessThan(10_000);
  expect(items).toHaveLength(100_001);
  expect(items.find((i) => i.id === box)).toMatchObject({ bytes: 0, before: { items: 100_000, bytes: 500_000_000 } });
  expect(items.reduce((sum, i) => sum + i.bytes, 0)).toBe(500_000_000);
});
