import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ItemDetails, RecentItem, TrashItem } from '@dainas/shared-types';
import { call, put } from '../helpers/machine';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

describe('Recent files, details and the trash', () => {
  let server: TestServer;
  let [tom, lena, mira]: Person[] = [];
  let team: string;
  const sql = (q: string, values: unknown[] = []) => server.storage.pool.query(q, values);
  const folder = async (p: Person, name: string, more: object = {}) => String((await call(p, 'post', '/files/folders', { parentId: null, name, ...more }).expect(201)).body.id);
  const share = async (p: Person, itemId: string, to: Person, rights = 'view') => String((await call(p, 'post', '/shares', { kind: 'person', itemId, userId: to.id, rights }).expect(201)).body.id);
  const recent = async (p: Person) => (await call(p, 'get', '/recent').expect(200)).body.items as RecentItem[];
  const short = async (p: Person) => (await recent(p)).map((i) => `${i.name}: ${i.last.what} by ${i.last.who?.displayName ?? '-'}`);
  const details = async (p: Person, id: string) => (await call(p, 'get', `/files/${id}/details`).expect(200)).body as ItemDetails;
  const trash = async (p: Person, space = '') => (await call(p, 'get', `/trash${space}`).expect(200)).body.items as TrashItem[];

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena', 'mira'] });
    [tom, lena, mira] = [await server.signIn('tom'), await server.signIn('lena'), await server.signIn('mira')];
    team = String((await call(tom!, 'post', '/workspaces', { name: 'Team', kind: 'business' }).expect(201)).body.id);
    await call(tom!, 'post', `/workspaces/${team}/members`, { username: 'lena', role: 'member' }).expect(201);
  });
  afterAll(() => server.close());

  it('show the newest first, from everywhere this person can open, and from nowhere else', async () => {
    expect(await recent(tom!)).toEqual([]);
    const own = await put(tom!, 'own.txt', 'one');
    const plans = await folder(tom!, 'plans', { spaceId: team });
    await put(lena!, 'of the team.txt', 'x', { parentId: plans });
    await put(mira!, 'of mira.txt', 'x');
    expect(await short(tom!)).toEqual(['of the team.txt: changed by lena', 'own.txt: changed by tom']);
    expect((await recent(tom!))[0]).toMatchObject({ space: { name: 'Team' }, folders: [{ name: 'plans' }], parentId: plans });
    expect(await short(lena!)).toEqual(['of the team.txt: changed by lena']);
    await put(lena!, 'x.txt', 'x', { spaceId: team });
    await call(tom!, 'post', `/files/batch`, { action: 'move', ids: [own.id], parentId: await folder(tom!, 'elsewhere') }).expect(200);
    expect((await short(tom!))[0]).toBe('x.txt: changed by lena'); // Moving is no change of the content
    await put(tom!, 'own.txt', 'two', { parentId: (await recent(tom!)).find((i) => i.id === own.id)!.parentId, replaces: own.versionId });
    expect((await short(tom!))[0]).toBe('own.txt: changed by tom');
  });

  it('show what was shared, without the names of others and of folders above', async () => {
    const secret = await folder(tom!, 'secret above', { spaceId: team });
    const box = await folder(tom!, 'box', { parentId: secret });
    const inside = await put(lena!, 'inside.txt', 'x', { parentId: box });
    expect(await short(mira!)).toEqual(['of mira.txt: changed by mira']);
    const id = await share(tom!, box, mira!, 'edit');
    expect(await short(mira!)).toEqual(['box: shared by tom', 'inside.txt: changed by -', 'of mira.txt: changed by mira']);
    const seen = JSON.stringify([await recent(mira!), await details(mira!, inside.id), await details(mira!, box)]);
    expect(seen).not.toMatch(/secret above|lena|Team/);
    expect(await details(mira!, inside.id)).toEqual({ folders: [{ id: box, name: 'box' }], space: null, owner: { id: tom!.id, displayName: 'tom' }, changedBy: null, contents: null, mayEdit: true });
    await put(mira!, 'from mira.txt', 'x', { parentId: box });
    expect((await short(mira!))[0]).toBe('from mira.txt: changed by mira');
    await call(tom!, 'delete', `/shares/${id}`).expect(204);
    expect(await short(mira!)).toEqual(['of mira.txt: changed by mira']);
    await call(mira!, 'get', `/files/${inside.id}/details`).expect(404);
    // Neither what lies in the trash, nor in a folder there
    await call(tom!, 'delete', `/files/${secret}`).expect(204);
    expect((await short(tom!)).join()).not.toContain('inside');
    await call(tom!, 'get', `/files/${inside.id}/details`).expect(404);
  });

  it('are at most eight, and the date of the upload counts, not that of the file', async () => {
    for (let i = 0; i < 9; i += 1) await put(mira!, `n${i}.txt`, 'x', { modifiedAt: new Date(Date.UTC(2020, 0, 20 - i)).toISOString() });
    expect((await recent(mira!)).map((i) => i.name)).toEqual(['n8', 'n7', 'n6', 'n5', 'n4', 'n3', 'n2', 'n1'].map((n) => `${n}.txt`));
  });

  it('are found also when most of what was touched last lies in the trash, or is not shared', async () => {
    const box = await folder(mira!, 'many');
    const lentBox = await folder(mira!, 'for tom');
    await put(mira!, 'news.txt', 'x', { parentId: lentBox });
    await share(mira!, lentBox, tom!, 'view');
    await sql(
      `WITH one AS (SELECT n.space_id, s.revision, v.blob_hash FROM nodes n JOIN versions v ON v.id = n.version_id JOIN spaces s ON s.id = n.space_id WHERE n.name = 'news.txt'),
         made AS (INSERT INTO nodes (id, space_id, parent_id, name, name_key, kind, version_id, revision) SELECT md5('m' || i)::uuid, space_id, $1, 'm' || i, 'm' || i, 'file', md5('w' || i)::uuid, revision + 1 FROM one, generate_series(1, 1500) i)
       INSERT INTO versions (id, node_id, blob_hash, size, mime_type) SELECT md5('w' || i)::uuid, md5('m' || i)::uuid, blob_hash, 0, 'text/plain' FROM one, generate_series(1, 1500) i`,
      [box]
    );
    expect(await short(tom!)).toContain('news.txt: changed by -');
    await call(mira!, 'delete', `/files/${box}`).expect(204);
    expect((await recent(mira!)).map((i) => i.name)).toHaveLength(8);
    expect((await recent(mira!))[0]!.name).toBe('news.txt');
    await call(mira!, 'delete', `/trash/${box}`).expect(200);
  });

  it('name the same giver everywhere when two people have shared something', async () => {
    const both = String((await call(lena!, 'post', '/workspaces', { name: 'Both', kind: 'business' }).expect(201)).body.id);
    await call(lena!, 'post', `/workspaces/${both}/members`, { username: 'mira', role: 'member' }).expect(201);
    await call(tom!, 'put', `/workspaces/${team}/members/${lena!.id}`, { role: 'manager' }).expect(200);
    const box = await folder(tom!, 'given twice', { spaceId: team });
    await share(tom!, box, mira!, 'view');
    await call(lena!, 'post', '/shares', { kind: 'space', itemId: box, spaceId: both, rights: 'edit' }).expect(201);
    expect(await short(mira!)).toContain('given twice: shared by lena'); // The better right
    expect((await details(mira!, box)).owner?.displayName).toBe('lena');
    await call(tom!, 'delete', `/files/${box}`).expect(204);
    await call(tom!, 'delete', `/trash/${box}`).expect(200);
    await call(lena!, 'delete', `/workspaces/${both}`).expect(204);
  });

  it('details say to whom it belongs, who changed it, and what a folder holds', async () => {
    const box = await folder(tom!, 'counted');
    const deep = await folder(tom!, 'deep', { parentId: box });
    const file = await put(tom!, 'a.txt', '12345', { parentId: deep });
    await put(tom!, 'a.txt', '1234567', { parentId: deep, replaces: file.versionId });
    const gone = await put(tom!, 'gone.txt', 'gone', { parentId: box });
    await call(tom!, 'delete', `/files/${gone.id}`).expect(204);
    expect(await details(tom!, box)).toMatchObject({ folders: [], owner: { displayName: 'tom' }, changedBy: null, contents: { files: 1, folders: 1, bytes: 7 } });
    expect(await details(tom!, file.id)).toMatchObject({ folders: [{ name: 'counted' }, { name: 'deep' }], space: { kind: 'personal' }, changedBy: { id: tom!.id }, contents: null });
    const ours = await put(lena!, 'ours.txt', 'x', { spaceId: team });
    expect(await details(tom!, ours.id)).toMatchObject({ folders: [], space: { name: 'Team' }, owner: null, changedBy: { displayName: 'lena' } });
    for (const id of [file.id, ours.id]) await call(mira!, 'get', `/files/${id}/details`).expect(404);
  });

  it('the trash says who deleted something, until when it stays, and how much becomes free', async () => {
    const box = await folder(tom!, 'thrown away', { spaceId: team });
    const file = await put(tom!, 'v.txt', '12345', { parentId: box });
    await put(tom!, 'v.txt', '1234567', { parentId: box, replaces: file.versionId });
    const first = await put(tom!, 'before.txt', '123', { parentId: box });
    await call(tom!, 'delete', `/files/${first.id}`).expect(204);
    await call(lena!, 'delete', `/files/${box}`).expect(204);
    const items = await trash(tom!, `?space=${team}`);
    const [folderRow, fileRow] = [items.find((i) => i.id === box)!, items.find((i) => i.id === first.id)!];
    expect(folderRow.before).toEqual({ items: 1, bytes: 3 });
    expect(fileRow.before).toEqual({ items: 0, bytes: 0 });
    expect(folderRow).toMatchObject({ bytes: 12, trashedBy: { displayName: 'lena' } }); // With the older version, without what has its own line
    expect(fileRow).toMatchObject({ bytes: 3, trashedBy: { displayName: 'tom' } });
    expect(Date.parse(folderRow.until) - Date.parse(folderRow.trashedAt)).toBe(30 * 86_400_000);
    const used = async () => Number((await sql('SELECT used_bytes FROM spaces WHERE id = $1', [team])).rows[0].used_bytes);
    const [before, all] = [await used(), items.reduce((sum, i) => sum + i.bytes, 0)];
    await call(tom!, 'delete', `/trash?space=${team}`).expect(200);
    expect(before - (await used())).toBe(all);
    // Replaced by somebody: that is deleting too. And whoever is removed is forgotten.
    const target = await folder(tom!, 'target', { spaceId: team });
    const old = await put(tom!, 'same.txt', 'old', { parentId: target });
    const now = await put(lena!, 'same.txt', 'new', { spaceId: team });
    await call(lena!, 'post', '/files/batch', { action: 'move', ids: [now.id], parentId: target, taken: 'replace', replaces: { [now.id]: old.id } }).expect(200);
    expect(await trash(tom!, `?space=${team}`)).toMatchObject([{ id: old.id, trashedBy: { displayName: 'lena' } }]);
    await call(tom!, 'post', `/trash/${old.id}/restore`).expect(200);
    expect((await sql('SELECT trashed_by FROM nodes WHERE id = $1', [old.id])).rows[0].trashed_by).toBeNull();
    await call(lena!, 'delete', `/files/${old.id}`).expect(204);
    const admin = await server.signIn('admin');
    await call(admin, 'delete', `/admin/users/${lena!.id}`, { files: 'delete', confirm: 'lena' }).expect(204);
    expect(await trash(tom!, `?space=${team}`)).toMatchObject([{ id: old.id, trashedBy: null }]);
  });
});
