import fs from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FileItem, FolderListing } from '@dainas/shared-types';
import { call, put } from '../helpers/machine';
import { Device, deviceToken, type Line, onServer, startLine } from '../helpers/device';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

const PEOPLE = Array.from({ length: 14 }, (_, i) => [`tom${i}`, `lena${i}`]).flat();
let server: TestServer;
let line: Line;
let next = 0;
const devices: Device[] = [];
beforeAll(async () => {
  server = await startServer({ people: ['admin', ...PEOPLE] });
  line = await startLine(server);
}, 60_000);
afterEach(async () => {
  line.trouble = () => null;
  for (const d of devices.splice(0)) await d.remove();
});
afterAll(async () => {
  await line.close();
  await server.close();
});

const items = async (p: Person, folder = '') => ((await call(p, 'get', `/files${folder && `?folder=${folder}`}`).expect(200)).body as FolderListing).items;
const mkdir = async (p: Person, name: string, parentId: string | null = null) => String((await call(p, 'post', '/files/folders', { parentId, name }).expect(201)).body.id);
const share = async (p: Person, itemId: string, to: Person, rights: 'edit' | 'view') =>
  String((await call(p, 'post', '/shares', { kind: 'person', itemId, userId: to.id, rights }).expect(201)).body.id);
const connect = async (p: Person, name: string, ...more: string[]) => {
  const d = await Device.connect(server, line, p, name, more);
  devices.push(d);
  return d;
};
/** Tom has a private file and a folder with two files, which he shares with Lena. */
const start = async (rights: 'edit' | 'view') => {
  const [tom, lena] = [await server.signIn(`tom${next}`), await server.signIn(`lena${next}`)];
  next += 1;
  await put(tom, 'private.txt', 'private');
  const top = await mkdir(tom, 'Garden');
  const inside = await mkdir(tom, 'plans', top);
  await put(tom, 'list.txt', 'list', { parentId: top });
  await put(tom, 'beds.txt', 'beds', { parentId: inside });
  const id = await share(tom, top, lena, rights);
  const d = await connect(lena, 'laptop', '--shared', 'Garden');
  await d.ok();
  expect(await d.tree()).toEqual({ 'list.txt': 'list', 'plans/': '', 'plans/beds.txt': 'beds' });
  return { tom, lena, top, inside, id, d, there: () => onServer(tom, '', top) };
};
const LOOK = 'shared with you for viewing';

