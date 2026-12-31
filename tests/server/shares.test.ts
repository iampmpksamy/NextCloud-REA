import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FileItem, FolderListing, PublicListing, Share } from '@dainas/shared-types';
import { Lifecycle } from '../../apps/api/src/app.module';
import { BlobStore } from '../../apps/api/src/modules/files/blob-store';
import { deviceToken } from '../helpers/device';
import { call, type Machine, machine, newest, put, sha, text } from '../helpers/machine';
import type { Person } from '../helpers/test-server';

const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();

describe('Sharing', () => {
  let m: Machine;
  let tom: Person;
  let lena: Person;
  let mira: Person;
  const signIn = async () => {
    [tom, lena, mira] = [await m.server.signIn('tom'), await m.server.signIn('lena'), await m.server.signIn('mira')];
    m.admin = await m.server.signIn('admin');
  };
  beforeAll(async () => {
    m = await machine(['admin', 'tom', 'lena', 'mira']);
    await signIn();
  });
  afterAll(() => m.close());
  const sql = (q: string, v: unknown[] = []) => m.server.storage.pool.query(q, v).then((r) => r.rows);
  const folder = async (p: Person, name: string, parentId: string | null = null, more = {}) => String((await call(p, 'post', '/files/folders', { parentId, name, ...more }).expect(201)).body.id);
  const share = async (p: Person, itemId: string, to: Person, rights: 'view' | 'edit', more = {}) =>
    (await call(p, 'post', '/shares', { kind: 'person', itemId, userId: to.id, rights, ...more }).expect(201)).body as Share;
  const link = async (p: Person, itemId: string, more = {}) =>
    (await call(p, 'post', '/shares', { kind: 'link', itemId, expiresAt: inDays(5), ...more }).expect(201)).body as Share & { token: string };
  const list = async (p: Person, id: string) => (await call(p, 'get', `/files?folder=${id}`).expect(200)).body as FolderListing;
  const inside = (parentId: string) => ({ parentId });
  const guest = (url: string) => m.server.http().get(`/api/v1/public/${url}`);

  it('gives exactly the shared folder, and nothing beside or above it', async () => {
    const above = await folder(tom, 'secret project name');
    const root = await folder(tom, 'for lena', above);
    const deep = await folder(tom, 'deep', root);
    const file = await put(tom, 'plan.txt', 'the plan', inside(deep));
    const beside = await put(tom, 'private.txt', 'not yours', inside(above));
    for (const id of [root, deep, file.id]) await call(lena, 'get', `/files/${id}`).expect(404);

    await share(tom, root, lena, 'view');
    const seen = await list(lena, deep);
    expect(seen).toMatchObject({ space: null, share: { rights: 'view', by: 'tom' }, path: [{ id: root, name: 'for lena' }, { id: deep, name: 'deep' }] });
    expect(JSON.stringify([seen, await list(lena, root), (await call(lena, 'get', `/files/${root}`).expect(200)).body])).not.toMatch(new RegExp(`secret project|${above}`));
    expect(await text(lena, file.id)).toBe('the plan');
    for (const id of [above, beside.id]) for (const url of [`/files/${id}`, `/files/${id}/content`, `/files?folder=${id}`, `/shares?item=${id}`]) await call(lena, 'get', url).expect((r) => expect([400, 404]).toContain(r.status));
    // The space stays closed: its top, its trash, its changes, and its history
    const [{ space_id: space }] = await sql('SELECT space_id FROM nodes WHERE id = $1', [root]);
    for (const url of [`/files?space=${space}`, `/files?space=${space}&folder=${root}`, `/trash?space=${space}`, `/sync/changes?space=${space}`, `/files/${file.id}/versions`]) await call(lena, 'get', url).expect(404);
    await call(mira, 'get', `/files/${file.id}`).expect(404);
  });

  it('for viewing changes nothing, for editing only what is inside', async () => {
    const root = await folder(tom, 'rights');
    const file = await put(tom, 'a.txt', 'first', inside(root));
    const sub = await folder(tom, 'sub', root);
    const outside = await folder(tom, 'outside');
    const s = await share(tom, root, lena, 'view');
    const refused = async (work: PromiseLike<{ status: number; body: { code: string } }>, code: string) => expect(await Promise.resolve(work).then((r) => [r.status, r.body.code])).toEqual([403, code]);
    const upload = (more: object) => call(lena, 'post', '/uploads', { parentId: root, name: 'x.txt', size: 1, ...more });
    await refused(upload({}), 'VIEW_ONLY');
    await refused(upload({ fileId: file.id, replaces: file.versionId }), 'VIEW_ONLY');
    await refused(call(lena, 'post', '/files/folders', { parentId: root, name: 'x' }), 'VIEW_ONLY');
    await refused(call(lena, 'patch', `/files/${file.id}`, { name: 'x' }), 'VIEW_ONLY');
    await refused(call(lena, 'delete', `/files/${file.id}`), 'VIEW_ONLY');
    await refused(call(lena, 'patch', `/shares/${s.id}`, { rights: 'edit' }).then((r) => ({ status: r.status === 404 ? 403 : r.status, body: { code: r.status === 404 ? 'OK' : 'BAD' } })), 'OK');

    await call(tom, 'patch', `/shares/${s.id}`, { rights: 'edit' }).expect(200);
    const added = await put(lena, 'from lena.txt', 'hello', inside(root));
    const [row] = await sql('SELECT s.person_id, v.created_by FROM nodes n JOIN spaces s ON s.id = n.space_id JOIN versions v ON v.id = n.version_id WHERE n.id = $1', [added.id]);
    expect(row).toEqual({ person_id: tom.id, created_by: lena.id }); // It belongs to Tom, and he sees who wrote it
    await call(lena, 'patch', `/files/${added.id}`, { name: 'renamed.txt', parentId: sub }).expect(200);
    await put(lena, 'a.txt', 'second', { ...inside(root), replaces: file.versionId });
    expect((await call(tom, 'get', `/files/${file.id}/versions`).expect(200)).body.items).toHaveLength(2);
    await call(lena, 'get', `/files/${file.id}/versions`).expect(404); // What it said before is not part of the share

    // Not the shared folder itself, and nothing leaves it or comes in from elsewhere
    await refused(call(lena, 'patch', `/files/${root}`, { name: 'mine now' }), 'SHARED_ITEM');
    await refused(call(lena, 'delete', `/files/${root}`), 'SHARED_ITEM');
    const [{ id: hers }] = await sql('SELECT id FROM spaces WHERE person_id = $1', [lena.id]);
    for (const to of [{ parentId: null }, { parentId: null, spaceId: hers }, { parentId: sub, spaceId: hers }]) await refused(call(lena, 'patch', `/files/${added.id}`, to), 'LEAVES_SHARE');
    await call(lena, 'patch', `/files/${added.id}`, { parentId: outside }).expect(404);
    const own = await put(lena, 'own.txt', 'own');
    await call(lena, 'patch', `/files/${own.id}`, { parentId: root }).expect(404);
    await call(lena, 'post', '/files/folders', { parentId: root, spaceId: hers, name: 'x' }).expect(404);
    // Sharing on is not hers to do
    await refused(call(lena, 'post', '/shares', { kind: 'person', itemId: file.id, userId: mira.id, rights: 'view' }), 'CANNOT_SHARE');
    await refused(call(lena, 'post', '/shares', { kind: 'link', itemId: file.id, expiresAt: inDays(1) }), 'CANNOT_SHARE');

    await call(lena, 'delete', `/files/${added.id}`).expect(204);
    await call(lena, 'get', `/files/${added.id}`).expect(404);
    await call(lena, 'post', `/trash/${added.id}/restore`).expect(404);
    await call(tom, 'post', `/trash/${added.id}/restore`).expect(200); // It went into Tom's trash
  });

  it('lets somebody write a single file, under its name and only over the version they saw', async () => {
    const parent = await folder(tom, 'parent');
    const file = await put(tom, 'single.txt', 'one', inside(parent));
    await share(tom, file.id, lena, 'edit');
    expect((await call(lena, 'get', `/files/${file.id}`).expect(200)).body.parentId).toBeNull();
    const send = async (content: string, more: object) => {
      const { id } = (await call(lena, 'post', '/uploads', { parentId: null, name: 'other name.html', size: content.length, ...more }).expect(201)).body;
      await call(lena, 'put', `/uploads/${id}?offset=0`).set('Content-Type', 'application/octet-stream').send(Buffer.from(content)).expect(200);
      return call(lena, 'post', `/uploads/${id}/complete`, { sha256: sha(Buffer.from(content)) });
    };
    const done = (await send('two', { fileId: file.id, replaces: file.versionId }).then((r) => r)).body as FileItem;
    expect(done).toMatchObject({ id: file.id, name: 'single.txt', parentId: null, mimeType: 'text/plain' });
    expect(await text(tom, file.id)).toBe('two');
    const conflict = (await send('three', { fileId: file.id, replaces: file.versionId })).body;
    expect(conflict).toMatchObject({ code: 'VERSION_CONFLICT', details: { existing: { id: file.id, parentId: null } } });
    expect(JSON.stringify(conflict)).not.toContain(parent);
    await call(lena, 'post', '/uploads', { parentId: null, name: 'x', size: 1, fileId: file.id }).expect(400);
    await call(lena, 'post', '/uploads', { parentId: parent, name: 'x', size: 1 }).expect(404);
    await call(mira, 'post', '/uploads', { parentId: null, name: 'x', size: 1, fileId: file.id, replaces: file.versionId }).expect(404);
  });

  it('ends at once, also in the middle of an upload, by a date, and in the trash', async () => {
    const root = await folder(tom, 'ends');
    const file = await put(tom, 'e.txt', 'e', inside(root));
    let s = await share(tom, root, lena, 'edit');
    const begun = String((await call(lena, 'post', '/uploads', { parentId: root, name: 'late.txt', size: 4 }).expect(201)).body.id);
    const chunk = () => call(lena, 'put', `/uploads/${begun}?offset=0`).set('Content-Type', 'application/octet-stream').send(Buffer.from('late'));
    await chunk().expect(200);
    await call(tom, 'delete', `/shares/${s.id}`).expect(204);
    await call(lena, 'post', `/uploads/${begun}/complete`, { sha256: sha(Buffer.from('late')) }).expect(404);
    await call(lena, 'get', `/uploads/${begun}`).expect(404);
    await call(lena, 'get', `/files/${file.id}`).expect(404);
    expect((await list(tom, root)).items.map((i) => i.name)).toEqual(['e.txt']);

    s = await share(tom, root, lena, 'edit', { expiresAt: inDays(1) });
    await call(lena, 'get', `/files/${file.id}`).expect(200);
    await sql(`UPDATE shares SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1`, [s.id]);
    await call(lena, 'get', `/files/${file.id}`).expect(404);
    expect((await call(lena, 'get', '/shares?view=with-me').expect(200)).body.items.map((x: Share) => x.id)).not.toContain(s.id);
    s = await share(tom, root, lena, 'view'); // What has ended is not in the way
    await call(tom, 'delete', `/files/${root}`).expect(204);
    await call(lena, 'get', `/files/${file.id}`).expect(404);
    await call(tom, 'post', `/trash/${root}/restore`).expect(200);
    await call(lena, 'get', `/files/${file.id}`).expect(200);
    // She does not want it
    await call(mira, 'delete', `/shares/${s.id}`).expect(404);
    await call(lena, 'delete', `/shares/${s.id}`).expect(204);
    await call(lena, 'get', `/files/${file.id}`).expect(404);
    // Deleted for good, and moved to another space: the share goes too
    await share(tom, file.id, lena, 'view');
    await share(tom, root, mira, 'view');
    const ws = String((await call(tom, 'post', '/workspaces', { name: 'New home', kind: 'business' }).expect(201)).body.id);
    await call(tom, 'patch', `/files/${root}`, { parentId: null, spaceId: ws }).expect(200);
    expect(await sql('SELECT 1 FROM shares WHERE node_id = ANY($1::uuid[])', [[root, file.id]])).toEqual([]);
  });

  it('with a workspace reaches its members, as long as they are members', async () => {
    const ws = String((await call(lena, 'post', '/workspaces', { name: 'Studio', kind: 'business' }).expect(201)).body.id);
    const root = await folder(tom, 'for the studio');
    const file = await put(tom, 's.txt', 's', inside(root));
    const give = () => call(tom, 'post', '/shares', { kind: 'space', itemId: root, spaceId: ws, rights: 'edit' });
    await give().expect(404); // Tom is not in it, and does not learn that it exists
    await call(lena, 'post', `/workspaces/${ws}/members`, { username: 'tom', role: 'member' }).expect(201);
    await give().expect(201);
    expect((await give().expect(409)).body.code).toBe('ALREADY_SHARED');
    await call(lena, 'get', `/files/${file.id}`).expect(200);
    await call(mira, 'get', `/files/${file.id}`).expect(404);
    await call(lena, 'post', `/workspaces/${ws}/members`, { username: 'mira', role: 'member' }).expect(201);
    await call(mira, 'get', `/files/${file.id}`).expect(200);
    await call(lena, 'delete', `/workspaces/${ws}/members/${mira.id}`).expect(204);
    await call(mira, 'get', `/files/${file.id}`).expect(404);
    const [item] = (await call(tom, 'get', '/files').expect(200)).body.items.filter((i: FileItem) => i.id === root);
    expect(item.access).toEqual({ people: 1, link: false }); // Lena; not himself
    expect((await list(tom, root)).items[0]!.access).toEqual({ people: 1, link: false }); // Through the folder above
    expect((await list(lena, root)).items[0]!.access).toBeUndefined();
  });

  it('of workspace files is for owners and managers, and ends with their role', async () => {
    const ws = String((await call(tom, 'post', '/workspaces', { name: 'Office', kind: 'business' }).expect(201)).body.id);
    for (const [username, role] of [['lena', 'manager'], ['mira', 'member']]) await call(tom, 'post', `/workspaces/${ws}/members`, { username, role }).expect(201);
    const files = await Promise.all(['one', 'two'].map((n) => put(tom, `${n}.txt`, n, { spaceId: ws })));
    expect((await call(mira, 'post', '/shares', { kind: 'link', itemId: files[0]!.id, expiresAt: inDays(1) }).expect(403)).body.code).toBe('CANNOT_SHARE');
    expect((await call(lena, 'post', '/shares', { kind: 'person', itemId: files[0]!.id, userId: mira.id, rights: 'edit' }).expect(409)).body.code).toBe('ALREADY_MEMBER');
    const byLena = await link(lena, files[0]!.id);
    const byTom = await link(tom, files[1]!.id);
    await guest(byLena.token).expect(200);
    await call(tom, 'put', `/workspaces/${ws}/members/${lena.id}`, { role: 'member' }).expect(200);
    await guest(byLena.token).expect(404);
    await guest(byTom.token).expect(200);
    await call(mira, 'delete', `/shares/${byTom.id}`).expect(404);
    await call(tom, 'put', `/workspaces/${ws}/members/${lena.id}`, { role: 'manager' }).expect(200);
    await guest(byLena.token).expect(404); // It does not come back with the role
    const again = await link(lena, files[0]!.id);
    await call(tom, 'delete', `/workspaces/${ws}/members/${lena.id}`).expect(204);
    await guest(again.token).expect(404);
  });

  it('leaves nothing behind that takes up storage, and lets everybody cancel their own upload', async () => {
    const root = await folder(tom, 'full');
    await sql('DELETE FROM uploads WHERE result IS NULL'); // Of the tests before
    const [{ used, id: space }] = await sql('SELECT used_bytes AS used, id FROM spaces WHERE person_id = $1', [tom.id]);
    await sql('UPDATE spaces SET quota_bytes = $2 WHERE id = $1', [space, Number(used) + 1000]);
    const begin = async () => String((await call(lena, 'post', '/uploads', { parentId: root, name: 'huge.bin', size: 1000 }).expect(201)).body.id);
    const mine = (status: number) => call(tom, 'post', '/uploads', { parentId: null, name: 'one.txt', size: 1 }).expect(status);
    const free = async () => call(tom, 'delete', `/uploads/${(await mine(201)).body.id}`).expect(204);
    let s = await share(tom, root, lena, 'edit');
    await begin();
    await mine(507);
    await call(tom, 'patch', `/shares/${s.id}`, { rights: 'view' }).expect(200);
    await free();
    await call(tom, 'patch', `/shares/${s.id}`, { rights: 'edit' }).expect(200);
    await begin();
    await call(tom, 'delete', `/shares/${s.id}`).expect(204);
    await free();
    s = await share(tom, root, lena, 'edit');
    await begin();
    const kept = await begin().catch(() => null);
    expect(kept).toBeNull();
    await sql(`UPDATE shares SET expires_at = NOW() WHERE id = $1`, [s.id]);
    await mine(507);
    const [{ id }] = await sql('SELECT id FROM uploads WHERE user_id = $1 AND result IS NULL', [lena.id]);
    await call(lena, 'put', `/uploads/${id}?offset=0`).set('Content-Type', 'application/octet-stream').send(Buffer.from('x')).expect(404); // Ended by its date
    await call(mira, 'delete', `/uploads/${id}`).expect(404);
    await call(lena, 'delete', `/uploads/${id}`).expect(204);
    await free();
    // By its date, without anybody doing something
    s = await share(tom, root, lena, 'edit');
    await begin();
    await sql(`UPDATE shares SET expires_at = NOW() WHERE id = $1`, [s.id]);
    await m.server.app.get(Lifecycle).tidy();
    await free();
    await sql('UPDATE spaces SET quota_bytes = NULL WHERE id = $1', [space]);
  });

  it('lets nobody stay inside after leaving a workspace', async () => {
    const ws = String((await call(tom, 'post', '/workspaces', { name: 'Left', kind: 'business' }).expect(201)).body.id);
    const root = await folder(tom, 'project', null, { spaceId: ws });
    const file = await put(tom, 'p.txt', 'p', inside(root));
    await share(tom, root, lena, 'edit'); // Before she became a member
    await call(tom, 'post', `/workspaces/${ws}/members`, { username: 'lena', role: 'member' }).expect(201);
    await call(tom, 'delete', `/workspaces/${ws}/members/${lena.id}`).expect(204);
    await call(lena, 'get', `/files/${file.id}`).expect(404);

    // Out of the workspace that something was shared with, while the last step of an upload runs
    const team = String((await call(mira, 'post', '/workspaces', { name: 'Team', kind: 'business' }).expect(201)).body.id);
    for (const username of ['lena', 'tom']) await call(mira, 'post', `/workspaces/${team}/members`, { username, role: 'member' }).expect(201);
    const box = await folder(tom, 'box');
    await call(tom, 'post', '/shares', { kind: 'space', itemId: box, spaceId: team, rights: 'edit' }).expect(201);
    const store = m.server.app.get(BlobStore);
    const adopt = store.adopt.bind(store);
    let reached: () => void = () => undefined;
    const waiting = new Promise<void>((r) => (reached = r));
    let go: () => void = () => undefined;
    const gate = new Promise<void>((r) => (go = r));
    const spy = vi.spyOn(store, 'adopt').mockImplementation(async (...a) => {
      reached();
      await gate;
      return adopt(...a);
    });
    const order: string[] = [];
    const upload = put(lena, 'last.txt', 'last', inside(box)).then(() => order.push('saved'));
    await waiting;
    const removal = Promise.resolve(call(mira, 'delete', `/workspaces/${team}/members/${lena.id}`).expect(204)).then(() => order.push('removed'));
    await new Promise((r) => setTimeout(r, 400));
    expect(order).toEqual([]); // The removal is not confirmed while something of hers is still being written
    go();
    await Promise.all([upload, removal]);
    spy.mockRestore();
    expect(order.toSorted()).toEqual(['removed', 'saved']);
    await call(lena, 'post', '/uploads', { parentId: box, name: 'x', size: 1 }).expect(404);
  });

  it('finds people, but only the own workspaces', async () => {
    const find = async (p: Person, q: string) => ((await call(p, 'get', `/sharees?q=${encodeURIComponent(q)}`).expect(200)).body.items as Array<{ name: string }>).map((i) => i.name);
    expect(await find(tom, 'LEN')).toEqual(['lena']);
    expect(await find(tom, 'to')).not.toContain('tom');
    expect(await find(tom, 'l')).toEqual([]);
    expect(await find(tom, '%%')).toEqual([]);
    expect(await find(tom, 'Office')).toEqual(['Office']);
    expect(await find(m.admin, 'Office')).toEqual([]);
    expect(await find(mira, 'New home')).toEqual([]);
  });

  describe('by a public link', () => {
    let root: string;
    let file: { id: string };
    let beside: { id: string };
    beforeAll(async () => {
      const above = await folder(tom, 'above the link');
      root = await folder(tom, 'Holiday', above);
      file = await put(tom, 'page.html', '<script>alert(1)</script>', inside(root));
      beside = await put(tom, 'beside.txt', 'beside', inside(above));
    });

    it('shows only this item, without an account, and never as a page', async () => {
      const l = await link(tom, root);
      expect(l.token).toMatch(/^[\w-]{32}$/);
      expect(JSON.stringify(await sql('SELECT s::text AS row FROM shares s'))).not.toContain(l.token);
      expect(JSON.stringify((await call(tom, 'get', `/shares?item=${root}`).expect(200)).body)).not.toContain(l.token);
      const seen = await guest(l.token).expect(200);
      expect(seen.body).toEqual({ locked: false, item: { id: root, name: 'Holiday', kind: 'folder', size: 0, modifiedAt: expect.any(String) }, by: 'tom', expiresAt: l.expiresAt });
      expect(seen.headers['x-robots-tag']).toContain('noindex');
      const { path, items } = (await guest(`${l.token}/files`).expect(200)).body as PublicListing;
      expect([path.map((p) => p.name), items.map((i) => i.name)]).toEqual([['Holiday'], ['page.html']]);
      const content = await guest(`${l.token}/files/${file.id}/content`).expect(200);
      expect(content.headers['content-disposition']).toMatch(/^attachment/);
      expect(content.text).toContain('alert');
      for (const id of [beside.id, 'x', l.id]) await guest(`${l.token}/files/${id}/content`).expect(404);
      await guest(`${l.token}/files?folder=${beside.id}`).expect(404);
      // It opens nothing else, and lets nobody write
      for (const token of ['x', 'A'.repeat(32), `${l.token}A`, l.id]) await guest(token).expect(404);
      await m.server.http().get(`/api/v1/files/${file.id}`).set('Authorization', `Bearer ${l.token}`).expect(401);
      await call(tom, 'delete', `/files/${file.id}`).expect(204);
      await guest(`${l.token}/files/${file.id}/content`).expect(404);
      await call(tom, 'post', `/trash/${file.id}/restore`).expect(200);
      // Out of the trash it does not work again by itself: nobody would remember it
      const inner = await link(tom, file.id);
      await call(tom, 'delete', `/files/${root}`).expect(204);
      await call(tom, 'post', `/trash/${root}/restore`).expect(200);
      await guest(l.token).expect(404);
      await guest(inner.token).expect(404);
      await guest(`${l.token}/files/${file.id}/content`).expect(404);
    });

    it('with a password tells nothing before it, and locks again when it changes', async () => {
      const l = await link(tom, root, { password: 'sunny beach' });
      const agent = (await import('supertest')).default.agent(m.server.app.getHttpServer());
      const at = `/api/v1/public/${l.token}`;
      expect((await agent.get(at).expect(200)).body).toEqual({ locked: true });
      for (const url of ['/files', `/files/${file.id}/content`]) expect((await agent.get(at + url).expect(401)).body.code).toBe('LINK_LOCKED');
      await agent.post(`${at}/unlock`).send({ password: 'wrong' }).expect(403);
      const res = await agent.post(`${at}/unlock`).send({ password: 'sunny beach' }).expect(204);
      expect(String(res.headers['set-cookie'])).toMatch(/HttpOnly.*SameSite=Strict/);
      expect((await agent.get(at).expect(200)).body.locked).toBe(false);
      await agent.get(`${at}/files/${file.id}/content`).expect(200);
      // The cookie of one link opens no other, and cannot be made longer
      const other = await link(tom, file.id, { password: 'sunny beach' });
      const [cookie] = String(res.headers['set-cookie']).split(';');
      const [name, value] = decodeURIComponent(cookie!).split('=') as [string, string];
      const [until, mac] = value.split('.') as [string, string];
      const asCookie = (n: string, v: string, token: string) => m.server.http().get(`/api/v1/public/${token}/files/${file.id}/content`).set('Cookie', `${n}=${v}`);
      await asCookie(name, value, l.token).expect(200);
      await asCookie(`dainas_link_${other.id.slice(0, 8)}`, value, other.token).expect(401);
      await asCookie(name, `${Number(until) + 1}.${mac}`, l.token).expect(401);
      await call(tom, 'patch', `/shares/${l.id}`, { password: 'rainy forest' }).expect(200);
      expect((await agent.get(at).expect(200)).body).toEqual({ locked: true });
      await call(tom, 'patch', `/shares/${l.id}`, { password: null }).expect(200);
      expect((await guest(l.token).expect(200)).body.locked).toBe(false);
      for (const id of [l.id, other.id]) await call(tom, 'delete', `/shares/${id}`).expect(204);
    });

    it('is made and opened wider only by somebody who has just confirmed who they are, and never by a device', async () => {
      const doc = await put(tom, 'confirmed.txt', 'x', inside(root));
      const make = (more = {}) => call(tom, 'post', '/shares', { kind: 'link', itemId: doc.id, expiresAt: inDays(5), ...more });
      const change = (id: string, body: object) => call(tom, 'patch', `/shares/${id}`, body);
      const code = async (work: ReturnType<typeof make>) => (await work.expect(403)).body.code as string;
      const l = await link(tom, doc.id, { password: 'long enough' });
      const old = (minutes: number) => sql('UPDATE sessions SET confirmed_at = NOW() - make_interval(mins => $2) WHERE user_id = $1', [tom.id, minutes]);
      await old(11);
      expect(await code(make({ replace: true }))).toBe('CONFIRM_SIGN_IN');
      for (const body of [{ password: null }, { password: 'another one' }, { expiresAt: inDays(6) }]) expect(await code(change(l.id, body)), JSON.stringify(body)).toBe('CONFIRM_SIGN_IN');
      await call(lena, 'patch', `/shares/${l.id}`, { password: null }).expect(404); // Others learn nothing
      expect((await guest(l.token).expect(200)).body.locked).toBe(true);
      // Making it narrower, and sharing with people of this server, goes on as before
      await change(l.id, { expiresAt: inDays(2) }).expect(200);
      await share(tom, doc.id, lena, 'view');

      const token = await old(0).then(() => deviceToken(m.server, tom, 'laptop'));
      const device = (method: 'post' | 'patch', url: string, body: object) => m.server.http()[method](`/api/v1${url}`).set('Authorization', `Bearer ${token}`).send(body);
      expect(await code(device('post', '/shares', { kind: 'link', itemId: doc.id, expiresAt: inDays(5), replace: true }))).toBe('BROWSER_ONLY');
      expect(await code(device('patch', `/shares/${l.id}`, { password: null }))).toBe('BROWSER_ONLY');

      const { token: next } = (await make({ replace: true }).expect(201)).body;
      await guest(l.token).expect(404);
      await guest(next).expect(200);
      expect((await call(tom, 'get', `/shares?item=${doc.id}`).expect(200)).body.items.filter((s: Share) => s.kind === 'link' && !s.through)).toHaveLength(1);
    });

    it('follows the rules of the server, and all links stop when they are turned off', async () => {
      const rules = (body: object, p = m.admin) => call(p, 'put', '/admin/sharing', body);
      await rules({ links: true, maxDays: null, passwordRequired: false }, tom).expect(403);
      expect((await call(tom, 'get', '/shares/policy').expect(200)).body).toEqual({ links: true, maxDays: 90, passwordRequired: false });
      const make = (more: object) => call(tom, 'post', '/shares', { kind: 'link', itemId: root, ...more });
      expect((await make({}).expect(422)).body.code).toBe('END_REQUIRED');
      expect((await make({ expiresAt: inDays(92) }).expect(422)).body.code).toBe('END_TOO_LATE');
      await make({ expiresAt: inDays(-1) }).expect(400);
      const l = await link(tom, root);
      expect((await make({ expiresAt: inDays(1) }).expect(409)).body.code).toBe('ALREADY_SHARED');
      expect((await call(tom, 'patch', `/shares/${l.id}`, { expiresAt: null }).expect(422)).body.code).toBe('END_REQUIRED');
      await call(tom, 'patch', `/shares/${l.id}`, { rights: 'edit' }).expect(400);
      await rules({ links: true, maxDays: null, passwordRequired: true }).expect(200);
      expect((await call(tom, 'patch', `/shares/${l.id}`, { expiresAt: null }).expect(422)).body.code).toBe('PASSWORD_REQUIRED');
      await call(tom, 'patch', `/shares/${l.id}`, { expiresAt: null, password: 'long enough' }).expect(200);
      await rules({ links: false, maxDays: 90, passwordRequired: false }).expect(200);
      await guest(l.token).expect(404);
      expect((await call(tom, 'post', '/shares', { kind: 'link', itemId: file.id, expiresAt: inDays(1) }).expect(403)).body.code).toBe('LINKS_OFF');
      await rules({ links: true, maxDays: 90, passwordRequired: false }).expect(200);
      await guest(l.token).expect(200);
      // Whoever made it is no longer trusted
      await sql('UPDATE users SET disabled_at = NOW() WHERE id = $1', [tom.id]);
      await guest(l.token).expect(404);
      await sql('UPDATE users SET disabled_at = NULL WHERE id = $1', [tom.id]);
      await sql(`UPDATE shares SET expires_at = NOW() WHERE id = $1`, [l.id]);
      await guest(l.token).expect(404);
    });
  });

  it('is written into the audit log, without the link', async () => {
    const actions = (await sql(`SELECT DISTINCT action FROM audit_events WHERE action LIKE 'share.%' ORDER BY 1`)).map((r) => r.action);
    expect(actions).toEqual(['share.changed', 'share.created', 'share.ended', 'share.left', 'share.rules']);
  });

  it('stays withdrawn after going back to a backup, and links end', async () => {
    const root = await folder(tom, 'time travel');
    const moved = await folder(tom, 'inner', root);
    const secret = await put(tom, 'moved out later.txt', 'secret', inside(root));
    await put(tom, 'always here.txt', 'here', inside(moved));
    const withdrawn = await share(tom, moved, mira, 'edit');
    // Shared all the time, but not with everything
    const always = await folder(tom, 'always shared');
    const salary = await put(tom, 'salary.txt', 'salary', inside(always));
    await put(tom, 'normal.txt', 'normal', inside(always));
    await share(tom, always, mira, 'view');
    const binned = await folder(tom, 'binned later');
    await put(tom, 'bin.txt', 'bin', inside(binned));
    await share(tom, binned, mira, 'view');
    await m.job(m.admin, 'post', '/admin/backups');
    const name = await newest(m);
    // Then Tom takes the secret out, gives the folder to Lena and to everybody, and takes it from Mira
    await call(tom, 'patch', `/files/${secret.id}`, { parentId: null }).expect(200);
    await call(tom, 'patch', `/files/${salary.id}`, { parentId: null }).expect(200);
    await call(tom, 'delete', `/files/${binned}`).expect(204);
    await call(tom, 'delete', `/shares/${withdrawn.id}`).expect(204);
    const kept = await share(tom, root, lena, 'view');
    const l = await link(tom, root);
    await m.job(m.admin, 'post', '/admin/restores', { name });
    const { serverName, consequences } = (await call(m.admin, 'get', '/admin/restores/copy').expect(200)).body;
    expect(consequences.links).toBeGreaterThan(0);
    expect(consequences.sharedAgain).toEqual([
      { item: 'always shared', files: 1, people: ['mira'] },
      { item: 'binned later', files: 1, people: ['mira'] },
      { item: 'time travel', files: 1, people: ['lena'] }
    ]);
    expect(await m.job(m.admin, 'post', '/admin/restores/copy/promote', { confirm: serverName })).toMatchObject({ state: 'done' });
    await signIn();
    await guest(l.token).expect(404);
    expect((await sql('SELECT id FROM shares WHERE id = ANY($1::uuid[])', [[withdrawn.id, kept.id, l.id]])).map((r) => r.id)).toEqual([kept.id]);
    await call(mira, 'get', `/files?folder=${moved}`).expect(404);
    await call(lena, 'get', `/files/${secret.id}`).expect(200); // As the page has said before
  });
});
