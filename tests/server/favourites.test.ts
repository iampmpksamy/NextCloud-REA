import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SearchHit } from '@dainas/shared-types';
import { call, machine, type Machine, newest, put } from '../helpers/machine';
import type { Person } from '../helpers/test-server';

describe('Favourites', () => {
  let m: Machine;
  let tom: Person;
  let lena: Person;
  beforeAll(async () => {
    m = await machine(['admin', 'tom', 'lena']);
    [tom, lena] = [await m.server.signIn('tom'), await m.server.signIn('lena')];
  });
  afterAll(() => m.close());

  const folder = async (p: Person, name: string, parentId: string | null = null, more: object = {}) => String((await call(p, 'post', '/files/folders', { parentId, name, ...more }).expect(201)).body.id);
  const mark = (p: Person, id: string) => call(p, 'put', `/files/${id}/favourite`);
  const hits = async (p: Person) => (await call(p, 'get', '/favourites').expect(200)).body.items as SearchHit[];
  const marked = async (p: Person) => (await hits(p)).map((h) => h.name);
  const inList = async (p: Person, query = '') => ((await call(p, 'get', `/files${query}`).expect(200)).body.items as SearchHit[]).filter((i) => i.favourite).map((i) => i.name);
  const clear = () => m.server.storage.pool.query('DELETE FROM favourites');

  it('are shown in the list, in the search and on their own page, folders first, only for this person', async () => {
    const trip = await folder(tom, 'trip');
    const file = await put(tom, 'a plan.txt', 'plan', { parentId: trip });
    await put(tom, 'another.txt', 'x');
    await mark(tom, file.id).expect(204);
    await mark(tom, file.id).expect(204);
    await mark(tom, trip).expect(204);
    expect(await hits(tom)).toMatchObject([{ name: 'trip', favourite: true, folders: [] }, { name: 'a plan.txt', by: null, space: { kind: 'personal' }, folders: [{ id: trip, name: 'trip' }] }]);
    expect(Object.keys((await hits(tom))[1]!.folders[0]!)).toEqual(['id', 'name']);
    expect(await inList(tom)).toEqual(['trip']);
    expect(await inList(tom, `?folder=${trip}`)).toEqual(['a plan.txt']);
    const found = (await call(tom, 'get', '/search?q=an').expect(200)).body.items as SearchHit[];
    expect(found.map((h) => [h.name, h.favourite ?? false]).sort()).toEqual([['a plan.txt', true], ['another.txt', false]]);
    expect(await marked(lena)).toEqual([]);

    await call(tom, 'delete', `/files/${trip}/favourite`).expect(204);
    await call(tom, 'delete', `/files/${trip}/favourite`).expect(204);
    expect(await marked(tom)).toEqual(['a plan.txt']);
    await clear();
  });

  it('give no access, and vanish together with it', async () => {
    const outer = await folder(tom, 'outer secret');
    const inner = await folder(tom, 'inner', outer);
    const file = await put(tom, 'deep.txt', 'deep', { parentId: inner });
    expect((await mark(lena, file.id)).status).toBe(404);
    expect((await mark(lena, crypto.randomUUID())).status).toBe(404);
    const share = (await call(tom, 'post', '/shares', { kind: 'person', itemId: inner, userId: lena.id, rights: 'view' }).expect(201)).body;
    await mark(lena, file.id).expect(204);
    await mark(lena, inner).expect(204);
    const [first, second] = await hits(lena);
    expect(first).toMatchObject({ name: 'inner', parentId: null, by: 'tom', space: null, folders: [] });
    expect(second).toMatchObject({ name: 'deep.txt', by: 'tom', folders: [{ name: 'inner' }] });
    expect(JSON.stringify(await hits(lena))).not.toMatch(/outer secret/);
    expect(await inList(tom, `?folder=${inner}`)).toEqual([]); // Tom does not learn it
    await call(tom, 'delete', `/shares/${share.id}`).expect(204);
    expect(await marked(lena)).toEqual([]);
    expect((await call(lena, 'get', `/files/${file.id}`)).status).toBe(404);
    // The mark itself can still be taken away
    await call(lena, 'delete', `/files/${file.id}/favourite`).expect(204);
    expect((await call(lena, 'delete', `/files/${file.id}/favourite`)).status).toBe(404);
    await clear();
  });

  it('stay with an item that moves, wait while it is in the trash, and end when it is deleted for good', async () => {
    const box = await folder(tom, 'box');
    const file = await put(tom, 'moving.txt', 'm', { parentId: box });
    await mark(tom, file.id).expect(204);
    await call(tom, 'delete', `/files/${box}`).expect(204);
    expect(await marked(tom)).toEqual([]);
    await call(tom, 'post', `/trash/${box}/restore`).expect(200);
    expect(await marked(tom)).toEqual(['moving.txt']);
    const work = (await call(tom, 'post', '/workspaces', { name: 'Team', kind: 'business' }).expect(201)).body.id;
    const there = (await call(tom, 'patch', `/files/${file.id}`, { parentId: null, spaceId: work }).expect(200)).body;
    expect(there.id).not.toBe(file.id);
    expect(await hits(tom)).toMatchObject([{ id: there.id, space: { name: 'Team' } }]);
    await call(tom, 'delete', `/files/${there.id}`).expect(204);
    await call(tom, 'delete', `/trash/${there.id}`).expect(200);
    expect((await m.server.storage.pool.query('SELECT * FROM favourites')).rows).toEqual([]);
  });

  it('have an upper limit', async () => {
    const all = await folder(tom, 'full of marks');
    const last = await folder(tom, 'one too many');
    await m.server.storage.pool.query(
      `WITH made AS (INSERT INTO nodes (space_id, parent_id, name, name_key, kind, revision) SELECT space_id, id, 'n' || i, 'n' || i, 'folder', 1 FROM nodes, generate_series(1, 1000) i WHERE id = $1 RETURNING id)
       INSERT INTO favourites SELECT $2, id FROM made`,
      [all, tom.id]
    );
    expect((await mark(tom, last).expect(422)).body.code).toBe('TOO_MANY_FAVOURITES');
    expect(await hits(tom)).toHaveLength(1000);
    // Marks of what she cannot open any more do not count against her
    const share = (await call(tom, 'post', '/shares', { kind: 'person', itemId: all, userId: lena.id, rights: 'view' }).expect(201)).body;
    await m.server.storage.pool.query('INSERT INTO favourites SELECT $1, node_id FROM favourites WHERE user_id = $2', [lena.id, tom.id]);
    const own = await folder(lena, 'her own');
    await mark(lena, own).expect(422);
    await call(tom, 'delete', `/shares/${share.id}`).expect(204);
    await mark(lena, own).expect(204);
    expect(await marked(lena)).toEqual(['her own']);
    // The trash can give them back
    await call(tom, 'delete', `/files/${all}`).expect(204);
    await mark(tom, last).expect(422);
    await call(tom, 'post', `/trash/${all}/restore`).expect(200);
    expect(await hits(tom)).toHaveLength(1000);
    await clear();
  });

  it('are not given to something that is deleted or moved at this moment', async () => {
    for (let i = 0; i < 15; i += 1) {
      const id = await folder(tom, `quick ${i}`);
      await call(tom, 'delete', `/files/${id}`).expect(204);
      await call(tom, 'post', `/trash/${id}/restore`).expect(200);
      const gone = call(tom, 'delete', `/files/${id}`).then(() => call(tom, 'delete', `/trash/${id}`));
      await Promise.all([gone, ...Array.from({ length: 6 }, (_, n) => new Promise((r) => setTimeout(r, n * 4)).then(() => mark(tom, id)))]);
    }
    expect((await m.server.storage.pool.query('SELECT 1 FROM favourites f JOIN nodes n ON n.id = f.node_id WHERE n.purged_at IS NOT NULL')).rowCount).toBe(0);
    await clear();
  });

  it('survive going back to a backup and putting the server back', async () => {
    const [old, gone, unmarked] = [await put(tom, 'old.txt', 'old'), await put(tom, 'deleted later.txt', 'gone'), await put(tom, 'no more.txt', 'n')];
    await mark(tom, gone.id).expect(204);
    await mark(tom, unmarked.id).expect(204);
    expect(await m.job(m.admin, 'post', '/admin/backups')).toMatchObject({ state: 'done' });
    await call(tom, 'delete', `/files/${gone.id}`).expect(204);
    await call(tom, 'delete', `/trash/${gone.id}`).expect(200);
    await call(tom, 'delete', `/files/${unmarked.id}/favourite`).expect(204);
    const young = await put(tom, 'young.txt', 'young');
    for (const f of [old, young]) await mark(tom, f.id).expect(204);
    expect(await marked(tom)).toEqual(['old.txt', 'young.txt']);

    expect(await m.job(m.admin, 'post', '/admin/restores', { name: await newest(m) })).toMatchObject({ state: 'done' });
    expect(await m.job(m.admin, 'post', '/admin/restores/copy/promote', { confirm: 'localhost:4200' })).toMatchObject({ state: 'done', error: null });
    tom = await m.server.signIn('tom');
    expect(await marked(tom)).toEqual(['deleted later.txt', 'old.txt']);

    const admin = await m.server.signIn('admin');
    expect(await m.job(admin, 'post', '/admin/restores/replaced/promote', { confirm: 'localhost:4200' })).toMatchObject({ state: 'done', error: null });
    tom = await m.server.signIn('tom');
    expect(await marked(tom)).toEqual(['old.txt', 'young.txt']);
  });
});
