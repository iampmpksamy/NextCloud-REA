import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FileItem, ServerInfo, Share, Space, SyncScope, Workspace } from '@dainas/shared-types';
import { SyncService } from '../../apps/api/src/modules/files/sync.service';
import { call, type Machine, machine, newest, put } from '../helpers/machine';
import { SyncClient, truth } from '../helpers/sync-client';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

const folder = async (p: Person, name: string, parentId: string | null = null, more = {}) =>
  String((await call(p, 'post', '/files/folders', { parentId, name, ...more }).expect(201)).body.id);
const patch = (p: Person, id: string, body: object) => call(p, 'patch', `/files/${id}`, body).expect(200);
const share = async (p: Person, itemId: string, to: { userId: string } | { spaceId: string }, rights: 'view' | 'edit' = 'view') =>
  (await call(p, 'post', '/shares', { kind: 'userId' in to ? 'person' : 'space', itemId, rights, ...to }).expect(201)).body as Share;
const scopes = async (p: Person) => (await call(p, 'get', '/sync/scopes').expect(200)).body.items as SyncScope[];
const personal = async (p: Person) => ({ type: 'space' as const, id: ((await call(p, 'get', '/spaces').expect(200)).body.items as Space[])[0]!.id });
const same = async (c: SyncClient) => expect(c.tree()).toEqual(await truth(c.person, c.scope));