describe('A folder that somebody has shared, for editing', () => {
  it('is kept in step in both directions, and nothing outside of it is touched', async () => {
    const { tom, lena, top, d, there } = await start('edit');
    await d.write('new/deep/seeds.txt', 'seeds');
    await d.write('top.txt', 'top');
    await d.write('list.txt', 'longer list');
    await fs.rename(d.path('plans/beds.txt'), d.path('beds 2027.txt'));
    await d.ok();
    const all = { 'beds 2027.txt': 'beds', 'list.txt': 'longer list', 'new/': '', 'new/deep/': '', 'new/deep/seeds.txt': 'seeds', 'plans/': '', 'top.txt': 'top' };
    expect(await there()).toEqual(all);
    await fs.rename(d.path('top.txt'), d.path('plans/top.txt'));
    await fs.rm(d.path('new'), { recursive: true });
    await put(tom, 'from tom.txt', 'from tom', { parentId: top });
    await d.ok();
    expect(await there()).toEqual({ 'beds 2027.txt': 'beds', 'from tom.txt': 'from tom', 'list.txt': 'longer list', 'plans/': '', 'plans/top.txt': 'top' });
    expect(await d.tree()).toEqual(await there());
    expect((await items(tom)).map((i) => i.name).sort()).toEqual(['Garden', 'private.txt']);
    expect(await items(lena)).toEqual([]);
    line.requests.length = 0;
    await d.ok();
    expect(line.requests.filter((r) => !r.startsWith('GET'))).toEqual([]);
  });

  it('keeps both versions when owner and guest change the same file', async () => {
    const { tom, top, d, there } = await start('edit');
    const mine = await connect(tom, 'tower');
    await mine.ok();
    await mine.write('Garden/list.txt', 'by tom');
    await d.write('list.txt', 'by lena');
    await mine.ok();
    await d.ok();
    await mine.ok();
    const all = await there();
    expect(Object.values(all).sort()).toEqual(['', 'beds', 'by lena', 'by tom']);
    expect(all['list.txt']).toBe('by tom');
    expect(await d.tree()).toEqual(all);
    expect((await mine.tree())['private.txt']).toBe('private');
    void top;
  });

  it('follows what the owner takes out of the folder and puts into it', async () => {
    const { tom, top, inside, d, there } = await start('edit');
    await d.write('plans/unsent.txt', 'unsent');
    await call(tom, 'patch', `/files/${inside}`, { parentId: null }).expect(200);
    const secret = (await items(tom)).find((i) => i.name === 'private.txt') as FileItem;
    await call(tom, 'patch', `/files/${secret.id}`, { parentId: top }).expect(200);
    await d.ok();
    expect(await d.tree()).toEqual({ 'list.txt': 'list', 'private.txt': 'private', 'plans/': '', 'plans/unsent.txt': 'unsent' });
    expect(await d.trash()).toEqual(['beds']);
    expect(await there()).toEqual(await d.tree());
    expect((await onServer(tom, '', inside))['beds.txt']).toBe('beds');
  });

  it('survives an end at any place, without a second copy', async () => {
    const { d, there } = await start('edit');
    for (const point of ['before-news', 'after-send-folder', 'after-send-file', 'before-complete', 'after-send-move', 'after-send-delete']) {
      const name = point.replaceAll('-', ' ');
      await d.write(`${name}/a.txt`, point);
      await d.write(`${name}/b.txt`, `${point} b`);
      await d.ok();
      await d.write(`${name}/new/c.txt`, `${point} c`);
      await fs.rename(d.path(name, 'a.txt'), d.path(`${name}.txt`));
      await fs.rm(d.path(name, 'b.txt'));
      expect((await d.sync([], { DAINAS_SYNC_FAULT: `${point}:1` })).signal, point).toBe('SIGABRT');
      await d.ok();
      expect(await there(), point).toEqual(await d.tree());
      expect(await d.tree()).toMatchObject({ [`${name}.txt`]: point, [`${name}/new/c.txt`]: `${point} c` });
      expect(Object.keys(await d.tree()).filter((n) => n.includes('conflicted'))).toEqual([]);
    }
  });

  it('can leave folders out, and works for something shared with a workspace', async () => {
    const { tom, lena, d } = await start('edit');
    expect((await d.start(['choose', d.folder, '--leave-out', 'plans', '--yes'])).code).toBe(0);
    await d.ok();
    expect(await d.tree()).toEqual({ 'list.txt': 'list' });
    const space = (await call(tom, 'post', '/workspaces', { name: 'Team', kind: 'business' }).expect(201)).body.id as string;
    await call(tom, 'post', `/workspaces/${space}/members`, { username: `lena${next - 1}`, role: 'member' }).expect(201);
    const other = await mkdir(tom, 'Trips');
    await put(tom, 'rome.txt', 'rome', { parentId: other });
    await call(tom, 'post', '/shares', { kind: 'space', itemId: other, spaceId: space, rights: 'edit' }).expect(201);
    const e = await connect(lena, 'other', '--shared', 'Trips');
    await e.write('oslo.txt', 'oslo');
    await e.ok();
    expect(await onServer(tom, '', other)).toEqual({ 'rome.txt': 'rome', 'oslo.txt': 'oslo' });
  });
});

