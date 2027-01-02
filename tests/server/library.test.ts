import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ActivityList, FileItem, SearchHit, Timeline } from '@dainas/shared-types';
import { takenAt } from '../../apps/api/src/modules/files/exif';
import { PicturesService } from '../../apps/api/src/modules/files/pictures.service';
import { call, sha } from '../helpers/machine';
import { type Person, startServer, type TestServer } from '../helpers/test-server';
import { Database } from '../../apps/api/src/database/database.service';

/** A JPEG with nothing but a date in it. */
export function jpeg(taken: string, little = true, tag = 0x9003): Buffer {
  const t = Buffer.alloc(64);
  const u16 = (v: number, at: number) => (little ? t.writeUInt16LE(v, at) : t.writeUInt16BE(v, at));
  const u32 = (v: number, at: number) => (little ? t.writeUInt32LE(v, at) : t.writeUInt32BE(v, at));
  t.write(little ? 'II' : 'MM', 0, 'latin1');
  u16(42, 2); u32(8, 4); u16(1, 8); u16(0x8769, 10); u16(4, 12); u32(1, 14); u32(26, 18);
  u16(1, 26); u16(tag, 28); u16(2, 30); u32(20, 32); u32(44, 36);
  t.write(taken, 44, 'latin1');
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 72]), Buffer.from('Exif\0\0', 'latin1'), t, Buffer.from([0xff, 0xd9])]);
}

