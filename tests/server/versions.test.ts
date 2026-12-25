import fs from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileItem, FileVersion, SyncChange } from '@dainas/shared-types';
import { Lifecycle } from '../../apps/api/src/app.module';
import { blobFile, call, type Machine, machine, newest, put } from '../helpers/machine';
import type { Person } from '../helpers/test-server';

describe('Older versions', () => {
  let m: Machine;
  let tom: Person;
  let lena: Person;
  beforeAll(async () => {
    m = await machine(['admin', 'tom', 'lena']);
    [tom, lena] = [await m.server.signIn('tom'), await m.server.signIn('lena')];
  });
  afterAll(() => m.close());
  const sql = (q: string, v: unknown[] = []) => m.server.storage.pool.query(q, v).then((r) => r.rows);
  const history = async (id: string, p = tom) => (await call(p, 'get', `/files/${id}/versions`).expect(200)).body.items as FileVersion[];
  const content = async (id: string, v?: string) => (await call(tom, 'get', v ? `/files/${id}/versions/${v}/content` : `/files/${id}/content`).expect(200)).text;
  const restore = (p: Person, id: string, v: string) => call(p, 'post', `/files/${id}/versions/${v}/restore`);
  const write = async (texts: string[], name: string, more: object = {}) => {
    let file = await put(tom, name, texts[0]!, more);
    for (const t of texts.slice(1)) file = await put(tom, name, t, { ...more, replaces: file.versionId });
    return file;
  };
  const tidy = () => m.server.app.get(Lifecycle).tidy();
  const age = (id: string, days: number) => sql(`UPDATE versions SET replaced_at = replaced_at - make_interval(days => $2) WHERE node_id = $1`, [id, days]);

  it('are listed, can be read, and come back without losing the current one', async () => {
    const { id, versionId } = await write(['one', 'two!', 'three'], 'plan.txt');
    const list = await history(id);
    expect(list.map((v) => [v.current, v.size, v.author?.displayName, v.keptUntil === null])).toEqual([[true, 5, 'tom', true], [false, 4, 'tom', false], [false, 3, 'tom', false]]);
    expect(Date.parse(list[1]!.keptUntil!) - Date.now()).toBeGreaterThan(89.9 * 86_400_000);
    expect(await Promise.all(list.map((v) => content(id, v.id)))).toEqual(['three', 'two!', 'one']);
    const part = await call(tom, 'get', `/files/${id}/versions/${list[1]!.id}/content`).set('Range', 'bytes=0-1').expect(206);
    expect(part.headers['content-disposition']).toContain('attachment'); // Never a page
    expect(part.text).toBe('tw');

    const back = (await restore(tom, id, list[2]!.id).expect(200)).body as FileItem;
    expect(back.versionId).not.toBe(versionId);
    expect(await content(id)).toBe('one');
    const after = await history(id);
    expect(after.map((v) => [v.current, v.size])).toEqual([[true, 3], [false, 5], [false, 4], [false, 3]]);
    // Undone the same way, and a device that knew the version before learns about it
    await restore(tom, id, versionId).expect(200);
    expect(await content(id)).toBe('three');
    const feed = (await call(tom, 'get', '/sync/changes').expect(200)).body.changes as SyncChange[];
    expect(feed.find((c) => c.id === id)!.item!.versionId).toBe((await history(id))[0]!.id);
    // The current one again changes nothing
    const now = (await history(id))[0]!.id;
    expect((await restore(tom, id, now).expect(200)).body.versionId).toBe(now);
    await put(tom, 'plan.txt', 'late', { replaces: versionId }).then(() => expect.fail('an old state overwrote a newer one'), () => undefined);
  });

  it('belong only to their file and to those who may open it', async () => {
    const mine = await write(['a1', 'a2'], 'mine.txt');
    const other = await write(['b1', 'b2'], 'other.txt');
    const [, old] = await history(mine.id);
    for (const [p, file, v] of [[lena, mine.id, old!.id], [tom, other.id, old!.id], [tom, mine.id, 'x'], [tom, mine.id, mine.id]] as const) {
      await call(p, 'get', `/files/${file}/versions/${v}/content`).expect(404);
      await restore(p, file, v).expect(404);
    }
    await call(lena, 'get', `/files/${mine.id}/versions`).expect(404);
    const folder = (await call(tom, 'post', '/files/folders', { parentId: null, name: 'folder' }).expect(201)).body.id;
    await call(tom, 'get', `/files/${folder}/versions`).expect(400);
    await call(tom, 'delete', `/files/${mine.id}`).expect(204);
    await restore(tom, mine.id, old!.id).expect(404); // In the trash: first out of there
  });

  it('count towards the limit, also when they come back', async () => {
    const [{ used, quota }] = await sql(`SELECT used_bytes AS used, quota_bytes AS quota FROM spaces WHERE person_id = $1`, [tom.id]);
    const { id } = await write(['x'.repeat(1000), 'y'], 'big.txt');
    await sql(`UPDATE spaces SET quota_bytes = $2 WHERE person_id = $1`, [tom.id, Number(used) + 1500]);
    const [, big] = await history(id);
    expect((await restore(tom, id, big!.id).expect(507)).body.code).toBe('QUOTA_EXCEEDED');
    expect(await content(id)).toBe('y');
    await sql(`UPDATE spaces SET quota_bytes = $2 WHERE person_id = $1`, [tom.id, quota]);
    await restore(tom, id, big!.id).expect(200);
    const [now] = await sql('SELECT used_bytes AS used FROM spaces WHERE person_id = $1', [tom.id]);
    expect(Number(now.used) - Number(used)).toBe(1000 + 1 + 1000);
  });

  it('go 90 days after they were replaced, never the current one, however old it is', async () => {
    const { id } = await write(['very old', 'newer'], 'years.txt');
    await sql(`UPDATE versions SET created_at = created_at - INTERVAL '3 years' WHERE node_id = $1`, [id]);
    await tidy();
    expect(await history(id)).toHaveLength(2); // Old, but replaced only now
    await age(id, 89);
    await tidy();
    expect(await history(id)).toHaveLength(2);
    await age(id, 2);
    // Clearing that one away takes nothing else with it
    const other = await write(['just as old', 'newer too'], 'other years.txt');
    await sql(`UPDATE versions SET created_at = created_at - INTERVAL '3 years' WHERE node_id = $1`, [other.id]);
    await tidy();
    expect(await history(other.id)).toHaveLength(2);
    expect((await history(id)).map((v) => v.current)).toEqual([true]);
    expect(await content(id)).toBe('newer');
    await expect(fs.stat(blobFile(m, 'very old'))).rejects.toThrow('ENOENT');
  });

  it('get their time again when somebody goes back to an old backup', async () => {
    const { id } = await write(['first text', 'second text'], 'returns.txt');
    await m.job(m.admin, 'post', '/admin/backups');
    await m.job(m.admin, 'post', '/admin/restores', { name: await newest(m) });
    await sql(`UPDATE restored_copy.versions SET replaced_at = replaced_at - INTERVAL '200 days'`);
    const { serverName } = (await call(m.admin, 'get', '/admin/restores/copy').expect(200)).body;
    expect(await m.job(m.admin, 'post', '/admin/restores/copy/promote', { confirm: serverName })).toMatchObject({ state: 'done' });
    tom = await m.server.signIn('tom');
    await tidy();
    expect(await history(id)).toHaveLength(2);
    expect(await content(id, (await history(id))[1]!.id)).toBe('first text');
  });
});