describe('A folder that somebody has shared, for viewing only', () => {
  it('sends nothing, brings back what was moved or deleted, and keeps what was written here', async () => {
    const { tom, inside, d, there } = await start('view');
    const before = await there();
    await put(tom, 'more.txt', 'more', { parentId: inside });
    await d.ok();
    line.requests.length = 0;
    await fs.rename(d.path('plans/beds.txt'), d.path('mine.txt'));
    await d.write('own/note.txt', 'note');
    await fs.rename(d.path('plans/more.txt'), d.path('own/more.txt'));
    await d.write('list.txt', 'my list');
    const done = await d.sync();
    expect(done.code, done.out).toBe(3);
    expect(done.out).toContain(`list.txt: Your change stays on this computer only: this folder was ${LOOK}`);
    expect(done.out).toContain(`own: It stays on this computer only: this folder was ${LOOK}`);
    expect(done.out).not.toContain('note.txt');
    expect(await d.tree()).toEqual({ 'list.txt': 'my list', 'own/': '', 'own/note.txt': 'note', 'plans/': '', 'plans/beds.txt': 'beds', 'plans/more.txt': 'more' });
    expect(line.requests.filter((r) => !r.startsWith('GET'))).toEqual([]);
    expect(line.requests.filter((r) => r.endsWith('/content'))).toEqual([]);
    expect(await there()).toEqual({ ...before, 'plans/more.txt': 'more' });
  });

  it('fetches again what was deleted here, also everything at once', async () => {
    const { d, there } = await start('view');
    await fs.rm(d.path('plans'), { recursive: true });
    await d.ok();
    expect(await d.tree()).toEqual(await there());
    await fs.rename(d.path('plans/beds.txt'), d.path('kept.txt'));
    await fs.rm(d.path('plans'), { recursive: true });
    await fs.rm(d.path('list.txt'));
    await d.ok();
    expect(await d.tree()).toEqual(await there());
    expect(Object.keys(await there())).toHaveLength(3);
  });

  it('keeps both when the owner changes a file that was changed here', async () => {
    const { tom, top, d } = await start('view');
    await d.write('list.txt', 'my list');
    expect((await d.sync()).code).toBe(3);
    const file = (await items(tom, top)).find((i) => i.name === 'list.txt') as FileItem;
    await put(tom, 'list.txt', 'new list', { fileId: file.id, replaces: file.versionId });
    expect((await d.sync()).code).toBe(3);
    const all = await d.tree();
    expect(all['list.txt']).toBe('new list');
    expect(Object.entries(all).filter(([n]) => n.includes('conflicted copy')).map(([, text]) => text)).toEqual(['my list']);
  });
});

