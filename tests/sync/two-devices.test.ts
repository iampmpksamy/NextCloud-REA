import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FileItem, FolderListing } from '@dainas/shared-types';
import { call, put } from '../helpers/machine';
import { Device, type Line, onServer, startLine, WINDOWS } from '../helpers/device';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

/** Every test gets a person of its own, with two computers. */
const PEOPLE = Array.from({ length: 24 }, (_, i) => `p${i}`);
let server: TestServer;
let line: Line;
let next = 0;
const devices: Device[] = [];
const two = async (): Promise<[Person, Device, Device]> => {
  const tom = await server.signIn(PEOPLE[next++]!);
  const [a, b] = [await Device.connect(server, line, tom, 'laptop'), await Device.connect(server, line, tom, 'tower')];
  devices.push(a, b);
  return [tom, a, b];
};
const same = async (p: Person, ...all: Device[]) => {
  const there = await onServer(p);
  for (const d of all) expect(await d.tree(), d.name).toEqual(there);
  return there;
};
const top = async (p: Person) => ((await call(p, 'get', '/files').expect(200)).body as FolderListing).items;
const item = async (p: Person, name: string) => (await top(p)).find((i) => i.name === name) as FileItem;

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

describe('Two computers of one person', () => {
  it('get the same files and folders, also empty ones, large ones and odd names', async () => {
    const [tom, a, b] = await two();
    await a.write('letter.txt', 'dear all');
    await a.write('empty.txt', '');
    await a.write('புகைப்படங்கள்/கோவில் 🛕/படம்.txt', 'தமிழ்');
    if (WINDOWS) await put(tom, 'a:b "c" #?%20&.txt', 'odd');
    else await a.write('a:b "c" #?%20&.txt', 'odd');
    await a.write('large.bin', 'x'.repeat(9_000_000)); // More than one piece
    await fs.mkdir(a.path('empty folder'));
    await b.write('from the tower.txt', 'hello');
    await put(tom, 'from the web.txt', 'web');
    await a.ok();
    await b.ok();
    await a.ok();
    if (WINDOWS) {
      // Under a name that Windows can write, and the server keeps the real one
      expect(await b.read('a_b _c_ #_%20&.txt')).toBe('odd');
      await b.write('a_b _c_ #_%20&.txt', 'odd, changed');
      await b.ok();
      const there = await onServer(tom);
      expect(there['a:b "c" #?%20&.txt']).toBe('odd, changed');
      expect(Object.keys(there)).toHaveLength(10);
      await a.ok();
      expect(await a.tree()).toEqual(await b.tree());
    } else expect(Object.keys(await same(tom, a, b))).toHaveLength(10);
    // The time of a file goes along
    expect((await fs.stat(b.path('letter.txt'))).mtime.getTime()).toBe(Math.floor((await fs.stat(a.path('letter.txt'))).mtimeMs));
    // Nothing is sent or fetched when nothing has changed
    line.requests.length = 0;
    await a.ok();
    await b.ok();
    expect(line.requests.filter((r) => !/^GET \/(account|sync\/changes)$/.test(r))).toEqual([]);
  });

  it.runIf(WINDOWS)('keep apart what Windows can only write with one name', async () => {
    const [tom, a, b] = await two();
    await put(tom, 'a:b.txt', 'colon');
    await put(tom, 'a_b.txt', 'line');
    for (const name of ['x?', 'x_']) {
      const folder = (await call(tom, 'post', '/files/folders', { parentId: null, name }).expect(201)).body as FileItem;
      await put(tom, `in ${name}`, name);
      await call(tom, 'patch', `/files/${(await item(tom, `in ${name}`)).id}`, { parentId: folder.id, name: 'inside.txt' }).expect(200);
    }
    await a.write('new here.txt', 'is sent all the same');
    await a.ok();
    await b.ok();
    const there = { 'a:b.txt': 'colon', 'a_b.txt': 'line', 'x?/': '', 'x?/inside.txt': 'x?', 'x_/': '', 'x_/inside.txt': 'x_', 'new here.txt': 'is sent all the same' };
    expect(await onServer(tom)).toEqual(there);
    const tree = await a.tree();
    expect(Object.keys(tree).filter((n) => /^a_b( \(2\))?\.txt$|^x_( \(2\))?\/$/.test(n))).toHaveLength(4);
    expect(Object.values(tree).sort()).toEqual(Object.values(there).sort());
    // Each change goes to the right one, and nothing moves without a reason
    const colon = Object.keys(tree).find((n) => tree[n] === 'colon')!;
    await a.write(colon, 'colon, changed');
    line.requests.length = 0;
    await a.ok();
    expect(line.requests.length).toBeLessThan(20);
    await b.ok();
    expect(await onServer(tom)).toEqual({ ...there, 'a:b.txt': 'colon, changed' });
    expect(Object.values(await b.tree())).toContain('colon, changed');
    expect(await fs.readdir(a.path('.dainas-sync/moving'))).toEqual([]);
  });

  it('follow changes, renaming, moving and deleting, without sending the content again', async () => {
    const [tom, a, b] = await two();
    for (const n of ['one', 'two', 'three']) await a.write(`work/${n}.txt`, n);
    await a.write('old name.txt', 'renamed');
    await a.write('gone.txt', 'will be deleted');
    await a.ok();
    await b.ok();
    const before = await item(tom, 'old name.txt');

    line.requests.length = 0;
    await fs.rename(a.path('old name.txt'), a.path('New Name.txt'));
    await fs.rename(a.path('work'), a.path('projects'));
    await fs.mkdir(a.path('deep'));
    await fs.rename(a.path('projects'), a.path('deep/projects'));
    await fs.rename(a.path('deep/projects/two.txt'), a.path('two out.txt'));
    await fs.rm(a.path('gone.txt'));
    await a.ok();
    expect(line.requests.filter((r) => r.startsWith('POST /uploads'))).toEqual([]);
    expect((await item(tom, 'New Name.txt')).id).toBe(before.id);
    await b.ok();
    await same(tom, a, b);
    expect(line.requests.filter((r) => r.endsWith('/content'))).toEqual([]);
    expect(await b.trash()).toEqual(['will be deleted']);

    await b.write('deep/projects/one.txt', 'one, changed');
    await fs.rename(b.path('New Name.txt'), b.path('new name.txt')); // Only a capital letter
    await b.ok();
    await a.ok();
    expect((await same(tom, a, b))['deep/projects/one.txt']).toBe('one, changed');
    expect(await a.trash()).toContain('one');
    // A program that saves by renaming a new file over the old one keeps the history of the file
    await a.write('.new', 'saved by an editor');
    await fs.rename(a.path('.new'), a.path('new name.txt'));
    await a.ok();
    expect(await item(tom, 'new name.txt')).toMatchObject({ id: before.id });
    const { items } = (await call(tom, 'get', `/files/${before.id}/versions`).expect(200)).body;
    expect(items).toHaveLength(2);
  });

  it('keep both versions when both change the same file while they are away', async () => {
    const [tom, a, b] = await two();
    await a.write('plan.txt', 'first');
    await a.ok();
    await b.ok();
    await a.write('plan.txt', 'from the laptop');
    await b.write('plan.txt', 'from the tower');
    await a.ok();
    await b.ok();
    await a.ok();
    const all = await same(tom, a, b);
    expect(all['plan.txt']).toBe('from the laptop');
    const other = Object.keys(all).find((n) => n !== 'plan.txt')!;
    expect(other).toMatch(/^plan \(conflicted copy tower \d{4}-\d\d-\d\d \d{6}\)\.txt$/);
    expect(all[other]).toBe('from the tower');
    // The same change on both sides is no conflict
    await a.write('plan.txt', 'agreed');
    await b.write('plan.txt', 'agreed');
    await a.ok();
    await b.ok();
    await a.ok();
    expect(Object.keys(await same(tom, a, b))).toHaveLength(2);
  });

  it('let a change win against deleting, in both directions, also deep inside a folder', async () => {
    const [tom, a, b] = await two();
    for (const n of ['x/y/kept.txt', 'x/y/other.txt', 'x/z/more.txt', 'alone.txt']) await a.write(n, n);
    await a.ok();
    await b.ok();
    await fs.rm(a.path('x'), { recursive: true });
    await fs.rm(a.path('alone.txt'));
    await b.write('x/y/kept.txt', 'changed on the tower');
    await b.write('x/y/new.txt', 'new on the tower');
    await a.ok();
    await b.ok();
    await a.ok();
    expect(await same(tom, a, b)).toEqual({ 'x/': '', 'x/y/': '', 'x/y/kept.txt': 'changed on the tower', 'x/y/new.txt': 'new on the tower' });
    // The other way round: changed on the server, deleted here
    await b.write('x/y/kept.txt', 'changed again');
    await b.ok();
    await fs.rm(a.path('x'), { recursive: true });
    await a.ok();
    await b.ok();
    expect((await same(tom, a, b))['x/y/kept.txt']).toBe('changed again');
  });

  it('find a way when both rename and move the same things', async () => {
    const [tom, a, b] = await two();
    for (const n of ['A/a.txt', 'B/b.txt', 'C/c.txt', 'f.txt', 'g.txt']) await a.write(n, n);
    await a.ok();
    await b.ok();
    // Each folder into the other one
    await fs.rename(a.path('A'), a.path('B/A'));
    await fs.rename(b.path('B'), b.path('A/B'));
    // One file, two new names; two files, one new name
    await fs.rename(a.path('f.txt'), a.path('f1.txt'));
    await fs.rename(b.path('f.txt'), b.path('f2.txt'));
    await fs.rename(a.path('g.txt'), a.path('same.txt'));
    await fs.rename(b.path('C/c.txt'), b.path('same.txt'));
    for (const d of [a, b, a, b, a]) await d.sync();
    const all = await same(tom, a, b);
    expect(Object.values(all).filter(Boolean).sort()).toEqual(['A/a.txt', 'B/b.txt', 'C/c.txt', 'f.txt', 'g.txt']);
  });

  it('put new content into a file that was renamed or moved here meanwhile', async () => {
    const [tom, a, b] = await two();
    await a.write('old.txt', 'first');
    await a.write('stays.txt', 'stays');
    await a.ok();
    await b.ok();
    await a.write('old.txt', 'second');
    await a.ok();
    await fs.mkdir(b.path('box'));
    await fs.rename(b.path('old.txt'), b.path('box/new.txt'));
    await fs.rename(b.path('stays.txt'), b.path('old.txt'));
    await b.ok();
    await a.ok();
    expect(await same(tom, a, b)).toEqual({ 'box/': '', 'box/new.txt': 'second', 'old.txt': 'stays' });
  });

  it('exchange names in the browser and on the disk', async () => {
    const [tom, a, b] = await two();
    await a.write('left/in left.txt', 'L');
    await a.write('right/in right.txt', 'R');
    await a.write('1.txt', 'one');
    await a.write('2.txt', 'two');
    await a.ok();
    await b.ok();
    const change = async (from: string, to: string) => call(tom, 'patch', `/files/${(await item(tom, from)).id}`, { name: to }).expect(200);
    for (const [x, y] of [['left', 'right'], ['1.txt', '2.txt']] as const) {
      await change(x, 'between');
      await change(y, x);
      await change('between', y);
    }
    await a.ok();
    expect(await same(tom, a)).toEqual({ 'left/': '', 'left/in right.txt': 'R', 'right/': '', 'right/in left.txt': 'L', '1.txt': 'two', '2.txt': 'one' });
    await fs.rename(a.path('left'), a.path('t'));
    await fs.rename(a.path('right'), a.path('left'));
    await fs.rename(a.path('t'), a.path('right'));
    await a.ok();
    await b.ok();
    expect((await same(tom, a, b))['left/in left.txt']).toBe('L');
  });

  it('put a file in the place of the folder that it came out of, also with other capital letters', async () => {
    const [tom, a, b] = await two();
    await a.write('F.txt/deep/inside.txt', 'was inside');
    await a.write('F.txt/other.txt', 'other');
    await a.ok();
    await b.ok();
    await fs.rename(a.path('F.txt/deep/inside.txt'), a.path('x'));
    await fs.rm(a.path('F.txt'), { recursive: true });
    await fs.rename(a.path('x'), a.path('f.txt'));
    await a.ok();
    await b.ok();
    expect(await same(tom, a, b)).toEqual({ 'f.txt': 'was inside' });
    // With exactly the same name
    await a.write('same/deep/inside.txt', 'was deep');
    await a.write('same/other.txt', 'other');
    await a.ok();
    await b.ok();
    await fs.rename(a.path('same/deep/inside.txt'), a.path('x'));
    await fs.rm(a.path('same'), { recursive: true });
    await fs.rename(a.path('x'), a.path('same'));
    await a.ok();
    await b.ok();
    expect(await same(tom, a, b)).toEqual({ 'f.txt': 'was inside', same: 'was deep' });
    await fs.rm(a.path('same'));
    await a.ok();
    // Out of a folder with nearly the same name, without a new name
    await a.write('box/BOX/thing.txt', 'thing');
    await a.write('box/more.txt', 'more');
    await a.ok();
    await fs.rename(a.path('box/BOX'), a.path('x'));
    await fs.rm(a.path('box'), { recursive: true });
    await fs.rename(a.path('x'), a.path('BOX'));
    await a.ok();
    await b.ok();
    expect(await same(tom, a, b)).toEqual({ 'f.txt': 'was inside', 'BOX/': '', 'BOX/thing.txt': 'thing' });
    await fs.rm(a.path('BOX'), { recursive: true });
    await a.ok();
    // Into a new folder with nearly the same name
    await a.write('Notes', 'notes');
    await a.ok();
    await fs.rename(a.path('Notes'), a.path('x'));
    await fs.mkdir(a.path('notes'));
    await fs.rename(a.path('x'), a.path('notes/first'));
    await a.ok();
    await b.ok();
    expect(await same(tom, a, b)).toEqual({ 'f.txt': 'was inside', 'notes/': '', 'notes/first': 'notes' });
    await fs.rm(a.path('notes'), { recursive: true });
    await a.ok();
    // The same folder, spelled in two ways: that of the server counts
    await a.write('Photos/one.txt', '1');
    await b.write('photos/two.txt', '2');
    await a.ok();
    await b.ok();
    await a.ok();
    expect(Object.keys(await same(tom, a, b)).sort()).toEqual(['Photos/', 'Photos/one.txt', 'Photos/two.txt', 'f.txt']);
  });

  // For Windows both names are the same place, so this cannot come up there
  it.skipIf(WINDOWS)('come to rest when a deleted folder has to wait for a person', async () => {
    const [tom, a] = await two();
    await a.write('c/d.txt', 'came out');
    await a.write('f.txt', 'was there');
    await a.ok();
    await fs.rename(a.path('c/d.txt'), a.path('F.txt'));
    await fs.rmdir(a.path('c'));
    const done = await a.sync();
    expect(done.code).toBe(3);
    expect(done.out).toContain('F.txt: It stays on this computer');
    expect(done.out).toContain('A folder that was deleted here stays on the server');
    expect(done.out).not.toContain('STUCK');
    expect(Object.values(await onServer(tom)).filter(Boolean).sort()).toEqual(['came out', 'was there']);
    await fs.rename(a.path('F.txt'), a.path('g.txt'));
    await a.ok();
    expect(await same(tom, a)).toEqual({ 'f.txt': 'was there', 'g.txt': 'came out' });
  });

  it('turn a file into a folder with the same name', async () => {
    const [tom, a, b] = await two();
    await a.write('thing', 'a file');
    await a.write('box/inside.txt', 'in the box');
    await a.ok();
    await b.ok();
    await fs.rm(a.path('thing'));
    await a.write('thing/now a folder.txt', 'x');
    await fs.rm(a.path('box'), { recursive: true });
    await a.write('box', 'now a file');
    await a.ok();
    await b.ok();
    expect(await same(tom, a, b)).toEqual({ 'thing/': '', 'thing/now a folder.txt': 'x', box: 'now a file' });
  });
});

