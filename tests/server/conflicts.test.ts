import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileItem, FileVersion, FolderListing, SyncChange, TwoVersions } from '@dainas/shared-types';
import { call, type Machine, machine, names, put } from '../helpers/machine';
import type { Person } from '../helpers/test-server';

describe('Two versions side by side', () => {
  let m: Machine;
  let tom: Person;
  let lena: Person;
  beforeAll(async () => {
    m = await machine(['admin', 'tom', 'lena']);
    [tom, lena] = [await m.server.signIn('tom'), await m.server.signIn('lena')];
  });
  afterAll(() => m.close());
  const sql = (q: string, v: unknown[] = []) => m.server.storage.pool.query(q, v).then((r) => r.rows);
  const folder = async (p: Person, name: string, more: object = {}) => String((await call(p, 'post', '/files/folders', { parentId: null, name, ...more }).expect(201)).body.id);
  const second = (stem: string) => `${stem} (conflicted copy OFFICE-PC 2026-12-28 101500).txt`;
  /** In a folder of its own: what the server had, and what the device brought. */
  const pair = async (where: string, more: object = {}) => {
    const parentId = await folder(tom, where, more);
    const old = await put(tom, 'plan.txt', 'first', { parentId });
    const original = await put(tom, 'plan.txt', 'from the server', { parentId, replaces: old.versionId });
    const copy = await put(tom, second('plan'), 'from the device!', { parentId });
    return { parentId, original, copy, seen: { copy: copy.versionId!, original: original.versionId! } };
  };
  const decide = (p: Person, id: string, body: object) => call(p, 'post', `/conflicts/${id}/resolve`, body);
  const text = async (id: string) => (await call(tom, 'get', `/files/${id}/content`).expect(200)).text;
  const history = async (id: string) => {
    const all = (await call(tom, 'get', `/files/${id}/versions`).expect(200)).body.items as FileVersion[];
    const read = await Promise.all(all.map(async (v) => (await call(tom, 'get', `/files/${id}/versions/${v.id}/content`).expect(200)).text));
    return { now: read[all.findIndex((v) => v.current)], older: read.filter((_, i) => !all[i]!.current).sort(), kept: all.filter((v) => !v.current).every((v) => v.keptUntil !== null) };
  };
  const list = async (p: Person) => (await call(p, 'get', '/conflicts').expect(200)).body.items as TwoVersions[];
  const used = async () => Number((await sql('SELECT used_bytes FROM spaces WHERE person_id = $1', [tom.id]))[0].used_bytes);
  /** What is counted, and what really lies there. */
  const counted = async () => expect(await used()).toBe(Number((await sql('SELECT COALESCE(SUM(v.size), 0) AS n FROM versions v JOIN nodes n ON n.id = v.node_id JOIN spaces s ON s.id = n.space_id WHERE s.person_id = $1', [tom.id]))[0].n));

  it('are found, with who, when and from where', async () => {
    const { parentId, original, copy } = await pair('found');
    const two = (await list(tom)).find((t) => t.id === copy.id)!;
    expect(two).toMatchObject({ name: 'plan.txt', device: 'OFFICE-PC', copy: { id: copy.id, versionId: copy.versionId, author: 'tom', folders: [{ name: 'found' }] }, original: { id: original.id, author: 'tom', space: { kind: 'personal' } } });
    expect((await call(tom, 'get', `/conflicts/${copy.id}`).expect(200)).body).toEqual(two);
    const listing = (await call(tom, 'get', `/files?folder=${parentId}`).expect(200)).body as FolderListing;
    expect(listing.items.map((i) => [i.id, i.secondVersion ?? false]).sort()).toEqual([[original.id, false], [copy.id, true]].sort());

    // Not a second version of anything: the name alone, a folder with that name, the first one, and somebody else's
    const lonely = await put(tom, second('lonely'), 'x');
    await folder(tom, 'box.txt');
    const ofFolder = await put(tom, second('box'), 'x');
    for (const id of [lonely.id, ofFolder.id, original.id, parentId]) await call(tom, 'get', `/conflicts/${id}`).expect(404);
    await call(lena, 'get', `/conflicts/${copy.id}`).expect(404);
    expect(await list(lena)).toEqual([]);
    // A folder above in the trash
    await call(tom, 'delete', `/files/${parentId}`).expect(204);
    await call(tom, 'get', `/conflicts/${copy.id}`).expect(404);
    expect(await list(tom)).toEqual([]);
  });

  it('become one file, and the other version stays as an older one', async () => {
    for (const [keep, now, other] of [['copy', 'from the device!', 'from the server'], ['original', 'from the server', 'from the device!']] as const) {
      const { parentId, original, copy, seen } = await pair(`keep ${keep}`);
      const { cursor } = (await call(tom, 'get', '/sync/changes').expect(200)).body as { cursor: string };
      const { items } = (await decide(tom, copy.id, { keep, seen }).expect(200)).body as { items: FileItem[] };
      expect(items.map((i) => [i.id, i.name, i.versionId])).toEqual([[original.id, 'plan.txt', seen[keep]]]);
      expect(await names(tom, `?folder=${parentId}`)).toEqual(['plan.txt']);
      expect(await text(original.id)).toBe(now);
      expect(await history(original.id)).toEqual({ now, older: [other, 'first'].sort(), kept: true });
      await counted();
      // Devices hear of it like of any other change
      const { changes } = (await call(tom, 'get', `/sync/changes?cursor=${encodeURIComponent(cursor)}`).expect(200)).body as { changes: SyncChange[] };
      expect(changes.map((c) => [c.id, c.item?.versionId ?? null])).toEqual(keep === 'copy' ? expect.arrayContaining([[copy.id, null], [original.id, seen.copy]]) : [[copy.id, null]]);
      await decide(tom, copy.id, { keep, seen }).expect(404); // Twice
    }
  });

  it('both stay if somebody wants that, and nobody is asked again', async () => {
    const { parentId, original, copy, seen } = await pair('both');
    const { items } = (await decide(tom, copy.id, { keep: 'both', seen }).expect(200)).body as { items: FileItem[] };
    expect(items.map((i) => i.id)).toEqual([original.id, copy.id]);
    expect([await text(original.id), await text(copy.id)]).toEqual(['from the server', 'from the device!']);
    expect((await list(tom)).some((t) => t.id === copy.id)).toBe(false);
    await call(tom, 'get', `/conflicts/${copy.id}`).expect(404);
    const listing = (await call(tom, 'get', `/files?folder=${parentId}`).expect(200)).body as FolderListing;
    expect(listing.items.some((i) => i.secondVersion)).toBe(false);
    // Also not in another place, or in a copy
    const team = String((await call(tom, 'post', '/workspaces', { name: 'Team', kind: 'family' }).expect(201)).body.id);
    const other = await folder(tom, 'copies');
    await call(tom, 'post', '/files/batch', { action: 'copy', ids: [parentId], parentId: other }).expect(200);
    await call(tom, 'patch', `/files/${parentId}`, { parentId: null, spaceId: team }).expect(200);
    expect(await names(tom, `?space=${team}`)).toEqual(['both']);
    expect(await list(tom)).toEqual([]);
  });

  it('are found behind any number of names that only look like it', async () => {
    const { parentId, copy } = await pair('behind');
    await sql(`INSERT INTO nodes (space_id, parent_id, name, name_key, kind, version_id, revision, modified_at)
      SELECT space_id, parent_id, x.n, lower(x.n), 'file', version_id, revision, NOW() + INTERVAL '1 hour' FROM nodes, LATERAL (SELECT 'gone' || i || ' (conflicted copy A 2026-12-28 101500).txt' AS n FROM generate_series(1, 300) i) x WHERE id = $1`, [copy.id]);
    expect((await call(tom, 'get', '/conflicts').expect(200)).body).toMatchObject({ total: 1, items: [{ id: copy.id }] });
    await sql("UPDATE nodes SET purged_at = NOW(), version_id = NULL WHERE parent_id = $1 AND name LIKE 'gone%'", [parentId]);
    await call(tom, 'delete', `/files/${parentId}`).expect(204);
  });

  it('are compared again if one of them has changed, and a locked one is not touched', async () => {
    const { parentId, original, copy, seen } = await pair('changed');
    const newer = await put(tom, 'plan.txt', 'newer', { parentId, replaces: original.versionId });
    for (const keep of ['copy', 'original', 'both']) expect((await decide(tom, copy.id, { keep, seen }).expect(409)).body.code).toBe('ITEM_CHANGED');
    expect([await text(original.id), await text(copy.id)]).toEqual(['newer', 'from the device!']);
    for (const wrong of [{ keep: 'neither', seen }, { keep: 'copy' }, { keep: 'copy', seen: { copy: seen.copy } }]) await decide(tom, copy.id, wrong).expect(400);

    await sql("INSERT INTO locks (node_id, user_id, session_id, expires_at) SELECT $1, $2, id, NOW() + INTERVAL '5 minutes' FROM sessions WHERE user_id = $2 LIMIT 1", [original.id, lena.id]);
    const now = { copy: seen.copy, original: newer.versionId! };
    for (const keep of ['copy', 'original']) expect((await decide(tom, copy.id, { keep, seen: now }).expect(423)).body.code).toBe('FILE_LOCKED');
    await sql('DELETE FROM locks');
    await decide(tom, copy.id, { keep: 'copy', seen: now }).expect(200);
  });

  it('are decided once, also by two at the same moment', async () => {
    const { original, copy, seen } = await pair('race');
    const all = await Promise.all((['copy', 'original'] as const).map((keep) => decide(tom, copy.id, { keep, seen })));
    expect(all.map((r) => r.status).sort()).toEqual([200, 404]);
    const { now, older } = await history(original.id);
    expect([now, ...older].sort()).toEqual(['first', 'from the device!', 'from the server']);
    await counted();
  });

  it('can be decided in a shared folder by those who may edit, and only there', async () => {
    const { parentId, original, copy, seen } = await pair('shared');
    const share = String((await call(tom, 'post', '/shares', { kind: 'person', itemId: parentId, userId: lena.id, rights: 'view' }).expect(201)).body.id);
    await call(lena, 'get', `/conflicts/${copy.id}`).expect(403);
    await decide(lena, copy.id, { keep: 'copy', seen }).expect(403);
    const seenBy = async () => ((await call(lena, 'get', `/files?folder=${parentId}`).expect(200)).body as FolderListing).items.some((i) => i.secondVersion);
    expect(await seenBy()).toBe(false);
    await call(tom, 'patch', `/shares/${share}`, { rights: 'edit' }).expect(200);
    expect(await seenBy()).toBe(true);
    const two = (await call(lena, 'get', `/conflicts/${copy.id}`).expect(200)).body as TwoVersions;
    expect(two.copy).toMatchObject({ space: null, by: 'tom', author: null }); // Guests do not hear who wrote it
    await decide(lena, copy.id, { keep: 'copy', seen }).expect(200);
    expect(await text(original.id)).toBe('from the device!');

    // The second version alone: what lies beside it is not hers to know
    const alone = await pair('alone');
    await call(tom, 'post', '/shares', { kind: 'person', itemId: alone.copy.id, userId: lena.id, rights: 'edit' }).expect(201);
    await call(lena, 'get', `/conflicts/${alone.copy.id}`).expect(404);
    expect((await decide(lena, alone.copy.id, { keep: 'copy', seen: alone.seen })).status).toBe(403);
    expect(await text(alone.original.id)).toBe('from the server');
  });
});
