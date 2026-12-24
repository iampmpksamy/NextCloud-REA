import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Archive, BatchResult, FileItem, FolderListing, SearchResults, Share } from '@dainas/shared-types';
import { FilesService } from '../../apps/api/src/modules/files/files.service';
import { blobFile, call, names, put, text } from '../helpers/machine';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

describe('Several items at once', () => {
  let server: TestServer;
  let tom: Person;
  let lena: Person;
  let mira: Person;
  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena', 'mira'] });
    [tom, lena, mira] = [await server.signIn('tom'), await server.signIn('lena'), await server.signIn('mira')];
  });
  afterAll(() => server.close());
  const sql = (q: string, v: unknown[] = []) => server.storage.pool.query(q, v).then((r) => r.rows);
  const folder = async (p: Person, name: string, parentId: string | null = null, more = {}) => String((await call(p, 'post', '/files/folders', { parentId, name, ...more }).expect(201)).body.id);
  const share = async (p: Person, itemId: string, to: Person, rights: 'view' | 'edit') => (await call(p, 'post', '/shares', { kind: 'person', itemId, userId: to.id, rights }).expect(201)).body as Share;
  const batch = async (p: Person, input: object) => (await call(p, 'post', '/files/batch', input).expect(200)).body.items as BatchResult[];
  const list = async (p: Person, id: string) => ((await call(p, 'get', `/files?folder=${id}`).expect(200)).body as FolderListing).items;
  const inside = (id: string) => names(tom, `?folder=${id}`);
  const trashOf = async (p: Person) => ((await call(p, 'get', '/trash').expect(200)).body.items as FileItem[]).map((i) => i.name);
  const used = async (p: Person) => Number((await sql('SELECT used_bytes FROM spaces WHERE person_id = $1', [p.id]))[0].used_bytes);
  const codes = (r: BatchResult[]) => r.map((x) => x.error?.code ?? 'ok');

  it('moves, copies and deletes, and says for each item what happened', async () => {
    const [from, to] = [await folder(tom, 'from'), await folder(tom, 'to')];
    const [a, b, c] = [await put(tom, 'a.txt', 'a', { parentId: from }), await put(tom, 'b.txt', 'b', { parentId: from }), await put(tom, 'c.txt', 'c', { parentId: from })];
    await put(tom, 'b.txt', 'there before', { parentId: to });
    const foreign = await put(lena, 'hers.txt', 'private');
    const missing = crypto.randomUUID();
    const moved = await batch(tom, { action: 'move', ids: [a.id, b.id, foreign.id, missing, c.id], parentId: to });
    expect(codes(moved)).toEqual(['ok', 'NAME_TAKEN', 'NOT_FOUND', 'NOT_FOUND', 'ok']);
    expect(JSON.stringify(moved)).not.toContain('hers');
    expect([await inside(from), await inside(to)]).toEqual([['b.txt'], ['a.txt', 'b.txt', 'c.txt']]);

    expect(codes(await batch(tom, { action: 'copy', ids: [a.id, c.id], parentId: from }))).toEqual(['ok', 'ok']);
    expect(await inside(from)).toEqual(['a.txt', 'b.txt', 'c.txt']);
    expect(codes(await batch(tom, { action: 'trash', ids: [a.id, foreign.id, from] }))).toEqual(['ok', 'NOT_FOUND', 'ok']);
    expect(await inside(to)).toEqual(['b.txt', 'c.txt']);
    expect(await text(lena, foreign.id)).toBe('private');
    for (const bad of [{ action: 'move', ids: [a.id] }, { action: 'copy', ids: [] , parentId: null }, { action: 'erase', ids: [a.id] }, { action: 'trash', ids: Array.from({ length: 101 }, () => crypto.randomUUID()) }]) {
      await call(tom, 'post', '/files/batch', bad).expect(400);
    }
  });

  it('settles a taken name only as it was told, and what is replaced can be brought back', async () => {
    const [from, to] = [await folder(tom, 'names'), await folder(tom, 'names there')];
    const mine = await put(tom, 'Plan.txt', 'new', { parentId: from });
    await put(tom, 'plan.txt', 'old', { parentId: to });
    expect(codes(await batch(tom, { action: 'copy', ids: [mine.id], parentId: to }))).toEqual(['NAME_TAKEN']);
    expect((await batch(tom, { action: 'copy', ids: [mine.id], parentId: to, taken: 'number' }))[0]!.item!.name).toBe('Plan (2).txt');
    const [r] = await batch(tom, { action: 'move', ids: [mine.id], parentId: to, taken: 'replace' });
    expect(await text(tom, r!.item!.id)).toBe('new');
    expect(await inside(to)).toEqual(['Plan (2).txt', 'Plan.txt']);
    expect(await trashOf(tom)).toContain('plan.txt');
    // Beside itself: always a second one, never "replace it with itself"
    for (const taken of ['ask', 'replace']) expect((await batch(tom, { action: 'copy', ids: [mine.id], parentId: to, taken }))[0]!.item!.name).toMatch(/^Plan \([34]\)\.txt$/);
    expect(await text(tom, mine.id)).toBe('new');

    // Out of a folder of the same name, which would have to go for it
    const outer = await folder(tom, 'same');
    const inner = await folder(tom, 'same', outer);
    const kept = await put(tom, 'kept.txt', 'kept', { parentId: inner });
    for (const action of ['move', 'copy']) expect(codes(await batch(tom, { action, ids: [inner], parentId: null, taken: 'replace' }))).toEqual(['REPLACES_ITS_FOLDER']);
    expect(await text(tom, kept.id)).toBe('kept');
    for (const target of [outer, inner]) expect(codes(await batch(tom, { action: 'copy', ids: [outer], parentId: target }))).toEqual(['COPY_INTO_ITSELF']);
  });

  it('copies a folder with everything inside, but without its history, its trash and its shares', async () => {
    const root = await folder(tom, 'original');
    const deep = await folder(tom, 'deep', root);
    await folder(tom, 'empty', root);
    const file = await put(tom, 'f.txt', 'first', { parentId: deep });
    await put(tom, 'f.txt', 'second!', { parentId: deep, replaces: file.versionId });
    const gone = await put(tom, 'gone.txt', 'gone', { parentId: root });
    await call(tom, 'delete', `/files/${gone.id}`).expect(204);
    await share(tom, root, lena, 'view');
    const before = await used(tom);
    const [{ item }] = await batch(tom, { action: 'copy', ids: [root], parentId: null }) as [{ item: FileItem }];
    expect(item.name).toBe('original (2)');
    expect(await used(tom)).toBe(before + 'second!'.length);
    expect(await inside(item.id)).toEqual(['deep', 'empty']);
    const copy = (await list(tom, (await list(tom, item.id)).find((i) => i.name === 'deep')!.id))[0]!;
    expect([copy.id === file.id, await text(tom, copy.id)]).toEqual([false, 'second!']);
    expect((await call(tom, 'get', `/files/${copy.id}/versions`).expect(200)).body.items).toHaveLength(1);
    await call(lena, 'get', `/files/${copy.id}`).expect(404);
    // The original is changed and deleted for good: the copy keeps its content
    await call(tom, 'delete', `/files/${root}`).expect(204);
    await call(tom, 'delete', `/trash/${root}`).expect(200);
    expect(await text(tom, copy.id)).toBe('second!');
  });

  it('takes a copy of what was shared for viewing, and never writes where somebody may only look', async () => {
    const root = await folder(tom, 'to look at');
    const file = await put(tom, 'look.txt', 'shown', { parentId: root });
    const s = await share(tom, root, lena, 'view');
    const [r] = await batch(lena, { action: 'copy', ids: [root], parentId: null });
    expect(await text(lena, (await list(lena, r!.item!.id))[0]!.id)).toBe('shown');
    expect(codes(await batch(lena, { action: 'move', ids: [file.id], parentId: null }))).toEqual(['VIEW_ONLY']);
    expect(codes(await batch(lena, { action: 'trash', ids: [file.id] }))).toEqual(['VIEW_ONLY']);
    const own = await put(lena, 'from lena.txt', 'x');
    expect(codes(await batch(lena, { action: 'copy', ids: [own.id], parentId: root }))).toEqual(['VIEW_ONLY']);
    expect(codes(await batch(mira, { action: 'copy', ids: [file.id], parentId: null }))).toEqual(['NOT_FOUND']);

    await call(tom, 'patch', `/shares/${s.id}`, { rights: 'edit' }).expect(200);
    expect(codes(await batch(lena, { action: 'copy', ids: [own.id], parentId: root }))).toEqual(['ok']);
    expect(codes(await batch(lena, { action: 'move', ids: [file.id], parentId: null }))).toEqual(['LEAVES_SHARE']);
    expect(codes(await batch(lena, { action: 'trash', ids: [root, file.id] }))).toEqual(['SHARED_ITEM', 'ok']);
    expect(await inside(root)).toEqual(['from lena.txt']);
    await call(tom, 'delete', `/shares/${s.id}`).expect(204);
    expect(codes(await batch(lena, { action: 'copy', ids: [root], parentId: null }))).toEqual(['NOT_FOUND']);
  });

  it('counts a copy against the limit of the place it goes to', async () => {
    const big = await put(tom, 'big.bin', 'x'.repeat(5000));
    const space = String((await call(tom, 'post', '/workspaces', { name: 'Small', kind: 'family' }).expect(201)).body.id);
    await sql('UPDATE spaces SET quota_bytes = 6000 WHERE id = $1', [space]);
    expect(codes(await batch(tom, { action: 'copy', ids: [big.id], parentId: null, spaceId: space }))).toEqual(['ok']);
    expect(codes(await batch(tom, { action: 'copy', ids: [big.id], parentId: null, spaceId: space, taken: 'number' }))).toEqual(['QUOTA_EXCEEDED']);
    // Stored once, although it lies in two places
    expect((await sql('SELECT COUNT(*)::int AS n FROM blobs WHERE size = 5000'))[0].n).toBe(1);
  });

  it('replaces only what somebody was asked about', async () => {
    const [from, to] = [await folder(tom, 'asked'), await folder(tom, 'asked there')];
    const mine = await put(tom, 'x.txt', 'mine', { parentId: from });
    const first = await put(tom, 'x.txt', 'first', { parentId: to });
    const [asked] = await batch(tom, { action: 'move', ids: [mine.id], parentId: to });
    expect(asked!.error!.existing).toBe(first.id);
    await call(tom, 'delete', `/files/${first.id}`).expect(204);
    const other = await put(tom, 'x.txt', 'came later', { parentId: to });
    const again = { action: 'move', ids: [mine.id], parentId: to, taken: 'replace', replaces: { [mine.id]: first.id } };
    expect((await batch(tom, again))[0]!.error).toMatchObject({ code: 'NAME_TAKEN', existing: other.id });
    expect(await text(tom, other.id)).toBe('came later');
    expect(codes(await batch(tom, { ...again, replaces: { [mine.id]: other.id } }))).toEqual(['ok']);
  });

  it('keeps folders within 100 levels, however they get there', async () => {
    const chain = async (length: number) => {
      const ids: string[] = [];
      for (let i = 0; i < length; i += 1) ids.push(await folder(tom, i ? 'd' : `chain ${length} ${crypto.randomUUID()}`, ids.at(-1) ?? null));
      return ids;
    };
    const [long, short] = [await chain(60), await chain(41)];
    await call(tom, 'post', '/files/folders', { parentId: (await chain(100)).at(-1), name: 'one more' }).expect(422);
    for (const action of ['move', 'copy']) expect(codes(await batch(tom, { action, ids: [short[0]], parentId: long.at(-1) }))).toEqual(['TOO_DEEP']);
    // What lies in the trash counts, because it can come back
    await call(tom, 'delete', `/files/${short[40]}`).expect(204);
    expect(codes(await batch(tom, { action: 'move', ids: [short[0]], parentId: long.at(-1) }))).toEqual(['TOO_DEEP']);
    const space = String((await call(tom, 'post', '/workspaces', { name: 'Deep', kind: 'family' }).expect(201)).body.id);
    await sql('UPDATE spaces SET created_by = NULL WHERE id = $1', [space]); // Each person may make only three
    const there = String((await call(tom, 'post', '/files/folders', { spaceId: space, parentId: null, name: 'top' }).expect(201)).body.id);
    const hundred = await chain(100);
    expect(codes(await batch(tom, { action: 'move', ids: [hundred[0]], parentId: there }))).toEqual(['TOO_DEEP']);
    expect(codes(await batch(tom, { action: 'move', ids: [hundred[0]], parentId: null, spaceId: space }))).toEqual(['ok']);
  });

  it('refuses a download whose names alone would fill the memory', async () => {
    const root = await folder(tom, 'long names');
    await sql(`WITH RECURSIVE d AS (
        SELECT $1::uuid AS parent, gen_random_uuid() AS id, 1 AS l UNION ALL SELECT id, gen_random_uuid(), l + 1 FROM d WHERE l < 60)
      INSERT INTO nodes (id, space_id, parent_id, name, name_key, kind, revision) SELECT d.id, n.space_id, d.parent, repeat('n', 250), repeat('n', 250), 'folder', 1 FROM d, nodes n WHERE n.id = $1`, [root]);
    await sql(`WITH RECURSIVE d AS (SELECT id, space_id, 0 AS l FROM nodes WHERE id = $1 UNION ALL SELECT n.id, n.space_id, l + 1 FROM nodes n JOIN d ON n.parent_id = d.id)
      INSERT INTO nodes (space_id, parent_id, name, name_key, kind, revision) SELECT space_id, id, 'f' || g, 'f' || g, 'folder', 1 FROM d, generate_series(1, 4000) g WHERE l = 60`, [root]);
    await call(tom, 'post', '/files/archive', { ids: [root] }).expect(422);
  });

  it('stops copies when a place holds too many items', async () => {
    const files = server.app.get(FilesService);
    const before = files.mostInSpace;
    const one = await folder(mira, 'one');
    files.mostInSpace = 3;
    try {
      expect(codes(await batch(mira, { action: 'copy', ids: [one], parentId: null }))).toEqual(['ok']);
      expect(codes(await batch(mira, { action: 'copy', ids: [one], parentId: null }))).toEqual(['ok']);
      expect(codes(await batch(mira, { action: 'copy', ids: [one], parentId: null }))).toEqual(['SPACE_FULL_OF_ITEMS']);
    } finally {
      files.mostInSpace = before;
    }
  });

  it('goes by the new ending after renaming', async () => {
    const f = await put(tom, 'scan.dat', '%PDF-1.4');
    await call(tom, 'get', `/files/${f.id}/pdf`).expect(415);
    expect((await call(tom, 'patch', `/files/${f.id}`, { name: 'scan.pdf' }).expect(200)).body.mimeType).toBe('application/pdf');
    await call(tom, 'get', `/files/${f.id}/pdf`).expect(200);
  });

  it('copies in both directions at the same time without getting stuck', async () => {
    const space = String((await call(tom, 'post', '/workspaces', { name: 'Busy', kind: 'family' }).expect(201)).body.id);
    const here = await put(tom, 'here.txt', 'here');
    const there = await put(tom, 'there.txt', 'there', { spaceId: space });
    const all = await Promise.all(Array.from({ length: 12 }, (_, i) => batch(tom, i % 2 ? { action: 'copy', ids: [here.id], parentId: null, spaceId: space, taken: 'number' } : { action: 'copy', ids: [there.id], parentId: null, taken: 'number' })));
    expect(new Set(all.flatMap(codes))).toEqual(new Set(['ok']));
  });

  describe('as one download', () => {
    const start = async (p: Person, ids: string[]) => (await call(p, 'post', '/files/archive', { ids }).expect(201)).body as Archive;
    const fetchZip = async (r: ReturnType<typeof call>) => {
      const res = await r.buffer(true).parse((stream, done) => {
        const parts: Buffer[] = [];
        stream.on('data', (d: Buffer) => parts.push(d)).on('end', () => done(null, Buffer.concat(parts)));
      }).expect(200);
      expect(Number(res.headers['content-length'])).toBe((res.body as Buffer).length);
      return res.body as Buffer;
    };
    /** Read by another program, not by our own code. */
    const unpack = (zip: Buffer): Record<string, string> => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-zip-'));
      try {
        fs.writeFileSync(path.join(dir, 'x.zip'), zip);
        const code = 'import zipfile,json,sys\nz=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None\nprint(json.dumps({i.filename: z.read(i).decode() for i in z.infolist()}))';
        return JSON.parse(execFileSync('python3', ['-I', '-c', code, path.join(dir, 'x.zip')]).toString()) as Record<string, string>;
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    };

    it('packs folders with everything inside, and nothing that lies in the trash', async () => {
      const root = await folder(tom, 'Größe & más 写真');
      const sub = await folder(tom, 'sub', root);
      await folder(tom, 'empty', root);
      await put(tom, 'ä.txt', 'umlaut', { parentId: sub });
      await put(tom, 'nothing.txt', '', { parentId: sub });
      const gone = await put(tom, 'gone.txt', 'gone', { parentId: root });
      await call(tom, 'delete', `/files/${gone.id}`).expect(204);
      const a = await start(tom, [root]);
      expect(a).toMatchObject({ name: 'Größe & más 写真.zip', files: 2, bytes: 6 });
      expect(unpack(await fetchZip(call(tom, 'get', `/files/archive/${a.token}`)))).toEqual({
        'Größe & más 写真/': '', 'Größe & más 写真/empty/': '', 'Größe & más 写真/sub/': '', 'Größe & más 写真/sub/ä.txt': 'umlaut', 'Größe & más 写真/sub/nothing.txt': ''
      });
      // Two of the same name from different folders
      const [x, y] = [await put(tom, 'one.txt', 'x', { parentId: root }), await put(tom, 'ONE.txt', 'y', { parentId: sub })];
      const both = await start(tom, [x.id, y.id]);
      expect(both.name).toBe('Files.zip');
      expect(unpack(await fetchZip(call(tom, 'get', `/files/archive/${both.token}`)))).toEqual({ 'one.txt': 'x', 'ONE (2).txt': 'y' });
    });

    it('asks for access again when it is fetched, and belongs to one person', async () => {
      const root = await folder(tom, 'packed');
      await put(tom, 'p.txt', 'packed', { parentId: root });
      await call(lena, 'post', '/files/archive', { ids: [root] }).expect(404);
      const s = await share(tom, root, lena, 'view');
      const { token } = await start(lena, [root]);
      expect(unpack(await fetchZip(call(lena, 'get', `/files/archive/${token}`)))).toEqual({ 'packed/': '', 'packed/p.txt': 'packed' });
      await call(mira, 'get', `/files/archive/${token}`).expect(404);
      await server.http().get(`/api/v1/files/archive/${token}`).expect(401);
      await call(tom, 'delete', `/shares/${s.id}`).expect(204);
      await call(lena, 'get', `/files/archive/${token}`).expect(404);
    });

    it('breaks off when a file cannot be read, instead of looking complete', async () => {
      const root = await folder(tom, 'damaged');
      await put(tom, 'fine.txt', 'fine', { parentId: root });
      await put(tom, 'lost.txt', 'content that gets lost', { parentId: root });
      const { token } = await start(tom, [root]);
      fs.rmSync(blobFile({ server } as never, 'content that gets lost'));
      await expect(fetchZip(call(tom, 'get', `/files/archive/${token}`))).rejects.toThrow(/aborted|hang up/);
    });

    it('works through a public link, for nothing but the shared folder', async () => {
      const above = await folder(tom, 'above it');
      const root = await folder(tom, 'for everybody', above);
      const f = await put(tom, 'open.txt', 'open', { parentId: root });
      const { token } = (await call(tom, 'post', '/shares', { kind: 'link', itemId: root, expiresAt: new Date(Date.now() + 86_400_000).toISOString() }).expect(201)).body;
      const get = (id: string) => server.http().get(`/api/v1/public/${token}/files/${id}/archive`) as never as ReturnType<typeof call>;
      expect(unpack(await fetchZip(get(root)))).toEqual({ 'for everybody/': '', 'for everybody/open.txt': 'open' });
      expect(unpack(await fetchZip(get(f.id)))).toEqual({ 'open.txt': 'open' });
      await get(above).expect(404);
      await put(tom, 'doc.pdf', '%PDF-1.4', { parentId: root });
      const pdf = (await list(tom, root)).find((i) => i.name === 'doc.pdf')!;
      await server.http().get(`/api/v1/public/${token}/files/${pdf.id}/pdf`).expect(200).expect('Content-Type', /pdf/);
      await call(tom, 'patch', `/shares/${(await call(tom, 'get', `/shares?item=${root}`).expect(200)).body.items[0].id}`, { password: 'a long password' }).expect(200);
      await get(root).expect(401);
    });
  });

  it('opens a PDF inside our own pages only, and nothing else that way', async () => {
    const pdf = await put(tom, 'paper.pdf', '<script>alert(1)</script>');
    const res = await call(tom, 'get', `/files/${pdf.id}/pdf`).expect(200);
    expect(res.headers).toMatchObject({ 'content-type': 'application/pdf', 'x-content-type-options': 'nosniff', 'x-frame-options': 'SAMEORIGIN', 'content-security-policy': "frame-ancestors 'self'" });
    expect(res.headers['content-disposition']).toMatch(/^inline/);
    expect((await call(tom, 'get', `/files/${pdf.id}/content`).expect(200)).headers['content-disposition']).toMatch(/^attachment/);
    for (const name of ['page.html', 'picture.svg', 'a.txt']) {
      const other = await put(tom, name, '<script>alert(1)</script>');
      await call(tom, 'get', `/files/${other.id}/pdf`).expect(415);
    }
    await call(lena, 'get', `/files/${pdf.id}/pdf`).expect(404);
  });

  describe('search', () => {
    const search = async (p: Person, q: string, more = '') => (await call(p, 'get', `/search?q=${encodeURIComponent(q)}${more}`).expect(200)).body as SearchResults;
    const found = async (p: Person, q: string, more = '') => (await search(p, q, more)).items.map((i) => i.name).sort();

    it('finds by all words of the name, with place, type and date', async () => {
      const root = await folder(tom, 'Survey 2026');
      const sub = await folder(tom, 'photos', root);
      await put(tom, 'Site SURVEY north.pdf', 'x', { parentId: sub, modifiedAt: '2020-01-01T00:00:00.000Z' });
      await put(tom, 'north survey.jpg', 'x', { parentId: root });
      await put(tom, '100%_survey.txt', 'x');
      expect(await found(tom, 'survey')).toEqual(['100%_survey.txt', 'Site SURVEY north.pdf', 'Survey 2026', 'north survey.jpg']);
      expect(await found(tom, 'North  surVEY')).toEqual(['Site SURVEY north.pdf', 'north survey.jpg']);
      expect([await found(tom, '%'), await found(tom, 'y_n')]).toEqual([['100%_survey.txt'], []]);
      expect([await found(tom, 'survey', '&type=folder'), await found(tom, 'survey', '&type=image'), await found(tom, 'survey', '&type=document')]).toEqual([['Survey 2026'], ['north survey.jpg'], ['100%_survey.txt', 'Site SURVEY north.pdf']]);
      expect(await found(tom, 'survey', '&days=30')).not.toContain('Site SURVEY north.pdf');
      const hit = (await search(tom, 'site survey')).items[0]!;
      expect(hit).toMatchObject({ space: { kind: 'personal' }, by: null, folders: [{ id: root, name: 'Survey 2026' }, { id: sub, name: 'photos' }] });
      await call(tom, 'get', '/search?q=').expect(400);
      await call(tom, 'get', '/search?q=x&type=everything').expect(400);
    });

    it('finds nothing that the person cannot open', async () => {
      const above = await folder(tom, 'hidden above');
      const root = await folder(tom, 'zebra shared', above);
      const deep = await folder(tom, 'zebra deep', root);
      await put(tom, 'zebra.txt', 'x', { parentId: deep });
      await put(tom, 'zebra beside.txt', 'x', { parentId: above });
      const gone = await folder(tom, 'bin', root);
      await put(tom, 'zebra in the bin.txt', 'x', { parentId: gone });
      await call(tom, 'delete', `/files/${gone}`).expect(204);
      expect(await found(tom, 'zebra')).toEqual(['zebra beside.txt', 'zebra deep', 'zebra shared', 'zebra.txt']);
      expect(await found(lena, 'zebra')).toEqual([]);

      const s = await share(tom, root, lena, 'view');
      await share(tom, deep, lena, 'edit');
      const seen = await search(lena, 'zebra');
      expect(seen.items.map((i) => i.name).sort()).toEqual(['zebra deep', 'zebra shared', 'zebra.txt']);
      expect(JSON.stringify(seen)).not.toMatch(new RegExp(`hidden|${above}`));
      expect(seen.items.find((i) => i.name === 'zebra.txt')).toMatchObject({ space: null, by: 'tom', folders: [{ name: 'zebra shared' }, { name: 'zebra deep' }] });
      expect(seen.items.find((i) => i.id === root)).toMatchObject({ parentId: null, folders: [] });
      expect([await found(lena, 'zebra', '&where=mine'), (await found(lena, 'zebra', '&where=shared')).length]).toEqual([[], 3]);
      // Ended by its date, although the row is still there
      await sql(`UPDATE shares SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [s.id]);
      expect(await found(lena, 'zebra')).toEqual(['zebra deep', 'zebra.txt']);

      // In the trash, also through a folder above
      await call(tom, 'delete', `/files/${above}`).expect(204);
      expect([await found(tom, 'zebra'), await found(lena, 'zebra')]).toEqual([[], []]);
    });

    it('looks into workspaces of the person, and into one of them on request', async () => {
      const space = String((await call(tom, 'post', '/workspaces', { name: 'Garden', kind: 'family' }).expect(201)).body.id);
      await put(tom, 'tulip.txt', 'x', { spaceId: space });
      await put(tom, 'tulip mine.txt', 'x');
      expect([await found(tom, 'tulip'), await found(tom, 'tulip', `&where=${space}`), await found(tom, 'tulip', '&where=mine')]).toEqual([['tulip mine.txt', 'tulip.txt'], ['tulip.txt'], ['tulip mine.txt']]);
      expect([await found(lena, 'tulip'), await found(lena, 'tulip', `&where=${space}`)]).toEqual([[], []]);
      await call(tom, 'post', `/workspaces/${space}/members`, { username: 'lena' }).expect(201);
      expect(await found(lena, 'tulip')).toEqual(['tulip.txt']);
    });

    it('stays fast with a large trash', async () => {
      const root = await folder(tom, 'crowd');
      const add = (name: string, n: number, trashed: string) => sql(`INSERT INTO nodes (space_id, parent_id, name, name_key, kind, revision, trashed_at) SELECT space_id, id, '${name} ' || g, '${name} ' || g, 'folder', 1, ${trashed} FROM nodes, generate_series(1, ${n}) g WHERE id = $1`, [root]);
      await add('crowd', 20_000, 'NULL');
      await add('crowded out', 30_000, 'NOW()');
      await sql('ANALYZE nodes');
      const from = Date.now();
      expect((await search(tom, 'crowd 1')).items).toHaveLength(50); // More than half of them have a 1
      expect(Date.now() - from).toBeLessThan(3000); // Took many seconds when each item was compared with the whole trash
    }, 30_000);

    it('gives long results in pages', async () => {
      const root = await folder(tom, 'leaf 0');
      await sql(`INSERT INTO nodes (space_id, parent_id, name, name_key, kind, revision) SELECT space_id, id, 'leaf ' || g, 'leaf ' || g, 'folder', 1 FROM nodes, generate_series(1, 120) g WHERE id = $1`, [root]);
      const pages = [await search(tom, 'leaf '), await search(tom, 'leaf ', '&offset=50'), await search(tom, 'leaf ', '&offset=100')];
      expect(pages.map((p) => [p.items.length, p.hasMore])).toEqual([[50, true], [50, true], [21, false]]);
      expect(new Set(pages.flatMap((p) => p.items.map((i) => i.id))).size).toBe(121);
    });
  });
});
