import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdminWorkspace, FileItem, FolderListing, Space, SyncChanges, SyncScope, Workspace } from '@dainas/shared-types';
import { SpacesService } from '../../apps/api/src/modules/spaces/spaces.service';
import { PASSWORD, startServer, type Person, type TestServer } from '../helpers/test-server';

const sha = (data: Buffer | string) => crypto.createHash('sha256').update(data).digest('hex');

describe('Workspaces', () => {
  let server: TestServer;
  let admin: Person;
  let meera: Person;
  let tom: Person;
  let lena: Person;
  let eve: Person;
  let studio: Workspace;

  const get = (p: Person, url: string) => p.agent.get(`/api/v1${url}`);
  const call = (p: Person, method: 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) =>
    p.agent[method](`/api/v1${url}`).set('X-CSRF-Token', p.csrf).send(body);
  const folder = async (p: Person, name: string, where: { spaceId?: string; parentId?: string | null } = {}) =>
    (await call(p, 'post', '/files/folders', { parentId: null, name, ...where }).expect(201)).body as FileItem;
  const begin = (p: Person, name: string, size: number, more: object = {}) =>
    call(p, 'post', '/uploads', { parentId: null, name, size, ...more });
  const finish = (p: Person, id: string, data: string, more: object = {}) =>
    call(p, 'post', `/uploads/${id}/complete`, { sha256: sha(data), ...more });
  const put = async (p: Person, name: string, data: string, more: object = {}): Promise<FileItem> => {
    const id = (await begin(p, name, Buffer.byteLength(data), more).expect(201)).body.id as string;
    await p.agent
      .put(`/api/v1/uploads/${id}?offset=0`)
      .set('X-CSRF-Token', p.csrf)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from(data))
      .expect(200);
    return (await finish(p, id, data).expect(200)).body;
  };
  const list = async (p: Person, query = '') => (await get(p, `/files${query}`).expect(200)).body as FolderListing;
  const names = async (p: Person, query = '') => (await list(p, query)).items.map((i) => i.name);
  const read = async (p: Person, id: string) =>
    (await get(p, `/files/${id}/content`).expect(200)).text;
  const spaces = async (p: Person) => (await get(p, '/spaces').expect(200)).body.items as Space[];
  const changes = async (p: Person, space: string, cursor = '') =>
    (await get(p, `/sync/changes?space=${space}&cursor=${encodeURIComponent(cursor)}`).expect(200)).body as SyncChanges;

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'meera', 'tom', 'lena', 'eve'] });
    [admin, meera, tom, lena, eve] = (await Promise.all(['admin', 'meera', 'tom', 'lena', 'eve'].map((n) => server.signIn(n)))) as [Person, Person, Person, Person, Person];
    studio = (await call(meera, 'post', '/workspaces', { name: 'Studio North', kind: 'business' }).expect(201)).body;
    await call(meera, 'post', `/workspaces/${studio.id}/members`, { username: 'tom', role: 'manager' }).expect(201);
    await call(meera, 'post', `/workspaces/${studio.id}/members`, { username: 'lena' }).expect(201);
  });
  afterAll(() => server.close());

  it('has its own files, which every member sees and which the personal space does not mix in', async () => {
    const plans = await folder(meera, 'Plans', { spaceId: studio.id });
    await put(lena, 'site.txt', 'by lena', { parentId: plans.id });
    await put(lena, 'private.txt', 'only lena');
    expect(await names(tom, `?space=${studio.id}`)).toEqual(['Plans']);
    const inside = await list(tom, `?folder=${plans.id}`); // The folder alone is enough
    expect(inside.space).toMatchObject({ id: studio.id, name: 'Studio North', kind: 'business', role: 'manager' });
    expect(await read(tom, inside.items[0]!.id)).toBe('by lena');
    expect(await names(lena)).toEqual(['private.txt']);
    expect(await names(tom)).toEqual([]);
    expect((await spaces(lena)).map((s) => `${s.name} ${s.role} ${s.usedBytes}`)).toEqual(['Files owner 9', 'Studio North member 7']);
    // A folder of one space named together with another space
    const own = (await spaces(lena))[0]!;
    await get(lena, `/files?space=${own.id}&folder=${plans.id}`).expect(404);
  });

  it('keeps everybody else out, on every route, administrators included', async () => {
    const { items } = await list(meera, `?space=${studio.id}`);
    const plans = items[0]!;
    const file = (await list(meera, `?folder=${plans.id}`)).items[0]!;
    const trashed = await put(meera, 'old.txt', 'old', { spaceId: studio.id });
    await call(meera, 'delete', `/files/${trashed.id}`).expect(204);
    const upload = (await begin(meera, 'open.txt', 3, { spaceId: studio.id }).expect(201)).body.id as string;
    const lenas = (await list(lena)).items[0]!;
    const lenasSpace = (await spaces(lena))[0]!.id;

    for (const stranger of [eve, admin]) {
      for (const url of [
        `/files?space=${studio.id}`,
        `/files?folder=${plans.id}`,
        `/files/${file.id}`,
        `/files/${file.id}/content`,
        `/trash?space=${studio.id}`,
        `/uploads/${upload}`,
        `/sync/changes?space=${studio.id}`,
        `/workspaces/${studio.id}`,
        `/files?space=${lenasSpace}`,
        `/files/${lenas.id}`,
        `/workspaces/${lenasSpace}`
      ]) {
        await get(stranger, url).expect(404);
      }
      const mine = await put(stranger, 'mine.txt', 'x');
      const writes: Array<['post' | 'put' | 'patch' | 'delete', string, object?]> = [
        ['post', '/files/folders', { parentId: null, spaceId: studio.id, name: 'in' }],
        ['post', '/files/folders', { parentId: plans.id, name: 'in' }],
        ['patch', `/files/${file.id}`, { name: 'x' }],
        ['patch', `/files/${mine.id}`, { parentId: plans.id }],
        ['patch', `/files/${mine.id}`, { parentId: null, spaceId: studio.id }],
        ['delete', `/files/${file.id}`],
        ['post', '/uploads', { parentId: null, spaceId: studio.id, name: 'in', size: 1 }],
        ['post', '/uploads', { parentId: plans.id, name: 'in', size: 1 }],
        ['post', `/uploads/${upload}/complete`, { sha256: sha('x') }],
        ['delete', `/uploads/${upload}`],
        ['post', `/trash/${trashed.id}/restore`],
        ['delete', `/trash/${trashed.id}`],
        ['delete', `/trash?space=${studio.id}`],
        ['patch', `/workspaces/${studio.id}`, { name: 'x' }],
        ['post', `/workspaces/${studio.id}/members`, { username: 'eve' }],
        ['put', `/workspaces/${studio.id}/members/${lena.id}`, { role: 'owner' }],
        ['delete', `/workspaces/${studio.id}/members/${lena.id}`],
        ['delete', `/workspaces/${studio.id}`]
      ];
      for (const [method, url, body] of writes) expect((await call(stranger, method, url, body)).status, `${method} ${url}`).toBe(404);
      expect((await spaces(stranger)).map((s) => s.kind)).toEqual(['personal']);
    }
    // Nobody can be let into a personal space
    await call(lena, 'post', `/workspaces/${lenasSpace}/members`, { username: 'eve' }).expect(404);
    await call(lena, 'delete', `/workspaces/${lenasSpace}`).expect(404);
    expect((await get(admin, '/admin/workspaces').expect(200)).body.items as AdminWorkspace[]).toEqual([
      expect.objectContaining({ id: studio.id, name: 'Studio North', members: 3, owners: ['meera'] })
    ]);
    await get(meera, '/admin/workspaces').expect(403);
    await call(meera, 'patch', `/admin/workspaces/${studio.id}`, { quotaBytes: null }).expect(403);
  });

  it('lets each role do what it may, and nothing more', async () => {
    const extra = await put(lena, 'to-delete.txt', 'x', { spaceId: studio.id });
    await call(lena, 'delete', `/files/${extra.id}`).expect(204); // Members work with all files
    expect((await call(lena, 'delete', `/trash/${extra.id}`).expect(403)).body.code).toBe('MANAGERS_ONLY');
    await call(lena, 'delete', `/trash?space=${studio.id}`).expect(403);
    await call(lena, 'post', `/trash/${extra.id}/restore`).expect(200);
    expect((await call(lena, 'patch', `/files/${extra.id}`, { parentId: null, spaceId: (await spaces(lena))[0]!.id }).expect(403)).body.code).toBe('MANAGERS_ONLY');
    await call(lena, 'post', `/workspaces/${studio.id}/members`, { username: 'eve' }).expect(403);
    await call(lena, 'patch', `/workspaces/${studio.id}`, { name: 'x' }).expect(403);
    await call(lena, 'delete', `/workspaces/${studio.id}/members/${tom.id}`).expect(403);

    // Managers invite and remove members, but touch neither roles nor owners
    await call(tom, 'post', `/workspaces/${studio.id}/members`, { username: 'EVE' }).expect(201);
    expect((await call(tom, 'post', `/workspaces/${studio.id}/members`, { username: 'eve' }).expect(409)).body.code).toBe('ALREADY_MEMBER');
    await call(tom, 'post', `/workspaces/${studio.id}/members`, { username: 'admin', role: 'manager' }).expect(403);
    await call(tom, 'put', `/workspaces/${studio.id}/members/${tom.id}`, { role: 'owner' }).expect(403);
    await call(tom, 'delete', `/workspaces/${studio.id}/members/${meera.id}`).expect(403);
    await call(tom, 'delete', `/workspaces/${studio.id}`).expect(403);
    await call(tom, 'delete', `/workspaces/${studio.id}/members/${eve.id}`).expect(204);
    for (const username of ['nobody', 'a b', 'x\u0000y']) {
      await call(tom, 'post', `/workspaces/${studio.id}/members`, { username }).expect(404);
    }
    await call(tom, 'delete', `/files/${extra.id}`).expect(204);
    await call(tom, 'delete', `/trash/${extra.id}`).expect(200, { deleted: 1 });
    const renamed = await call(meera, 'patch', `/workspaces/${studio.id}`, { name: 'Studio North West' }).expect(200);
    expect(renamed.body.members.map((m: { username: string; role: string }) => `${m.username} ${m.role}`)).toEqual(['meera owner', 'tom manager', 'lena member']);
  });

  it('always keeps an owner, also when two owners act at the same moment', async () => {
    expect((await call(meera, 'delete', `/workspaces/${studio.id}/members/${meera.id}`).expect(409)).body.code).toBe('LAST_OWNER');
    await call(meera, 'put', `/workspaces/${studio.id}/members/${meera.id}`, { role: 'member' }).expect(409);
    await call(meera, 'put', `/workspaces/${studio.id}/members/${tom.id}`, { role: 'owner' }).expect(200);
    for (let round = 0; round < 10; round += 1) {
      const both = await Promise.all([
        call(meera, 'delete', `/workspaces/${studio.id}/members/${meera.id}`),
        call(tom, 'delete', `/workspaces/${studio.id}/members/${tom.id}`)
      ]);
      expect(both.map((r) => r.status).sort(), `round ${round}`).toEqual([204, 409]);
      // The one who left comes back for the next round
      const [stays, left] = both[0]!.status === 409 ? [meera, 'tom'] : [tom, 'meera'];
      await call(stays, 'post', `/workspaces/${studio.id}/members`, { username: left, role: 'owner' }).expect(201);
    }

    // An owner who cannot sign in does not count
    await call(admin, 'patch', `/admin/users/${tom.id}`, { disabled: true }).expect(200);
    await call(meera, 'delete', `/workspaces/${studio.id}/members/${meera.id}`).expect(409);
    await call(admin, 'patch', `/admin/users/${tom.id}`, { disabled: false }).expect(200);
    tom = await server.signIn('tom');
    await call(meera, 'put', `/workspaces/${studio.id}/members/${tom.id}`, { role: 'manager' }).expect(200);
  });

  it('keeps the files when a member leaves, and cuts the member off at once', async () => {
    await call(tom, 'post', `/workspaces/${studio.id}/members`, { username: 'eve' }).expect(201);
    const work = await put(eve, 'work-of-eve.txt', 'stays here', { spaceId: studio.id });
    const open = (await begin(eve, 'late.txt', 4, { spaceId: studio.id }).expect(201)).body.id as string;
    await eve.agent
      .put(`/api/v1/uploads/${open}?offset=0`)
      .set('X-CSRF-Token', eve.csrf)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.from('late'))
      .expect(200);
    const before = (await get(eve, '/sync/scopes').expect(200)).body.items as SyncScope[];
    expect(before.map((s) => s.name)).toEqual(['Files', 'Studio North West']);
    await call(eve, 'delete', `/workspaces/${studio.id}/members/${eve.id}`).expect(204); // Leaving is always possible
    await get(eve, `/files/${work.id}/content`).expect(404);
    await finish(eve, open, 'late').expect(404);
    expect((await get(eve, '/sync/scopes').expect(200)).body.items).toHaveLength(1);
    expect(await read(lena, work.id)).toBe('stays here');
  });

  it('lets nobody finish a change that began before being removed', async () => {
    await call(meera, 'post', `/workspaces/${studio.id}/members`, { username: 'eve' }).expect(201);
    const mine = await put(eve, 'mine-to-give.txt', 'x');
    const removal = await server.storage.pool.connect();
    try {
      // The removal has begun and holds the space. Eve still counts as a member when her requests arrive.
      await removal.query('BEGIN');
      await removal.query('SELECT 1 FROM spaces WHERE id = $1 FOR UPDATE', [studio.id]);
      await removal.query('DELETE FROM memberships WHERE space_id = $1 AND user_id = $2', [studio.id, eve.id]);
      const late = [
        call(eve, 'post', '/files/folders', { parentId: null, spaceId: studio.id, name: 'too late' }),
        call(eve, 'patch', `/files/${mine.id}`, { parentId: null, spaceId: studio.id }),
        call(eve, 'patch', `/workspaces/${studio.id}`, { name: 'too late' })
      ].map((r) => r.then((res) => res.status));
      await vi.waitFor(async () => {
        const { rows } = await server.storage.pool.query(`SELECT COUNT(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
        expect(Number(rows[0].n)).toBe(3); // All of them wait for the space
      });
      await removal.query('COMMIT');
      expect(await Promise.all(late)).toEqual([404, 404, 404]);
    } finally {
      removal.release();
    }
    expect(await names(meera, `?space=${studio.id}`)).not.toContain('too late');
    expect(await names(eve)).toContain('mine-to-give.txt');
  });

  it('moves a folder between spaces with its versions, and tells the devices of both', async () => {
    const personal = (await spaces(tom))[0]!.id;
    const top = await folder(tom, 'Handover');
    const deep = await folder(tom, 'Deep', { parentId: top.id });
    const v1 = await put(tom, 'doc.txt', 'one', { parentId: deep.id });
    const v2 = await put(tom, 'doc.txt', 'two!', { parentId: deep.id, replaces: v1.versionId });
    const dropped = await put(tom, 'dropped.txt', 'in the trash', { parentId: deep.id });
    await call(tom, 'delete', `/files/${dropped.id}`).expect(204);
    const [here, there] = await Promise.all([changes(tom, personal), changes(tom, studio.id)]);

    const moved = (await call(tom, 'patch', `/files/${top.id}`, { parentId: null, spaceId: studio.id, name: 'From Tom' }).expect(200)).body as FileItem;
    expect(moved).toMatchObject({ name: 'From Tom', parentId: null });
    expect(moved.id).not.toBe(top.id);
    await get(tom, `/files/${top.id}`).expect(404);
    await get(tom, `/files/${moved.id.toUpperCase()}`).expect(200);
    const inner = (await list(lena, `?folder=${moved.id}`)).items[0]!;
    const doc = (await list(lena, `?folder=${inner.id}`)).items;
    expect(doc.map((i) => i.name)).toEqual(['doc.txt']);
    expect(await read(lena, doc[0]!.id)).toBe('two!');
    const kept = await server.storage.pool.query('SELECT size FROM versions WHERE node_id = $1 ORDER BY size', [doc[0]!.id]);
    expect(kept.rows.map((r) => Number(r.size))).toEqual([3, 4]);

    const gone = (await changes(tom, personal, here.cursor)).changes;
    expect(gone.map((c) => c.id).sort()).toEqual([top.id, deep.id, v2.id].sort());
    expect(gone.every((c) => c.item === null)).toBe(true);
    const arrived = (await changes(tom, studio.id, there.cursor)).changes;
    expect(arrived.map((c) => c.item?.name).sort()).toEqual(['Deep', 'From Tom', 'doc.txt']);

    // What lay in the trash stays with its owner
    expect((await call(tom, 'post', `/trash/${dropped.id}/restore`).expect(409)).body.code).toBe('FOLDER_GONE');
    await call(tom, 'post', `/trash/${dropped.id}/restore`, { parentId: moved.id }).expect(404); // Not into another space
    expect((await call(tom, 'post', `/trash/${dropped.id}/restore`, { parentId: null }).expect(200)).body.parentId).toBeNull();
    // Back again: a manager may take files out of the workspace
    await call(tom, 'patch', `/files/${moved.id}`, { parentId: null, spaceId: personal }).expect(200);
    await folder(tom, 'taken', { spaceId: studio.id });
    const clash = await folder(tom, 'Taken');
    expect((await call(tom, 'patch', `/files/${clash.id}`, { parentId: null, spaceId: studio.id }).expect(409)).body.code).toBe('NAME_TAKEN');
    await call(tom, 'patch', `/files/${clash.id}`, { spaceId: studio.id }).expect(400);
  });

  it('survives moves in both directions at the same moment', async () => {
    const personal = (await spaces(tom))[0]!.id;
    for (let round = 0; round < 8; round += 1) {
      const [a, b] = await Promise.all([folder(tom, `going ${round}`), folder(tom, `coming ${round}`, { spaceId: studio.id })]);
      const moves = await Promise.all([
        call(tom, 'patch', `/files/${a.id}`, { parentId: null, spaceId: studio.id }),
        call(tom, 'patch', `/files/${b.id}`, { parentId: null, spaceId: personal })
      ]);
      expect(moves.map((r) => r.status), `round ${round}`).toEqual([200, 200]);
    }
  });

  it('has its own storage limit, which counts open uploads and moves', async () => {
    const small = (await call(eve, 'post', '/workspaces', { name: 'Small', kind: 'family' }).expect(201)).body as Workspace;
    expect(small.quotaBytes).toBe(1_000_000_000); // Members start with little
    await call(admin, 'patch', `/admin/workspaces/${small.id}`, { quotaBytes: 10 }).expect(204);
    await call(admin, 'patch', `/admin/users/${eve.id}`, { quotaBytes: 100 }).expect(200);
    await put(eve, 'six.txt', '123456', { spaceId: small.id });
    expect((await begin(eve, 'five.txt', 5, { spaceId: small.id }).expect(507)).body.message).toContain('workspace');
    await begin(eve, 'open.txt', 3, { spaceId: small.id }).expect(201);
    await begin(eve, 'personal.txt', 50).expect(201); // Another space, another limit
    const two = await put(eve, 'two.txt', '12');
    await call(eve, 'patch', `/files/${two.id}`, { parentId: null, spaceId: small.id }).expect(507);
    expect(await names(eve)).toContain('two.txt');

    await call(eve, 'post', '/workspaces', { name: 'Second', kind: 'family' }).expect(201);
    await call(eve, 'post', '/workspaces', { name: 'Third', kind: 'family' }).expect(201);
    expect((await call(eve, 'post', '/workspaces', { name: 'Fourth', kind: 'family' }).expect(409)).body.code).toBe('TOO_MANY_WORKSPACES');
    // Giving one away does not make room for another, and the new owner is not charged for it
    const third = (await spaces(eve)).find((s) => s.name === 'Third')!.id;
    await call(eve, 'post', `/workspaces/${third}/members`, { username: 'lena', role: 'owner' }).expect(201);
    await call(eve, 'delete', `/workspaces/${third}/members/${eve.id}`).expect(204);
    await call(eve, 'post', '/workspaces', { name: 'Fourth', kind: 'family' }).expect(409);
    await call(lena, 'delete', `/workspaces/${third}`).expect(204);
    await call(eve, 'post', '/workspaces', { name: 'Fourth', kind: 'family' }).expect(201);
    expect((await call(admin, 'post', '/workspaces', { name: 'Big', kind: 'business' }).expect(201)).body.quotaBytes).toBeNull();
  });

  it('is deleted only when it is empty', async () => {
    const all = (await spaces(eve)).filter((s) => s.name === 'Small');
    const id = all[0]!.id;
    expect((await call(eve, 'delete', `/workspaces/${id}`).expect(409)).body.code).toBe('WORKSPACE_NOT_EMPTY');
    const [file] = (await list(eve, `?space=${id}`)).items;
    await call(eve, 'delete', `/files/${file!.id}`).expect(204);
    await call(eve, 'delete', `/workspaces/${id}`).expect(409); // Still in the trash
    await call(eve, 'delete', `/trash?space=${id}`).expect(200, { deleted: 1 });
    await call(eve, 'delete', `/workspaces/${id}`).expect(204);
    await get(eve, `/workspaces/${id}`).expect(404);
  });

  it('can be rescued by an administrator when no owner is left, which is written down', async () => {
    await call(admin, 'patch', `/admin/users/${meera.id}`, { disabled: true }).expect(200);
    const seen = (await get(admin, '/admin/workspaces')).body.items as AdminWorkspace[];
    expect(seen.find((w) => w.id === studio.id)!.owners).toEqual([]);
    await call(admin, 'patch', `/admin/workspaces/${studio.id}`, { owner: 'nobody' }).expect(404);
    await call(admin, 'patch', `/admin/workspaces/${studio.id}`, { owner: 'tom' }).expect(204);
    expect((await get(tom, `/workspaces/${studio.id}`).expect(200)).body.role).toBe('owner');
    const log = (await get(admin, '/admin/audit').expect(200)).body.items as Array<{ action: string; target: string }>;
    expect(log.some((e) => e.action === 'files.moved' && e.target === 'Handover: from personal files to Studio North West')).toBe(true);
    expect(log[0]).toMatchObject({ action: 'workspace.owner_named', target: 'Studio North West: tom' });
    for (const action of ['workspace.created', 'workspace.member_added', 'workspace.member_changed', 'workspace.member_removed', 'workspace.left', 'workspace.deleted']) {
      expect(log.map((e) => e.action), action).toContain(action);
    }
  });

  it('never blocks forever when limits and files change at the same moment', async () => {
    await call(admin, 'post', '/admin/users', { username: 'busy', displayName: 'Busy', password: 'the first password' }).expect(201);
    const busy = await server.signIn('busy', 'the first password', PASSWORD);
    const service = server.app.get(SpacesService);
    const lock = service.lock.bind(service);
    let limit: Promise<{ status: number }> | undefined;
    // A file is being saved and holds the space; now the administrator changes the person and the limit
    const slow = vi.spyOn(service, 'lock').mockImplementationOnce(async (...args) => {
      const held = await lock(...args);
      limit = Promise.resolve(call(admin, 'patch', `/admin/users/${busy.id}`, { quotaBytes: 1000, displayName: 'Very busy' }));
      await new Promise((r) => setTimeout(r, 300));
      return held;
    });
    await put(busy, 'saved.txt', 'x');
    expect((await limit!).status).toBe(200);
    slow.mockRestore();
  });
});