describe('Notes, photos, music and activity', () => {
  let server: TestServer;
  let tom: Person;
  let lena: Person;
  let team: string;
  const folder = async (p: Person, name: string, parentId: string | null = null, spaceId?: string) => (await call(p, 'post', '/files/folders', { name, parentId, ...(spaceId ? { spaceId } : {}) }).expect(201)).body.id as string;
  const put = async (p: Person, name: string, content: Buffer | string, more: object = {}): Promise<FileItem> => {
    const data = Buffer.from(content);
    const { id } = (await call(p, 'post', '/uploads', { parentId: null, name, size: data.length, ...more }).expect(201)).body;
    await p.agent.put(`/api/v1/uploads/${id}?offset=0`).set('X-CSRF-Token', p.csrf).set('Content-Type', 'application/octet-stream').send(data).expect(200);
    return (await call(p, 'post', `/uploads/${id}/complete`, { sha256: sha(data) }).expect(200)).body;
  };
  const names = (all: SearchHit[]) => all.map((i) => i.name);

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    [tom, lena] = [await server.signIn('tom'), await server.signIn('lena')];
    team = (await call(tom, 'post', '/workspaces', { name: 'Project', kind: 'business' }).expect(201)).body.id;
  });
  afterAll(() => server.close());

  it('reads the date of a camera, and never trusts it', () => {
    for (const little of [true, false]) expect(takenAt(jpeg('2026:12:16 10:04:05', little))).toBe('2026-12-16T10:04:05');
    expect(takenAt(jpeg('2026:12:16 10:04:05', true, 0x9004))).toBe('2026-12-16T10:04:05');
    for (const bad of ['0000:00:00 00:00:00', '2026:13:16 10:04:05', '2026:02:30 10:04:05', '    :  :     :  :  ']) expect(takenAt(jpeg(bad))).toBeNull();
    const good = jpeg('2026:12:16 10:04:05');
    for (let n = 0; n < good.length; n += 1) {
      expect(() => takenAt(good.subarray(0, n))).not.toThrow();
      const broken = Buffer.from(good);
      broken[n] = 255;
      expect(() => takenAt(broken)).not.toThrow();
    }
  });

  it('notes are the Markdown files in the folders for them', async () => {
    const [mine, teams] = [await folder(tom, 'notes'), await folder(tom, 'Notes', null, team)];
    const deep = await folder(tom, 'Trips', mine);
    await put(tom, 'one.md', '# One', { parentId: mine });
    await put(tom, 'two.md', '# Two', { parentId: deep });
    await put(tom, 'team.md', '# Team', { parentId: teams, spaceId: team });
    await put(tom, 'README.md', 'no note');
    await put(tom, 'plan.txt', 'no note', { parentId: mine });
    const gone = await put(tom, 'gone.md', 'x', { parentId: mine });
    await call(tom, 'delete', `/files/${gone.id}`).expect(204);
    const { items } = (await call(tom, 'get', '/notes').expect(200)).body as { items: SearchHit[] };
    expect(names(items).sort()).toEqual(['one.md', 'team.md', 'two.md']);
    expect(items.find((i) => i.name === 'team.md')!.space!.name).toBe('Project');
    expect((await call(lena, 'get', '/notes').expect(200)).body.items).toEqual([]);
    await call(tom, 'post', '/shares', { kind: 'person', itemId: items.find((i) => i.name === 'two.md')!.id, userId: lena.id, rights: 'edit' }).expect(201);
    const hers = (await call(lena, 'get', '/notes').expect(200)).body.items as SearchHit[];
    expect(hers).toMatchObject([{ name: 'two.md', space: null, by: 'tom', readOnly: false }]);
    await call(tom, 'delete', `/files/${deep}`).expect(204);
    expect((await call(lena, 'get', '/notes').expect(200)).body.items).toEqual([]);
  });

  it('photos come by the time at which they were taken', async () => {
    const at = (day: string) => ({ modifiedAt: `${day}T12:00:00.000Z` });
    await put(tom, 'camera.jpg', jpeg('2025:06:01 23:30:00'), at('2026-01-01'));
    await put(tom, 'plain.png', 'png', at('2025-06-01'));
    await put(tom, 'clip.mp4', 'mp4', at('2025-05-01'));
    await put(tom, 'logo.svg', '<svg/>', at('2025-05-02'));
    await put(tom, 'team.jpg', jpeg('2024:01:01 00:00:00'), { ...at('2026-01-02'), spaceId: team });
    const get = async (p: Person, more = '') => (await call(p, 'get', `/photos/timeline?zone=Asia/Kolkata${more}`).expect(200)).body as Timeline;
    expect(names((await get(tom)).items)).toEqual(['team.jpg', 'camera.jpg', 'plain.png', 'clip.mp4']);
    const pictures = new PicturesService({ dataDir: server.storage.dataDir } as never, server.app.get(Database));
    expect(await pictures.step()).toBe(true);
    expect(await pictures.step()).toBe(false);
    const { items } = await get(tom);
    expect(items.map((i) => [i.name, i.at])).toEqual([
      ['camera.jpg', '2025-06-01T18:00:00.000Z'], ['plain.png', '2025-06-01T12:00:00.000Z'], ['clip.mp4', '2025-05-01T12:00:00.000Z'], ['team.jpg', '2023-12-31T18:30:00.000Z']
    ]);
    expect(names((await get(tom, '&where=mine')).items)).not.toContain('team.jpg');
    expect(names((await get(tom, `&where=${team}`)).items)).toEqual(['team.jpg']);
    expect((await get(lena)).items).toEqual([]);
    expect((await get(lena, `&where=${team}`)).items).toEqual([]);
    await server.storage.pool.query('DELETE FROM pictures');
    await pictures.sweep();
    expect((await server.storage.pool.query('SELECT 1 FROM pictures')).rowCount).toBe(2);
  });

  it('ten thousand photos come in parts, each one once', async () => {
    const big = await folder(tom, 'Big');
    const one = await put(tom, 'seed.jpg', 'seed', { parentId: big });
    // Many at exactly the same time, where a careless page would lose some
    await server.storage.pool.query(
      `WITH o AS (SELECT n.space_id, n.parent_id, n.revision, v.* FROM nodes n JOIN versions v ON v.id = n.version_id WHERE n.id = $1),
       made AS (INSERT INTO nodes (space_id, parent_id, name, name_key, kind, revision, modified_at, version_id)
         SELECT space_id, parent_id, 'p' || g || '.jpg', 'p' || g || '.jpg', 'file', revision, '2020-01-01'::timestamptz + (g / 700) * INTERVAL '1 hour', gen_random_uuid() FROM o, generate_series(1, 10000) g RETURNING id, version_id)
       INSERT INTO versions (id, node_id, blob_hash, size, mime_type, created_by) SELECT made.version_id, made.id, o.blob_hash, 0, o.mime_type, o.created_by FROM made, o`,
      [one.id]
    );
    const seen = new Set<string>();
    let next: string | null = '';
    let parts = 0;
    while (next !== null) {
      const t = (await call(tom, 'get', `/photos/timeline?zone=UTC&where=mine${next && `&after=${next}`}`).expect(200)).body as Timeline;
      for (const i of t.items) {
        expect(seen.has(i.id)).toBe(false);
        seen.add(i.id);
      }
      next = t.next;
      parts += 1;
    }
    expect(seen.size).toBe(10_004);
    expect(parts).toBe(21);
    await call(tom, 'delete', `/files/${big}`).expect(204);
    await call(tom, 'get', '/photos/timeline?zone=UTC&after=x').expect(400);
  });

  it('music and videos', async () => {
    await put(tom, 'b song.mp3', 'x');
    await put(tom, 'A song.flac', 'y');
    expect(names((await call(tom, 'get', '/media?type=audio').expect(200)).body.items)).toEqual(['A song.flac', 'b song.mp3']);
    expect(names((await call(tom, 'get', '/media?type=video').expect(200)).body.items)).toEqual(['clip.mp4']);
    expect((await call(lena, 'get', '/media?type=audio').expect(200)).body.items).toEqual([]);
  });

  it('activity: only what somebody can open now, and no names that are not theirs to know', async () => {
    const get = async (p: Person, more = '') => (await call(p, 'get', `/activity?zone=UTC${more}`).expect(200)).body as ActivityList;
    const secret = await put(tom, 'secret.txt', '1');
    const text = await put(tom, 'plan.txt', '1', { spaceId: team });
    await put(tom, 'plan.txt', '2', { spaceId: team, fileId: text.id, replaces: text.versionId });
    expect((await get(lena)).items).toEqual([]);

    await call(tom, 'post', `/workspaces/${team}/members`, { username: 'lena', role: 'member' }).expect(201);
    const hers = await get(lena);
    const lines = (all: ActivityList, name: string) => all.items.filter((i) => i.item.name === name).map((i) => `${i.who?.displayName} ${i.what}`);
    expect(lines(hers, 'plan.txt')).toEqual(['tom changed', 'tom added']);
    expect(lines(hers, 'secret.txt')).toEqual([]);
    expect(hers.people.map((p) => p.displayName)).toEqual(['lena', 'tom']);
    expect((await get(tom, '&type=changed')).items.every((i) => i.what === 'changed')).toBe(true);
    expect((await get(tom, `&person=${lena.id}`)).items).toEqual([]);

    // Somebody else works on what was shared with her: she sees the work, and not who it was
    await call(tom, 'post', '/shares', { kind: 'person', itemId: secret.id, userId: lena.id, rights: 'view' }).expect(201);
    await call(tom, 'delete', `/workspaces/${team}/members/${lena.id}`).expect(204);
    const after = await get(lena);
    expect(lines(after, 'plan.txt')).toEqual([]);
    expect(lines(after, 'secret.txt')).toEqual(['tom shared', 'undefined added']);
    expect(after.items.find((i) => i.what === 'shared')!.to).toBeNull();
    expect((await get(lena, `&person=${tom.id}`)).items.map((i) => i.what)).toEqual(['shared']);
    expect((await get(tom)).items.find((i) => i.what === 'shared' && i.item.name === 'secret.txt')!.to).toEqual({ kind: 'person', name: 'lena' });
    const many = await folder(tom, 'Many');
    for (let i = 0; i < 5; i += 1) await put(tom, `m${i}.txt`, 'x', { parentId: many });
    expect((await get(tom)).items.filter((i) => i.item.parentId === many).map((i) => [i.what, i.files, i.item.folders[0]!.name])).toEqual([['added', 5, 'Many']]);
    // What lies in the trash inside of a shared folder is gone for her as well
    const inner = await folder(tom, 'Inner', many);
    await put(tom, 'inside.txt', 'x', { parentId: inner });
    await call(tom, 'post', '/shares', { kind: 'person', itemId: many, userId: lena.id, rights: 'view' }).expect(201);
    expect(lines(await get(lena), 'inside.txt')).toEqual(['undefined added']);
    await call(tom, 'delete', `/files/${inner}`).expect(204);
    expect(lines(await get(lena), 'inside.txt')).toEqual([]);
    await call(tom, 'delete', `/files/${many}`).expect(204);
    await call(tom, 'delete', `/files/${secret.id}`).expect(204);
    expect((await get(lena)).items).toEqual([]);
    for (const wrong of ['?zone=Nowhere', '?zone=UTC&days=400', '?zone=UTC&type=x']) await call(tom, 'get', `/activity${wrong}`).expect(400);
  });
});