describe('When the rights change', () => {
  it('sends what waited as soon as editing is allowed, and stops when it is not any more', async () => {
    const { tom, id, d, there } = await start('view');
    await d.write('note.txt', 'note');
    expect((await d.sync()).code).toBe(3);
    await call(tom, 'patch', `/shares/${id}`, { rights: 'edit' }).expect(200);
    await d.ok();
    expect((await there())['note.txt']).toBe('note');
    // In the middle of a run, after the program has asked for its rights
    await d.write('second.txt', 'second');
    await fs.rm(d.path('note.txt'));
    let told = false;
    const wait = new Promise<void>((done) => {
      line.trouble = (q) => {
        if (told || !q.url!.includes('scopes')) return null;
        told = true;
        setTimeout(() => void call(tom, 'patch', `/shares/${id}`, { rights: 'view' }).expect(200).then(() => done()), 0);
        return null;
      };
    });
    const done = await d.start(['run', d.folder, '--once', '--token-stdin', '--settle-ms', '400']);
    expect(told, done.out).toBe(true);
    await wait;
    expect(done.code, done.out).toBe(3);
    expect(done.out).toContain(LOOK);
    expect(await d.tree()).toMatchObject({ 'second.txt': 'second', 'note.txt': 'note' });
    expect(Object.keys(await there())).not.toContain('second.txt');
  });

  it('stops when the share ends, leaves all files here, and goes on when it is shared again', async () => {
    const { tom, lena, top, id, d, there } = await start('edit');
    await d.write('unsent.txt', 'unsent');
    await d.write('list.txt', 'my list');
    await call(tom, 'delete', `/shares/${id}`).expect(204);
    const done = await d.sync();
    expect(done.code).toBe(1);
    expect(done.out).toContain('not shared with you any more');
    expect(await d.tree()).toEqual({ 'list.txt': 'my list', 'plans/': '', 'plans/beds.txt': 'beds', 'unsent.txt': 'unsent' });
    await put(tom, 'meanwhile.txt', 'meanwhile', { parentId: top });
    await share(tom, top, lena, 'edit');
    await d.ok();
    expect(await d.tree()).toEqual({ 'list.txt': 'my list', 'meanwhile.txt': 'meanwhile', 'plans/': '', 'plans/beds.txt': 'beds', 'unsent.txt': 'unsent' });
    expect(await there()).toEqual(await d.tree());
  });

  it('takes a folder in the trash of its owner for an end of the share, not for a deletion', async () => {
    const { tom, top, d } = await start('edit');
    await call(tom, 'delete', `/files/${top}`).expect(204);
    expect((await d.sync()).code).toBe(1);
    expect(Object.keys(await d.tree())).toHaveLength(3);
    await call(tom, 'post', `/trash/${top}/restore`);
    expect(Object.keys(await d.tree())).toHaveLength(3);
  });

  it('deletes nothing here when the server goes back to a backup', async () => {
    const { d, there } = await start('edit');
    await d.write('late.txt', 'late');
    await server.storage.pool.query(`UPDATE settings SET value = gen_random_uuid()::text WHERE key = 'generation'`);
    await d.ok();
    expect(await d.tree()).toMatchObject({ 'late.txt': 'late', 'list.txt': 'list', 'plans/beds.txt': 'beds' });
    expect(await there()).toEqual(await d.tree());
    expect(await d.trash()).toEqual([]);
  });
});

describe('Connecting a shared folder', () => {
  it('names what there is, and does not guess between two of the same name', async () => {
    const { tom, lena, d } = await start('view');
    const other = await server.signIn(`tom${next}`);
    next += 1;
    const second = await mkdir(other, 'Garden');
    const file = (await put(tom, 'single.txt', 'single')).id;
    await share(tom, file, lena, 'view');
    await share(other, second, lena, 'edit');
    const empty = await fs.mkdtemp(`${d.folder}-new-`);
    try {
      const attempt = async (...more: string[]) => {
        const token = await deviceToken(server, lena, 'new');
        const run = Object.assign(Object.create(Object.getPrototypeOf(d) as object) as Device, d, { token, started: [] });
        const done = await run.start(['connect', line.url, empty, '--token-given', ...more]);
        return `${done.code} ${done.out}`;
      };
      expect(await attempt('--shared', 'Nothing')).toMatch(/^1 No folder with this name was shared with you\. There are:\n {2}“Garden” by .*, for viewing only|“Garden” by/);
      expect(await attempt('--shared', 'Garden')).toContain('Several have this name. Add --by');
      expect(await attempt('--shared', 'single.txt')).toContain('is a single file');
      expect(await attempt('--shared', 'Garden', '--workspace', 'Team')).toContain('not both');
      expect(await fs.readdir(empty)).toEqual([]);
      const [mine] = await server.storage.pool.query('SELECT display_name FROM users WHERE id = $1', [other.id]).then((r) => r.rows as Array<{ display_name: string }>);
      expect(await attempt('--shared', 'Garden', '--by', mine!.display_name)).toContain('0 ');
      // The same command again only brings a new key; another folder is refused
      expect(await attempt('--shared', 'Garden', '--by', mine!.display_name)).toContain('Connected again');
      expect(await attempt()).toContain('connected with other files already');
    } finally {
      await fs.rm(empty, { recursive: true, force: true });
    }
  });
});