describe('Changes for devices', () => {
  let server: TestServer;
  let tom: Person;
  let lena: Person;
  let mira: Person;
  let feed: SyncService;
  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena', 'mira'] });
    [tom, lena, mira] = [await server.signIn('tom'), await server.signIn('lena'), await server.signIn('mira')];
    feed = server.app.get(SyncService);
  });
  afterAll(() => server.close());
  /** Small pages, so that every change is cut into pieces. */
  const cut = async (page: number, step: number, work: () => Promise<unknown>) => {
    const before = [feed.page, feed.step];
    [feed.page, feed.step] = [page, step];
    try {
      await work();
    } finally {
      [feed.page, feed.step] = before as [number, number];
    }
  };

  it('brings every device of a space to the same state, whatever happened while it was away', async () => {
    const scope = await personal(tom);
    const [early, offline] = [new SyncClient(tom, scope), new SyncClient(tom, scope)];
    const a = await folder(tom, 'a');
    const b = await folder(tom, 'b', a);
    await folder(tom, 'c', b);
    for (const c of [early, offline]) await c.pull();
    expect(early.known.size).toBe(3);

    await call(tom, 'delete', `/files/${a}`).expect(204);
    await early.pull();
    expect(early.known.size).toBe(0);
    await call(tom, 'post', `/trash/${a}/restore`).expect(200);
    await cut(1, 1, async () => {
      expect(await early.pull()).toBeGreaterThan(2); // One change, in several answers
      await same(early); // The content comes back with the folder
    });
    const d = await folder(tom, 'd');
    await patch(tom, b, { parentId: d, name: 'b2' });
    await call(tom, 'delete', `/files/${a}`).expect(204);
    await call(tom, 'delete', `/trash/${a}`).expect(200);
    const late = new SyncClient(tom, scope);
    await cut(1, 1, async () => {
      for (const c of [early, offline, late]) {
        await c.pull();
        await same(c);
      }
    });
    // A new device hears nothing about what was gone before it came, and nothing twice
    expect(late.answers.flatMap((x) => x.changes).every((c) => c.item)).toBe(true);
    const again = (await late.ask()).body;
    expect(again).toMatchObject({ changes: [], hasMore: false });
    expect((await scopes(tom))[0]).toEqual({ type: 'space', id: scope.id, kind: 'personal', name: 'Files', role: 'owner', revision: again.revision });
  });

  it('misses nothing while many changes happen at once', async () => {
    const client = new SyncClient(tom, await personal(tom));
    let working = true;
    await cut(3, 3, async () => {
      const reader = (async () => {
        while (working) await client.pull();
      })();
      const made = await Promise.all(Array.from({ length: 40 }, (_, i) => folder(tom, `p${i}`)));
      await Promise.all(made.map((id, i) => (i % 3 ? patch(tom, id, { name: `q${i}` }) : call(tom, 'delete', `/files/${id}`).expect(204))));
      working = false;
      await reader;
      await client.pull();
    });
    await same(client);
  });

  it('tells about a shared folder only what lies in it', async () => {
    const above = await folder(tom, 'hidden above');
    const root = await folder(tom, 'for lena', above);
    const sub = await folder(tom, 'sub', root);
    const file = await put(tom, 'in.txt', 'inside', { parentId: sub });
    const thrown = await put(tom, 'thrown before.txt', 'x', { parentId: sub });
    await call(tom, 'delete', `/files/${thrown.id}`).expect(204);
    const old = await folder(tom, 'old folder', sub);
    await put(tom, 'in the old folder.txt', 'x', { parentId: old });
    await call(tom, 'delete', `/files/${old}`).expect(204);
    const beside = await put(tom, 'beside.txt', 'not yours', { parentId: above });
    const s = await share(tom, root, { userId: lena.id }, 'edit');

    const [, scope] = await scopes(lena);
    expect(scope).toEqual({ type: 'share', id: root, kind: 'folder', name: 'for lena', rights: 'edit', by: 'tom', revision: null });
    const guest = new SyncClient(lena, scope!);
    await guest.pull();
    await same(guest);
    expect([...guest.known.keys()].sort()).toEqual([root, sub, file.id].sort());

    // Something else happens in the space of the owner
    const before = guest.answers.at(-1)!;
    await patch(tom, beside.id, { name: 'secret plan.txt' });
    await patch(tom, above, { name: 'other name' });
    await guest.pull();
    const quiet = guest.answers.at(-1)!;
    expect(quiet).toMatchObject({ changes: [], hasMore: false, revision: null });
    expect(quiet.cursor).toHaveLength(before.cursor.length);

    // Out: gone, without a word about where to. In: with everything inside, although nothing in it has changed
    const box = await folder(tom, 'box', above);
    const inBox = await folder(tom, 'in box', box);
    const deep = await put(tom, 'deep.txt', 'old', { parentId: inBox });
    await guest.pull();
    await patch(tom, sub, { parentId: above, name: 'taken away' });
    await patch(tom, box, { parentId: root });
    await guest.pull();
    await same(guest);
    expect(guest.answers.at(-1)!.changes.filter((c) => !c.item)).toEqual([{ id: sub, item: null }]);
    expect([...guest.known.keys()].sort()).toEqual([root, box, inBox, deep.id].sort());

    // To another space, and to the trash
    await patch(tom, box, { parentId: null, spaceId: (await call(tom, 'post', '/workspaces', { name: 'Elsewhere', kind: 'family' }).expect(201)).body.id });
    await guest.pull();
    expect([...guest.known.keys()]).toEqual([root]);
    expect(JSON.stringify(guest.answers)).not.toMatch(new RegExp(`secret plan|beside|hidden above|other name|taken away|thrown before|old folder|${above}|${beside.id}|${thrown.id}`));

    // The share ends: it is missing in the list, and asking for it answers like something that does not exist
    await call(tom, 'delete', `/shares/${s.id}`).expect(204);
    expect(await scopes(lena)).toHaveLength(1);
    expect((await guest.ask()).status).toBe(404);
    // Shared again: what happened in between was not noted for this device, so it begins again
    const back = await folder(tom, 'came without a share', root);
    await share(tom, root, { userId: lena.id });
    expect((await guest.ask()).body.code).toBe('START_OVER');
    const fresh = new SyncClient(lena, scope!);
    await fresh.pull();
    await same(fresh);
    expect(fresh.known.has(back)).toBe(true);
  });

  it('tells once that something has left, and drops what lost its folder between two answers', async () => {
    const root = await folder(tom, 'R');
    const [a, out] = [await folder(tom, 'A', root), await folder(tom, 'out')];
    await share(tom, root, { userId: lena.id });
    const guest = new SyncClient(lena, { type: 'share', id: root });
    const left = await put(tom, 'left.txt', 'x', { parentId: root });
    await guest.pull();
    await patch(tom, left.id, { parentId: out });
    await guest.pull();
    expect(guest.answers.at(-1)!.changes).toEqual([{ id: left.id, item: null }]);
    await patch(tom, left.id, { name: 'private now.txt' });
    await guest.pull();
    expect(guest.answers.at(-1)!.changes).toEqual([]);

    const p = await folder(tom, 'P', a);
    await put(tom, 'x.txt', 'x', { parentId: p });
    await patch(tom, p, { name: 'P later' });
    let done = false;
    await cut(1, 1, () => guest.pull(async () => {
      if (!done) await patch(tom, a, { parentId: out });
      done = true;
    }));
    await guest.pull();
    await same(guest);
    expect([...guest.known.keys()]).toEqual([root]);
  });

  it('misses nothing through a workspace, after an end date was changed, and when something is restored elsewhere', async () => {
    const club = ((await call(mira, 'post', '/workspaces', { name: 'Club', kind: 'family' }).expect(201)).body as Workspace).id;
    await call(mira, 'post', `/workspaces/${club}/members`, { username: 'tom' }).expect(201);
    const boxed = async (name: string) => {
      const box = await folder(tom, name);
      await put(tom, 'inside.txt', name, { parentId: box });
      return box;
    };
    const [one, two] = [await boxed('box one'), await boxed('box two')];
    const root = await folder(tom, 'through the club');
    const s = await share(tom, root, { spaceId: club });
    const guest = new SyncClient(mira, { type: 'share', id: root });
    await guest.pull();
    await patch(tom, one, { parentId: root });
    await guest.pull();
    await same(guest);
    expect(guest.known.size).toBe(3);

    await server.storage.pool.query(`UPDATE shares SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [s.id]);
    expect((await scopes(mira)).map((x) => x.id)).not.toContain(root);
    expect((await guest.ask()).status).toBe(404);
    await patch(tom, two, { parentId: root });
    await call(tom, 'patch', `/shares/${s.id}`, { expiresAt: null }).expect(200);
    await guest.pull(); // Nothing was removed on the device meanwhile
    await same(guest);
    expect(guest.known.size).toBe(5);

    // Its folder is in the trash at that moment, so it is put at the top. Then the folder comes back without it.
    const file = [...guest.known.values()].find((i) => i.parentId === two)!;
    for (const id of [file.id, two]) await call(tom, 'delete', `/files/${id}`).expect(204);
    await call(tom, 'post', `/trash/${file.id}/restore`).expect(409);
    await call(tom, 'post', `/trash/${file.id}/restore`, { parentId: null }).expect(200);
    await call(tom, 'post', `/trash/${two}/restore`).expect(200);
    await guest.pull();
    await same(guest);
    expect(guest.known.size).toBe(4);
    await call(tom, 'delete', `/shares/${s.id}`).expect(204);
  });

  it('works for one person on two requests at a time', async () => {
    let [now, most] = [0, 0];
    const inner = feed as unknown as { changesNow(...args: unknown[]): Promise<unknown> };
    const spy = vi.spyOn(inner, 'changesNow').mockImplementation(async () => {
      most = Math.max(most, (now += 1));
      await new Promise((r) => setTimeout(r, 20));
      now -= 1;
      return {};
    });
    const c = new SyncClient(tom, await personal(tom));
    await Promise.all(Array.from({ length: 10 }, () => c.ask()));
    spy.mockRestore();
    expect(most).toBe(2);
  });

  it('lists what is shared once, with the better right, and nothing of the trash', async () => {
    const outer = await folder(tom, 'outer');
    const [viewed, edited] = [await folder(tom, 'viewed', outer), await folder(tom, 'edited', outer)];
    const single = await put(tom, 'single.txt', 'one file');
    const thrown = await folder(tom, 'thrown');
    const team = (await call(mira, 'post', '/workspaces', { name: 'Team', kind: 'family' }).expect(201)).body as Workspace;
    await call(mira, 'post', `/workspaces/${team.id}/members`, { username: 'tom' }).expect(201);
    for (const id of [outer, viewed, single.id, thrown]) await share(tom, id, { userId: mira.id }, 'view');
    await share(tom, edited, { spaceId: team.id }, 'edit');
    await share(tom, single.id, { spaceId: team.id }, 'edit');
    await call(tom, 'delete', `/files/${thrown}`).expect(204);
    const shared = (await scopes(mira)).filter((s) => s.type === 'share');
    expect(shared.map((s) => [s.name, s.type === 'share' && s.rights]).sort()).toEqual([['edited', 'edit'], ['outer', 'view'], ['single.txt', 'edit']]);
    for (const s of shared) {
      const c = new SyncClient(mira, s);
      await c.pull();
      await same(c);
    }
    expect((await new SyncClient(mira, { type: 'share', id: viewed }).ask()).status).toBe(404); // Comes with the outer one
    expect((await new SyncClient(tom, { type: 'share', id: outer }).ask()).status).toBe(404); // His own
    expect((await new SyncClient(lena, { type: 'share', id: outer }).ask()).status).toBe(404);
  });

  it('accepts a cursor only from the same person for the same place', async () => {
    const scope = await personal(tom);
    const c = new SyncClient(tom, scope);
    await c.pull();
    const [version, iv, body] = c.cursor!.split('.');
    for (const bad of ['1', 'x.y.z', `${version}.${iv}.${body!.slice(0, -2)}AA`, c.cursor!.slice(0, 30)]) expect((await c.ask(bad)).body.code, bad).toBe('START_OVER');
    const hers = new SyncClient(lena, await personal(lena));
    expect((await hers.ask(c.cursor)).body.code).toBe('START_OVER');
    const work = (await call(tom, 'post', '/workspaces', { name: 'Work', kind: 'business' }).expect(201)).body as Workspace;
    expect((await new SyncClient(tom, { type: 'space', id: work.id }).ask(c.cursor)).body.code).toBe('START_OVER');
    await call(tom, 'get', `/sync/changes?space=${scope.id}&item=${scope.id}`).expect(400);
  });

  it('changes nothing for a device that was not up to date', async () => {
    const file = await put(tom, 'both.txt', 'one');
    const at = await folder(tom, 'place');
    const newer = await put(tom, 'both.txt', 'two', { replaces: file.versionId });
    const refused = async (work: PromiseLike<{ status: number; body: { code: string; details?: { existing: FileItem } } }>) => {
      const r = await work;
      expect([r.status, r.body.code, r.body.details?.existing.versionId]).toEqual([409, 'ITEM_CHANGED', newer.versionId]);
    };
    await refused(call(tom, 'delete', `/files/${file.id}?version=${file.versionId}`));
    await refused(call(tom, 'patch', `/files/${file.id}`, { name: 'mine.txt', expected: { name: 'other.txt' } }));
    await refused(call(tom, 'patch', `/files/${file.id}`, { parentId: at, expected: { parentId: at } }));
    const work = (await call(tom, 'post', '/workspaces', { name: 'Third', kind: 'business' }).expect(201)).body as Workspace;
    await refused(call(tom, 'patch', `/files/${file.id}`, { parentId: null, spaceId: work.id, expected: { versionId: file.versionId } }));
    await call(tom, 'patch', `/files/${file.id}`, { name: 'x', expected: { size: 3 } }).expect(400);
    await patch(tom, file.id, { name: 'mine.txt', parentId: at, expected: { name: 'both.txt', parentId: null, versionId: newer.versionId } });
    await share(tom, at, { userId: lena.id }, 'edit');
    await refused(call(lena, 'patch', `/files/${file.id}`, { name: 'hers.txt', expected: { name: 'both.txt' } }));
    await refused(call(lena, 'delete', `/files/${file.id}?version=${file.versionId}`));
    await call(lena, 'delete', `/files/${file.id}?version=${newer.versionId}`).expect(204);
  });

  it('stays right through random changes, for the owner and for two guests', async () => {
    // The same numbers every time, so that a failure can be repeated
    const seed = Number(process.env['SYNC_SEED'] ?? 20261225);
    const steps = Number(process.env['SYNC_STEPS'] ?? 250);
    let state = seed;
    const random = (n: number) => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return (state >>> 8) % n;
    };
    const owner = await server.signIn('admin');
    const { id: space } = (await call(owner, 'post', '/workspaces', { name: 'Random', kind: 'family' }).expect(201)).body as Workspace;
    const root = await folder(owner, 'shared', null, { spaceId: space });
    const inner = await folder(owner, 'inner', root);
    const outside = await folder(owner, 'outside', null, { spaceId: space });
    await share(owner, root, { userId: lena.id }, 'view');
    await share(owner, inner, { userId: mira.id }, 'edit');
    const folders = [root, inner, outside];
    const all = [...folders];
    const clients = [new SyncClient(owner, { type: 'space', id: space }), new SyncClient(lena, { type: 'share', id: root }), new SyncClient(mira, { type: 'share', id: inner })];
    const any = <T>(list: T[]) => list[random(list.length)]!;
    /** Refusals are part of it: a taken name, a folder into itself, something in the trash. */
    const step = async (): Promise<void> => {
      const id = any(all);
      const special = id === root || id === inner;
      const what = random(12);
      if (what < 3 || all.length < 12) {
        const res = await call(owner, 'post', '/files/folders', { parentId: any(folders), name: `f${random(1000)}` });
        if (res.status === 201) for (const list of [folders, all]) list.push(res.body.id);
      } else if (what < 4) {
        const made = await put(owner, `t${random(100_000)}.txt`, 'x', { parentId: any(folders) }).catch(() => null);
        if (made) all.push(made.id);
      } else if (what < 8) await call(owner, 'patch', `/files/${id === root ? any(all.slice(3)) : id}`, { parentId: id === inner ? any([root, ...folders.slice(3)]) : any(folders), name: `m${random(100_000)}` });
      else if (what < 9) await call(owner, 'patch', `/files/${id}`, { name: `r${random(100_000)}` });
      else if (what < 10 && !special) await call(owner, 'delete', `/files/${id}`);
      else if (what < 11) {
        const { items } = (await call(owner, 'get', `/trash?space=${space}`).expect(200)).body as { items: FileItem[] };
        if (items.length) await (random(4) ? call(owner, 'post', `/trash/${any(items).id}/restore`, random(2) ? {} : { parentId: any([null, ...folders]) }) : call(owner, 'delete', `/trash/${any(items).id}`));
      }
    };
    let compared = 0;
    await cut(3, 5, async () => {
      for (let i = 0; i < steps; i += 1) {
        await step();
        if (random(6)) continue;
        const c = any(clients);
        // Also in the middle of its work something changes
        const res = await c.pull(random(3) ? undefined : step).then(() => 'ok', (err: Error) => err.message);
        if (res.startsWith('404')) continue; // Its folder lies in the trash with something above it
        expect(res).toBe('ok');
        await c.pull();
        expect(c.tree(), `seed ${seed}, change ${i}`).toEqual(await truth(c.person, c.scope));
        compared += 1;
      }
    });
    expect(compared).toBeGreaterThan(15);
    expect(clients.map((c) => c.answers.flatMap((a) => a.changes).filter((x) => !x.item).length > 2)).toEqual([true, true, true]);
  }, 120_000);
});

describe('Going back to a backup', () => {
  let m: Machine;
  beforeAll(async () => {
    m = await machine(['admin', 'lena']);
  });
  afterAll(() => m.close());

  it('makes devices compare everything instead of deleting', async () => {
    const info = async () => (await m.server.http().get('/api/v1/server-info').expect(200)).body as ServerInfo;
    const before = await info();
    expect(before).toMatchObject({ product: '6DAiNAS Cloud', modules: expect.arrayContaining(['files', 'sync']) });
    await put(m.admin, 'old.txt', 'old');
    expect(await m.job(m.admin, 'post', '/admin/backups')).toMatchObject({ state: 'done' });
    const device = new SyncClient(m.admin, await personal(m.admin));
    const late = await folder(m.admin, 'made after the backup');
    const added = await put(m.admin, 'new.txt', 'after the backup', { parentId: late });
    await patch(m.admin, added.id, { parentId: null }); // Noted for guests, about something that will not exist
    const lena = await m.server.signIn('lena');
    await share(m.admin, late, { userId: lena.id });
    const guest = new SyncClient(lena, { type: 'share', id: late });
    await guest.pull();
    await device.pull();
    expect((await info()).generation).toBe(before.generation);
    await call(m.admin, 'get', '/files').set('X-Server-Generation', before.generation).expect(200);

    expect(await m.job(m.admin, 'post', '/admin/restores', { name: await newest(m) })).toMatchObject({ state: 'done' });
    expect(await m.job(m.admin, 'post', '/admin/restores/copy/promote', { confirm: 'localhost:4200' })).toMatchObject({ state: 'done' });
    const admin = await m.server.signIn('admin');
    const after = await info();
    expect(after.generation).not.toBe(before.generation);

    // The old position is worth nothing, and what was noted before is not carried out blindly
    const again = new SyncClient(admin, device.scope);
    expect([(await again.ask(device.cursor)).status, (await again.ask(device.cursor)).body.code]).toEqual([410, 'GENERATION_CHANGED']);
    // Not 404, which would mean that the share has ended and the files can go
    const hers = (await new SyncClient(await m.server.signIn('lena'), guest.scope).ask(guest.cursor)).body.code;
    expect(hers).toBe('GENERATION_CHANGED');
    const refused = await call(admin, 'delete', `/files/${added.id}`).set('X-Server-Generation', before.generation);
    expect([refused.status, refused.body.code]).toEqual([410, 'GENERATION_CHANGED']);
    await again.pull();
    await same(again);
    expect([...again.known.values()].map((i) => i.name)).toEqual(['old.txt']);
    expect(device.known.has(added.id)).toBe(true); // The device still has it, and can send it again
  }, 60_000);
});