describe('A computer that is connected later', () => {
  it('takes equal files as they are, and keeps both where they differ', async () => {
    const [tom, a] = await two();
    await a.write('docs/same.txt', 'same');
    await a.write('docs/differs.txt', 'on the server');
    await a.ok();
    const c = await Device.connect(server, line, tom, 'third');
    devices.push(c);
    await c.write('docs/same.txt', 'same');
    await c.write('docs/differs.txt', 'on the third');
    await c.write('docs/only here.txt', 'new');
    line.requests.length = 0;
    await c.ok();
    expect(line.requests.filter((r) => r.endsWith('/content'))).toHaveLength(1);
    await a.ok();
    const all = await same(tom, a, c);
    expect(Object.values(all).filter(Boolean).sort()).toEqual(['new', 'on the server', 'on the third', 'same']);
    expect(all['docs/differs.txt']).toBe('on the server');
  });
});

describe('What must never happen', () => {
  it('an empty place where the disk was does not delete anything', async () => {
    const [tom, a] = await two();
    for (let i = 0; i < 5; i += 1) await a.write(`f${i}.txt`, String(i));
    await a.ok();
    // The program runs, and the disk is taken out. Windows does not let a folder go that is in use
    const running = WINDOWS ? null : a.start(['run', a.folder, '--token-stdin', '--interval', '1', '--settle-ms', '40']);
    await new Promise((r) => setTimeout(r, 500));
    await fs.rename(a.folder, `${a.folder}-away`);
    await fs.mkdir(a.folder);
    if (running) expect(await running).toMatchObject({ code: 1, out: expect.stringContaining('Is its disk connected?') });
    expect((await a.sync()).out).toContain('not connected');
    expect(await fs.readdir(a.folder)).toEqual([]);
    expect(Object.keys(await onServer(tom))).toHaveLength(5);
    await fs.rmdir(a.folder);
    await fs.rename(`${a.folder}-away`, a.folder);
    await a.ok();
    await same(tom, a);
  });

  it.runIf(WINDOWS)('the numbers of files are not believed on another disk', async () => {
    const [tom, a] = await two();
    await a.write('private/salary.txt', 'private');
    await a.write('shared/plan.txt', 'shared');
    await a.ok();
    const before = [(await item(tom, 'private')).id, (await item(tom, 'shared')).id];
    // As after copying the folder: there these numbers belong to others
    const { DatabaseSync } = await import('node:sqlite');
    const notes = new DatabaseSync(a.path('.dainas-sync/journal.db'));
    const number = (id: string) => (notes.prepare('SELECT CAST(inode AS TEXT) AS n FROM base WHERE id = ?').get(id) as { n: string }).n;
    const [x, y] = [number(before[0]!), number(before[1]!)];
    for (const [id, n] of [[before[0]!, y], [before[1]!, x]] as const) notes.prepare('UPDATE base SET inode = CAST(? AS INTEGER) WHERE id = ?').run(n, id);
    notes.exec("UPDATE meta SET value = 'another' WHERE key = 'disk'");
    notes.close();
    await a.ok();
    expect([(await item(tom, 'private')).id, (await item(tom, 'shared')).id]).toEqual(before);
    expect(await same(tom, a)).toMatchObject({ 'private/salary.txt': 'private', 'shared/plan.txt': 'shared' });
  });

  it('many missing files are not deleted without asking, and can be fetched again', async () => {
    const [tom, a] = await two();
    for (let i = 0; i < 20; i += 1) await a.write(`f${i}.txt`, String(i));
    await a.ok();
    for (let i = 0; i < 15; i += 1) await fs.rm(a.path(`f${i}.txt`));
    const asked = await a.sync();
    expect(asked).toMatchObject({ code: 3, out: expect.stringContaining('15 of 20 files and folders are missing here') });
    expect(Object.keys(await onServer(tom))).toHaveLength(20);
    await a.ok('--bring-back');
    expect(Object.keys(await same(tom, a))).toHaveLength(20);
    for (let i = 0; i < 15; i += 1) await fs.rm(a.path(`f${i}.txt`));
    await a.ok('--allow-deletes');
    expect(Object.keys(await same(tom, a))).toHaveLength(5);
    const trash = (await call(tom, 'get', '/trash').expect(200)).body.items;
    expect(trash).toHaveLength(15);
  });

  it.skipIf(WINDOWS)('a folder that cannot be read is not a deleted one, and links are left alone', async () => {
    const [tom, a] = await two();
    await a.write('closed/secret.txt', 's');
    await a.write('open/x.txt', 'x');
    await a.write('moved.txt', 'm');
    await a.ok();
    await fs.chmod(a.path('closed'), 0o000);
    await fs.rename(a.path('open'), a.path('elsewhere'));
    await fs.symlink('/etc', a.path('open')); // In the place of a folder that is known
    await fs.rm(a.path('moved.txt'));
    const said = await a.sync();
    await fs.chmod(a.path('closed'), 0o755);
    expect(said.code).toBe(3);
    expect(said.out).toContain('cannot be read');
    expect(Object.keys(await onServer(tom))).toEqual(expect.arrayContaining(['closed/secret.txt', 'moved.txt']));
    expect(Object.keys(await onServer(tom)).filter((n) => /passwd|hosts/.test(n))).toEqual([]);
    await fs.rm(a.path('open'));
    await a.ok();
    expect(await same(tom, a)).toEqual({ 'closed/': '', 'closed/secret.txt': 's', 'elsewhere/': '', 'elsewhere/x.txt': 'x' });
  });

  it('after the server went back to a backup nothing on the computer is deleted or replaced', async () => {
    const [tom, a] = await two();
    await a.write('stays.txt', 'same');
    await a.write('newer here.txt', 'old');
    await a.ok();
    const { pool } = server.storage;
    // As a restore does it: rows from before, and a new generation
    const { rows: before } = await pool.query(`SELECT n.id, n.version_id FROM nodes n JOIN spaces s ON s.id = n.space_id WHERE s.person_id = $1`, [tom.id]);
    await a.write('newer here.txt', 'new');
    await a.write('made after the backup.txt', 'after');
    await a.ok();
    const n = await item(tom, 'newer here.txt');
    const was = before.find((r) => r.id === n.id)!.version_id;
    await pool.query('UPDATE nodes SET version_id = $2 WHERE id = $1', [n.id, was]);
    const late = await item(tom, 'made after the backup.txt');
    await pool.query(`UPDATE nodes SET purged_at = NOW(), trashed_at = NOW(), version_id = NULL WHERE id = $1`, [late.id]);
    await pool.query('DELETE FROM versions WHERE node_id = $1', [late.id]);
    await pool.query('UPDATE spaces SET used_bytes = used_bytes - 5 WHERE person_id = $1', [tom.id]);
    await pool.query(`UPDATE settings SET value = gen_random_uuid()::text WHERE key = 'generation'`);
    await a.ok();
    const all = await same(tom, a);
    expect(Object.values(all).sort()).toEqual(['after', 'new', 'old', 'same']);
    expect(all['newer here.txt']).toBe('old');
  });

  it('a name from the server never leads out of the folder', async () => {
    const [tom, a] = await two();
    const { rows: [space] } = await server.storage.pool.query('SELECT id FROM spaces WHERE person_id = $1', [tom.id]);
    await put(tom, 'x.txt', 'attack');
    for (const bad of ['../outside.txt', '.dainas-sync', '..']) {
      await server.storage.pool.query(`INSERT INTO nodes (space_id, name, name_key, kind, revision) SELECT $1, $2::text, $2::text, 'folder', revision FROM spaces WHERE id = $1`, [space.id, bad]);
    }
    const done = await a.sync();
    expect(done.code).toBe(3);
    expect(done.out).toContain('stays on the server');
    expect(await a.tree()).toEqual({ 'x.txt': 'attack' });
    await expect(fs.stat(path.join(path.dirname(a.folder), 'outside.txt'))).rejects.toThrow('ENOENT');
    expect(await onServer(tom).then((t) => Object.keys(t).length)).toBe(4); // Not deleted there either
  });

  it.skipIf(WINDOWS)('files that are being written, or cannot be sent, wait and are named', async () => {
    const [tom, a] = await two();
    await a.write('A.txt', 'first');
    await a.write('a.txt', 'second');
    await a.write('back\\slash.txt', 'x');
    await a.write('~$open.docx', 'of Word');
    const done = await a.sync();
    expect(done.code).toBe(3);
    expect(done.out).toContain('Windows takes both names for the same');
    expect(done.out).toContain('back\\slash.txt');
    expect(Object.keys(await onServer(tom))).toHaveLength(1);
    expect(Object.keys(await a.tree())).toHaveLength(4);
    await fs.rename(a.path('a.txt'), a.path('b.txt'));
    await fs.rm(a.path('back\\slash.txt'));
    await a.ok();
    expect(Object.values(await onServer(tom)).sort()).toEqual(['first', 'second']);
    // While somebody writes
    let writing = true;
    const writer = (async () => {
      for (let i = 0; writing; i += 1) {
        await fs.appendFile(a.path('log.txt'), `line ${i}\n`);
        await new Promise((r) => setTimeout(r, 5));
      }
    })();
    const meanwhile = a.sync();
    await new Promise((r) => setTimeout(r, 1500));
    expect(Object.keys(await onServer(tom))).not.toContain('log.txt');
    writing = false;
    await writer;
    expect((await meanwhile).code).toBe(0);
    expect((await onServer(tom))['log.txt']).toBe(await a.read('log.txt'));
  });

  it('a device that was signed out changes nothing', async () => {
    const [tom, a] = await two();
    await a.write('x.txt', 'x');
    await a.ok();
    await call(tom, 'post', '/devices/revoke-others').expect(204);
    await a.write('y.txt', 'y');
    expect(await a.sync()).toMatchObject({ code: 1, out: expect.stringContaining('signed out') });
    expect(await a.tree()).toEqual({ 'x.txt': 'x', 'y.txt': 'y' });
  });

  it('only one program works in one folder', async () => {
    const [, a] = await two();
    const running = a.start(['run', a.folder, '--token-stdin', '--interval', '1']);
    await new Promise((r) => setTimeout(r, 400));
    expect((await a.sync()).out).toContain('already by another');
    a.started.at(-2)!.kill('SIGKILL');
    await running;
    await a.ok();
  });
});
