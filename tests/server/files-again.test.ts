import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FilesService } from '../../apps/api/src/modules/files/files.service';
import { call, names, put } from '../helpers/machine';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

describe('Files, looked at once more', () => {
  let server: TestServer; let tom: Person;
  beforeAll(async () => { server = await startServer({ people: ['admin', 'tom'] }); tom = await server.signIn('tom'); });
  afterAll(() => server.close());
  const folder = async (name: string, parentId: string | null = null, more: object = {}) => (await call(tom, 'post', '/files/folders', { parentId, name, ...more }).expect(201)).body.id as string;

  it('an upload that is begun again with its ID does not quietly keep another folder', async () => {
    const [a, b] = [await folder('A'), await folder('B')];
    const id = crypto.randomUUID();
    await call(tom, 'post', '/uploads', { id, parentId: a, name: 'x.txt', size: 3 }).expect(201);
    await call(tom, 'post', '/uploads', { id, parentId: a, name: 'x.txt', size: 3 }).expect(201); // The answer got lost
    const other = await call(tom, 'post', '/uploads', { id, parentId: b, name: 'x.txt', size: 3 }).expect(409);
    expect(other.body.code).toBe('ID_TAKEN');
  });

  it('the clean-up leaves alone what was restored and thrown away again meanwhile', async () => {
    const early = await put(tom, 'early.txt', 'early');
    const mine = await put(tom, 'mine.txt', 'mine');
    for (const f of [early, mine]) await call(tom, 'delete', `/files/${f.id}`).expect(204);
    await server.storage.pool.query(`UPDATE nodes SET trashed_at = NOW() - INTERVAL '31 days' WHERE id = ANY($1::uuid[])`, [[early.id, mine.id]]);
    const files = server.app.get(FilesService) as unknown as { removeUnused(h: string[]): Promise<boolean>; cleanUp(): Promise<void> };
    const real = files.removeUnused.bind(files);
    let left = '';
    const spy = vi.spyOn(files, 'removeUnused').mockImplementationOnce(async (h) => {
      const { rows } = await server.storage.pool.query('SELECT id FROM nodes WHERE id = ANY($1::uuid[]) AND purged_at IS NULL', [[early.id, mine.id]]);
      left = rows[0].id;
      await call(tom, 'post', `/trash/${left}/restore`).expect(200);
      await call(tom, 'delete', `/files/${left}`).expect(204);
      return real(h);
    });
    await files.cleanUp(); spy.mockRestore();
    const { rows } = await server.storage.pool.query('SELECT trashed_at, purged_at FROM nodes WHERE id = $1', [left]);
    expect(rows[0].purged_at).toBeNull();
  });

  it('deleting a folder for good does not take what was in the trash by itself', async () => {
    const ws = (await call(tom, 'post', '/workspaces', { name: 'W', kind: 'family' }).expect(201)).body.id;
    const r = await folder('R'); const f = await folder('F', r);
    const c = await put(tom, 'c.txt', 'only copy', { parentId: f });
    await call(tom, 'delete', `/files/${c.id}`).expect(204);
    await call(tom, 'patch', `/files/${f}`, { parentId: null, spaceId: ws }).expect(200);
    await call(tom, 'delete', `/files/${r}`).expect(204);
    await call(tom, 'delete', `/trash/${r}`).expect(200);
    const after = (await call(tom, 'get', '/trash').expect(200)).body.items.map((i: { name: string }) => i.name);
    expect(after).toContain('c.txt');
    await call(tom, 'post', `/trash/${c.id}/restore`).expect(409); // Its folder is gone
    await call(tom, 'post', `/trash/${c.id}/restore`, { parentId: null }).expect(200);
    expect(await names(tom)).toContain('c.txt');
  });

  it('a batch replaces only what the person was asked about, however the ID is written', async () => {
    const [from, to] = [await folder('From'), await folder('To')];
    const mine = await put(tom, 'same.txt', 'mine', { parentId: from });
    const seen = await put(tom, 'same.txt', 'seen', { parentId: to });
    await call(tom, 'patch', `/files/${seen.id}`, { name: 'seen before.txt' }).expect(200);
    await put(tom, 'same.txt', 'came later', { parentId: to });
    const { body } = await call(tom, 'post', '/files/batch', { action: 'move', ids: [mine.id.toUpperCase()], parentId: to, taken: 'replace', replaces: { [mine.id.toUpperCase()]: seen.id } }).expect(200);
    expect(body.items[0].error.code).toBe('NAME_TAKEN');
  });

  it('a name is found by the index, also with very many files', async () => {
    const { pool } = server.storage;
    const { rows: [space] } = await pool.query('SELECT id FROM spaces WHERE person_id = $1', [tom.id]);
    const [big, small] = [await folder('big'), await folder('small')];
    const fill = (parent: string, name: string, first: number, last: number) =>
      pool.query(`INSERT INTO nodes (space_id, parent_id, name, name_key, kind, revision) SELECT $1, $2, format($3, i), format($3, i), 'folder', 1 FROM generate_series($4::int, $5::int) i`, [space.id, parent, name, first, last]);
    await fill(big, 'f%s', 1, 100_000);
    await fill(small, 'x (%s).txt', 2, 400);
    await pool.query('ANALYZE nodes');
    const x = await put(tom, 'x.txt', 'x', { parentId: small });
    const begin = Date.now();
    const { body } = await call(tom, 'post', '/files/batch', { action: 'copy', ids: [x.id], parentId: small, taken: 'number' }).expect(200);
    expect(body.items[0].item.name).toBe('x (401).txt');
    expect(Date.now() - begin).toBeLessThan(2500); // Without the index about eight seconds
  }, 60_000);
});
