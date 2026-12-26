import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileItem, SearchHit, Tag } from '@dainas/shared-types';
import { call, machine, type Machine, newest, put } from '../helpers/machine';
import { PASSWORD, type Person } from '../helpers/test-server';

describe('Tags', () => {
  let m: Machine;
  let tom: Person;
  let lena: Person;
  let mira: Person;
  let team: string;
  beforeAll(async () => {
    m = await machine(['admin', 'tom', 'lena', 'mira']);
    [tom, lena, mira] = [await m.server.signIn('tom'), await m.server.signIn('lena'), await m.server.signIn('mira')];
    team = (await call(tom, 'post', '/workspaces', { name: 'Team', kind: 'business' }).expect(201)).body.id;
    await call(tom, 'post', `/workspaces/${team}/members`, { username: 'lena', role: 'member' }).expect(201);
  });
  afterAll(() => m.close());

  const make = async (p: Person, name: string, spaceId?: string) => String((await call(p, 'post', '/tags', { name, ...(spaceId ? { spaceId } : {}) }).expect(201)).body.id);
  const assign = (p: Person, ids: string[], add: string[], remove: string[] = []) => call(p, 'post', '/tags/assign', { ids, add, remove });
  const list = async (p: Person) => (await call(p, 'get', '/tags').expect(200)).body.items as Tag[];
  const withTag = async (p: Person, tag: string, more = '') => ((await call(p, 'get', `/search?tag=${tag}${more}`).expect(200)).body.items as SearchHit[]).map((i) => i.name).sort();
  const shown = async (p: Person, query: string, name: string) => (((await call(p, 'get', `/files${query}`).expect(200)).body.items as FileItem[]).find((i) => i.name === name)?.tags ?? null)?.map((t) => t.name) ?? null;
  const folder = async (p: Person, name: string, more: object = {}) => String((await call(p, 'post', '/files/folders', { parentId: null, name, ...more }).expect(201)).body.id);

  it('mark items, are shown in every list, and find them again', async () => {
    const [invoice, family] = [await make(tom, 'Invoice'), await make(tom, 'குடும்பம்')];
    const box = await folder(tom, 'box');
    const [a, b] = [await put(tom, 'a.txt', 'a'), await put(tom, 'b.txt', 'b', { parentId: box })];
    await assign(tom, [a.id, b.id, box], [invoice, family]).expect(204);
    await assign(tom, [a.id], [invoice], [family]).expect(204);
    expect(await shown(tom, '', 'a.txt')).toEqual(['Invoice']);
    expect(await shown(tom, '', 'box')).toEqual(['Invoice', 'குடும்பம்']);
    expect(await withTag(tom, invoice)).toEqual(['a.txt', 'b.txt', 'box']);
    expect(await withTag(tom, family)).toEqual(['b.txt', 'box']);
    expect(await withTag(tom, invoice, '&q=a')).toEqual(['a.txt']);
    expect(await withTag(tom, invoice, '&type=folder')).toEqual(['box']);
    expect(await withTag(tom, invoice, '&where=shared')).toEqual([]);
    const hit = ((await call(tom, 'get', `/search?tag=${family}&q=b.txt`).expect(200)).body.items as SearchHit[])[0]!;
    expect(hit).toMatchObject({ name: 'b.txt', tags: [{ name: 'Invoice' }, { name: 'குடும்பம்' }], folders: [{ name: 'box' }] });
    expect(hit.inside).toBeUndefined();
    await call(tom, 'put', `/files/${a.id}/favourite`).expect(204);
    expect((await call(tom, 'get', '/favourites').expect(200)).body.items[0].tags).toMatchObject([{ name: 'Invoice' }]);
    expect((await list(tom)).map((t) => [t.name, t.items, t.canManage, t.space.kind])).toEqual([['Invoice', 3, true, 'personal'], ['குடும்பம்', 2, true, 'personal']]);
    expect(await list(lena)).toEqual([]);
    await call(tom, 'get', '/search').expect(400);

    // In the trash, also inside a folder there
    await call(tom, 'delete', `/files/${box}`).expect(204);
    expect((await list(tom)).map((t) => t.items)).toEqual([1, 0]);
    expect(await withTag(tom, invoice)).toEqual(['a.txt']);
    await assign(tom, [b.id], [invoice]).expect(404);
    await call(tom, 'post', `/trash/${box}/restore`).expect(200);
    expect(await withTag(tom, invoice)).toEqual(['a.txt', 'b.txt', 'box']);
    await call(tom, 'delete', `/files/${box}`).expect(204);
    await call(tom, 'delete', `/trash/${box}`).expect(200);
    expect((await m.server.storage.pool.query('SELECT 1 FROM node_tags')).rowCount).toBe(1);
  });

  it('have a name once, and limits', async () => {
    const res = await call(tom, 'post', '/tags', { name: ' INVOICE ' }).expect(409);
    expect(res.body).toMatchObject({ code: 'TAG_EXISTS', details: { existing: { name: 'Invoice' } } });
    for (const name of ['  invoice', 'Invoice\u200b', 'In\u200cvoice']) expect((await call(tom, 'post', '/tags', { name })).status).toBe(409);
    for (const name of ['', '  ', '\u200b', 'x'.repeat(101), 'a\nb']) await call(tom, 'post', '/tags', { name }).expect(400);
    const draft = await make(tom, 'Draft');
    await call(tom, 'patch', `/tags/${draft}`, { name: 'invoice' }).expect(409);
    await call(tom, 'patch', `/tags/${draft}`, { name: 'DRAFT' }).expect(200);
    const file = await put(tom, 'many.txt', 'many');
    const some: string[] = [];
    for (let i = 0; i < 21; i += 1) some.push(await make(tom, `t${i}`));
    await assign(tom, [file.id], some).expect(400); // Never more than one item can have
    // Somebody else is adding eleven at this moment. Ten more would be allowed only if nobody waited for them.
    const other = await m.server.storage.pool.connect();
    await other.query('BEGIN');
    await other.query('UPDATE spaces SET revision = revision + 1 WHERE person_id = $1', [tom.id]);
    await other.query('INSERT INTO node_tags SELECT $1, unnest($2::uuid[])', [file.id, some.slice(0, 11)]);
    const answer = assign(tom, [file.id], some.slice(11)).then((r) => r.body.code);
    await new Promise((r) => setTimeout(r, 300));
    await other.query('COMMIT');
    other.release();
    expect(await answer).toBe('TOO_MANY_TAGS');
    expect(await shown(tom, '', 'many.txt')).toHaveLength(11);
    await m.server.storage.pool.query(`INSERT INTO tags (space_id, name, name_key) SELECT id, 'x' || i, 'x' || i FROM spaces, generate_series(1, 175) i WHERE person_id = $1`, [tom.id]);
    const last = await Promise.all(Array.from({ length: 6 }, (_, i) => call(tom, 'post', '/tags', { name: `last ${i}` }).then((r) => r.status)));
    expect(last.sort()).toEqual([201, 422, 422, 422, 422, 422].sort());
    await m.server.storage.pool.query(`DELETE FROM tags WHERE name ~ '^(x|t|last )[0-9]'`);
    await call(tom, 'delete', `/tags/${draft}`).expect(204);
    await call(tom, 'delete', `/tags/${draft}`).expect(404);
  });

  it('belong to all members of a workspace, and only its owners and managers change them for everybody', async () => {
    const plan = await put(lena, 'plan.txt', 'plan', { spaceId: team });
    const client = await make(lena, 'Client', team);
    await assign(lena, [plan.id], [client]).expect(204);
    expect(await shown(tom, `?space=${team}`, 'plan.txt')).toEqual(['Client']);
    expect((await list(lena)).map((t) => [t.name, t.space.name, t.canManage])).toEqual([['Client', 'Team', false]]);
    for (const [method, body] of [['patch', { name: 'X' }], ['delete', undefined]] as const) expect((await call(lena, method, `/tags/${client}`, body)).status).toBe(403);
    // Tags and items of different places do not mix
    const [own] = (await list(tom)).filter((t) => t.space.kind === 'personal');
    await assign(tom, [plan.id], [own!.id]).expect(404);
    const mine = await put(tom, 'mine.txt', 'mine');
    await assign(tom, [mine.id], [client]).expect(404);
    await assign(tom, [mine.id, plan.id], []).expect(404);
    await call(tom, 'patch', `/tags/${client}`, { name: 'Customer' }).expect(200);
    expect(await shown(lena, `?space=${team}`, 'plan.txt')).toEqual(['Customer']);

    // Strangers
    expect((await call(mira, 'post', '/tags', { name: 'x', spaceId: team })).status).toBe(404);
    expect((await assign(mira, [plan.id], [client])).status).toBe(404);
    expect(await withTag(mira, client)).toEqual([]);
    expect((await assign(mira, [crypto.randomUUID()], [])).status).toBe(404);
  });

  it('are not told to people with whom something was shared', async () => {
    const box = await folder(tom, 'lent');
    const file = await put(tom, 'inside.txt', 'inside', { parentId: box });
    const secret = await make(tom, 'Secret plan');
    await assign(tom, [box, file.id], [secret]).expect(204);
    await call(tom, 'post', '/shares', { kind: 'person', itemId: box, userId: mira.id, rights: 'edit' }).expect(201);
    await call(mira, 'put', `/files/${file.id}/favourite`).expect(204);
    const answers = [
      await call(mira, 'get', '/favourites'), await call(mira, 'get', `/files?folder=${box}`), await call(mira, 'get', `/files/${file.id}`), await call(mira, 'get', '/search?q=inside'),
      await call(mira, 'get', `/search?tag=${secret}`), await call(mira, 'get', '/tags'), await call(mira, 'get', `/sync/changes?item=${box}`)
    ];
    for (const a of answers) {
      expect(a.status).toBe(200);
      expect(JSON.stringify(a.body)).not.toMatch(/Secret|"tags"/);
    }
    expect(answers[4]!.body.items).toEqual([]);
    expect((await assign(mira, [file.id], [], [secret])).status).toBe(404);
    // A copy does not say it either, not even when she has such a tag
    await make(mira, 'secret PLAN');
    await call(mira, 'post', '/files/batch', { action: 'copy', ids: [file.id], parentId: null }).expect(200);
    expect(await shown(mira, '', 'inside.txt')).toEqual([]);
    // Nor does what she puts there bring her own words along
    const hers = await put(mira, 'hers.txt', 'hers');
    await assign(mira, [hers.id], [(await list(mira))[0]!.id]).expect(204);
    await call(mira, 'post', '/files/batch', { action: 'copy', ids: [hers.id], parentId: box }).expect(200);
    expect(await shown(tom, `?folder=${box}`, 'hers.txt')).toEqual([]);
  });

  it('go along to another place only where the same tag is known', async () => {
    const [same, only] = [await make(tom, 'Same'), await make(tom, 'Only mine')];
    await make(tom, 'SAME', team);
    const box = await folder(tom, 'moving');
    const file = await put(tom, 'goes.txt', 'goes', { parentId: box });
    await assign(tom, [box, file.id], [same, only]).expect(204);
    await call(tom, 'post', '/files/batch', { action: 'copy', ids: [box], parentId: null, taken: 'number' }).expect(200);
    expect(await shown(tom, '', 'moving (2)')).toEqual(['Only mine', 'Same']);
    await call(tom, 'patch', `/files/${box}`, { parentId: null, spaceId: team }).expect(200);
    expect(await shown(lena, `?space=${team}`, 'moving')).toEqual(['SAME']);
    expect((await list(lena)).map((t) => t.name).sort()).toEqual(['Customer', 'SAME']);
    expect((await m.server.storage.pool.query('SELECT 1 FROM node_tags g JOIN nodes n ON n.id = g.node_id WHERE n.purged_at IS NOT NULL')).rowCount).toBe(0);
  });

  it('go back to a backup together with the files', async () => {
    const file = await put(tom, 'marked.txt', 'marked');
    const [then, later] = [await make(tom, 'Then'), await make(tom, 'Later')];
    await assign(tom, [file.id], [then]).expect(204);
    expect(await m.job(m.admin, 'post', '/admin/backups')).toMatchObject({ state: 'done' });
    await assign(tom, [file.id], [later], [then]).expect(204);
    await call(tom, 'delete', `/tags/${then}`).expect(204);
    expect(await m.job(m.admin, 'post', '/admin/restores', { name: await newest(m) })).toMatchObject({ state: 'done' });
    expect(await m.job(m.admin, 'post', '/admin/restores/copy/promote', { confirm: 'localhost:4200' })).toMatchObject({ state: 'done', error: null });
    tom = await m.server.signIn('tom');
    expect(await shown(tom, '', 'marked.txt')).toEqual(['Then']);
    const admin = await m.server.signIn('admin');
    expect(await m.job(admin, 'post', '/admin/restores/replaced/promote', { confirm: 'localhost:4200' })).toMatchObject({ state: 'done', error: null });
    tom = await m.server.signIn('tom');
    expect(await shown(tom, '', 'marked.txt')).toEqual(['Later']);
  });

  it('of somebody who is removed are not told to whoever gets the files', async () => {
    const admin = await m.server.signIn('admin');
    await call(admin, 'post', '/admin/users', { username: 'gone', displayName: 'Gone', password: PASSWORD }).expect(201);
    await m.server.storage.pool.query('UPDATE users SET password_given = FALSE');
    const gone = await m.server.signIn('gone');
    const file = await put(gone, 'cv.txt', 'cv');
    await assign(gone, [file.id], [await make(gone, 'Looking for a new job')]).expect(204);
    expect(await m.job(admin, 'post', '/admin/backups')).toMatchObject({ state: 'done' });
    await call(admin, 'delete', `/admin/users/${gone.id}`, { files: 'give', to: 'mira' }).expect(204);
    const hers = async () => JSON.stringify([await list(mira), (await call(mira, 'get', '/search?q=cv').expect(200)).body]);
    mira = await m.server.signIn('mira');
    expect(await hers()).toMatch(/cv\.txt/);
    expect(await hers()).not.toMatch(/new job/);
    // Nor by going back to the time before
    expect(await m.job(admin, 'delete', '/admin/restores/replaced')).toMatchObject({ state: 'done' });
    expect(await m.job(admin, 'post', '/admin/restores', { name: await newest(m, admin) })).toMatchObject({ state: 'done' });
    expect(await m.job(admin, 'post', '/admin/restores/copy/promote', { confirm: 'localhost:4200' })).toMatchObject({ state: 'done', error: null });
    [mira, tom] = [await m.server.signIn('mira'), await m.server.signIn('tom')];
    expect(await hers()).toMatch(/cv\.txt/);
    expect(await hers()).not.toMatch(/new job/);
  });

  it('go with the workspace', async () => {
    const id = (await call(tom, 'post', '/workspaces', { name: 'Short', kind: 'family' }).expect(201)).body.id;
    await make(tom, 'gone', id);
    await call(tom, 'delete', `/workspaces/${id}`, { confirm: 'Short' }).expect(204);
    expect((await m.server.storage.pool.query(`SELECT 1 FROM tags WHERE name = 'gone'`)).rowCount).toBe(0);
  });
});
