import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import type { FileItem, FolderListing } from '@dainas/shared-types';
import { call } from '../helpers/machine';
import { Device, type Line, onServer, startLine } from '../helpers/device';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

/** What the second independent reviewer found: choosing folders, and the fixes of the first review. */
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
const items = async (p: Person, folder = '') => ((await call(p, 'get', `/files${folder && `?folder=${folder}`}`).expect(200)).body as FolderListing).items;
const item = async (p: Person, name: string) => (await items(p)).find((i) => i.name === name) as FileItem;
const choose = async (d: Device, ...more: string[]) => { const x = await d.start(['choose', d.folder, ...more]); return `${x.code} ${x.out}`; };
beforeAll(async () => { server = await startServer({ people: ['admin', ...PEOPLE] }); line = await startLine(server); }, 60_000);
afterEach(async () => { line.trouble = () => null;
  for (const d of devices.splice(0)) await d.remove(); });
afterAll(async () => { await line.close();
  await server.close(); });
const files = { 'photos/2025/a.jpg': 'a', 'photos/2026/b.jpg': 'b', 'work/plan.txt': 'plan', 'top.txt': 'top' };
const filled = async () => {
  const [tom, a, b] = await two();
  for (const [n, text] of Object.entries(files)) await a.write(n, text);
  await a.ok();
  await b.ok();
  return [tom, a, b] as const;
};

it('ended while leaving out, then taken in again: nothing is deleted on the server', async () => {
  const [tom, , b] = await filled();
  const before = await onServer(tom);
  await choose(b, '--leave-out', 'photos', '--yes');
  expect((await b.sync([], { DAINAS_SYNC_FAULT: 'after-trash:1' })).signal).toBe('SIGABRT');
  expect(await choose(b, '--take-in', 'photos')).toContain('0 ');
  await b.sync(['--verbose']);
  expect(await onServer(tom)).toEqual(before);
}, 60_000);

it('same, but another device moves the file out of the left-out folder', async () => {
  const [tom, , b] = await filled();
  await choose(b, '--leave-out', 'photos', '--yes');
  expect((await b.sync([], { DAINAS_SYNC_FAULT: 'after-trash:1' })).signal).toBe('SIGABRT');
  const photos = await item(tom, 'photos');
  for (const y of await items(tom, photos.id)) for (const f of await items(tom, y.id))
    await call(tom, 'patch', `/files/${f.id}`, { parentId: null }).expect(200);
  const before = await onServer(tom);
  await b.sync(['--verbose']);
  expect(await onServer(tom)).toEqual(before);
}, 60_000);

it('a rename and a move inside the folder are sent before it is left out', async () => {
  const [tom, , b] = await filled();
  await fs.rename(b.path('photos/2025/a.jpg'), b.path('photos/2026/wedding.jpg'));
  await choose(b, '--leave-out', 'photos', '--yes');
  await b.sync(['--verbose']);
  expect(Object.keys(await onServer(tom))).toContain('photos/2026/wedding.jpg');
}, 60_000);

it('left out before the first run, with files in the folder already', async () => {
  const [tom] = await filled();
  const c = await Device.connect(server, line, tom, 'old');
  devices.push(c);
  await c.write('photos/2025/a.jpg', 'a');
  await c.write('photos/2025/only here.jpg', 'only here');
  await choose(c, '--leave-out', 'photos', '--yes');
  await c.sync();
  await c.ok();
  expect(Object.keys(await c.tree()).filter((n) => n.startsWith('photos'))).toEqual([]);
  expect(Object.values(await onServer(tom))).toContain('only here');
}, 60_000);

it('a choice made while the program compares is not lost', async () => {
  const [, a, b] = await two();
  await a.write('photos/big.bin', Buffer.alloc(150_000_000, 'x'));
  await a.write('work/w.txt', 'w');
  await a.ok();
  await b.ok();
  await fs.utimes(b.path('photos/big.bin'), new Date(), new Date());
  await choose(b, '--leave-out', 'photos', '--yes');
  line.requests.length = 0;
  const run = b.sync(['--verbose']);
  while (!line.requests.some((x) => x.includes('changes'))) await new Promise((r) => setTimeout(r, 1));
  await new Promise((r) => setTimeout(r, 300));
  expect(await choose(b, '--take-in', 'photos')).toContain('0 ');
  expect(await choose(b, '--leave-out', 'work', '--yes')).toContain('0 ');
  await run;
  await b.ok();
  expect(Object.keys(await b.tree())).toContain('photos/big.bin');
  const list = await choose(b);
  expect(list).toContain('[x] photos'); expect(list).toContain('[ ] work');
}, 150_000);

it('take in below a folder that is left out too', async () => {
  const [, , b] = await filled();
  await choose(b, '--leave-out', 'photos/2025', '--yes');
  await choose(b, '--leave-out', 'photos', '--yes');
  await b.ok();
  const said = await choose(b, '--take-in', 'photos/2025');
  await b.ok();
  expect(said).toContain('“photos” above it is left out');
}, 60_000);

it('moved into a folder whose name is no valid text', async () => {
  const [tom, , b] = await filled();
  const raw = (s: string) => Buffer.concat([Buffer.from(`${b.folder}/`), Buffer.from([0x44, 0xfc]), Buffer.from(s)]);
  await fs.mkdir(raw(''));
  await fs.rename(b.path('top.txt'), raw('/top.txt'));
  await b.sync();
  expect(Object.keys(await onServer(tom))).toContain('top.txt');
}, 60_000);

it('a program that keeps the old version under a second name', async () => {
  const [tom, , b] = await filled();
  await b.write('top.bak', 'old');
  await b.ok();
  const id = (await item(tom, 'top.bak')).id;
  await fs.rename(b.path('top.txt'), b.path('top.bak'));
  await b.write('top.txt', 'new top');
  await b.sync(['--verbose']);
  expect((await item(tom, 'top.bak')).id).toBe(id);
}, 60_000);

it('folder deleted here, a file saved from it, and left out', async () => {
  const [, , b] = await filled();
  await fs.rename(b.path('photos/2025/a.jpg'), b.path('work/a.jpg'));
  await fs.rm(b.path('photos'), { recursive: true });
  await choose(b, '--leave-out', 'photos', '--yes');
  await b.sync(['--verbose']);
  expect(Object.keys(await b.tree())).toContain('work/a.jpg');
}, 60_000);

it('autostart of a folder that is gone can be ended', async () => {
  const [, a] = await two();
  const dir = await fs.mkdtemp(path.join(path.dirname(a.folder), 'dainas-rev2-'));
  try {
    await fs.writeFile(path.join(dir, 'secret-tool'), '#!/bin/sh\necho key\n', { mode: 0o755 });
    await fs.writeFile(path.join(dir, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const env = { PATH: `${dir}:${process.env['PATH']}`, HOME: dir };
    expect(await a.start(['autostart', a.folder], env)).toMatchObject({ code: 0 });
    await fs.rename(a.folder, `${a.folder}-moved`);
    const r1 = await a.start(['autostart', a.folder, '--off'], env);
    const r2 = await a.start(['autostart', `${a.folder}-moved`, '--off'], env);
    await fs.rename(`${a.folder}-moved`, a.folder);
    expect(Math.min(r1.code!, r2.code!)).toBe(0);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}, 60_000);

it('wish pending when the server goes back to a backup', async () => {
  const [tom, , b] = await filled();
  await b.write('photos/2025/unsent.txt', 'unsent');
  await choose(b, '--leave-out', 'photos', '--yes');
  await server.storage.pool.query(`UPDATE settings SET value = gen_random_uuid()::text WHERE key = 'generation'`);
  await b.sync(['--verbose']);
  expect(Object.values(await onServer(tom))).toContain('unsent');
}, 60_000);

it('files that are never sent are named before a folder is left out', async () => {
  const [, , b] = await filled();
  await b.write('photos/film.part', 'half a film');
  await b.ok();
  const said = await choose(b, '--leave-out', 'photos', '--yes');
  await b.sync();
  expect(said).toContain('1 files in it are never sent');
  expect(await b.trash()).toContain('half a film');
}, 60_000);

it('a link in the folder', async () => {
  const [, , b] = await filled();
  await fs.symlink('/etc/hostname', b.path('photos/link'));
  await choose(b, '--leave-out', 'photos', '--yes');
  await b.sync();
}, 60_000);

it('equal files are made one by a program (hard links)', async () => {
  const [tom, , b] = await filled();
  await b.write('x.txt', 'same');
  await b.write('y.txt', 'same');
  await b.ok();
  const id = (await item(tom, 'y.txt')).id;
  await fs.rm(b.path('y.txt'));
  await fs.link(b.path('x.txt'), b.path('y.txt'));
  await b.sync(['--verbose']);
  expect((await item(tom, 'y.txt'))?.id).toBe(id);
}, 60_000);

it('the server is away in connect, then choose', async () => {
  const [tom] = await filled();
  line.trouble = (q) => (q.url!.includes('changes') ? 'before' : null);
  const c = await Device.connect(server, line, tom, 'old'); devices.push(c);
  const said = await choose(c);
  expect(said).toContain('It is not known yet');
}, 60_000);

it('a folder with a file being changed goes, another device moves a changed folder into a left-out one', async () => {
  const [tom, , b] = await filled();
  await choose(b, '--leave-out', 'photos', '--yes');
  await b.ok();
  await fs.rename(b.path('work/plan.txt'), b.path('work/plan 2027.txt'));
  await b.write('work/new.txt', 'new');
  await call(tom, 'patch', `/files/${(await item(tom, 'work')).id}`, { parentId: (await item(tom, 'photos')).id }).expect(200);
  await b.sync(['--verbose']);
  expect(Object.values(await onServer(tom))).toContain('new');
}, 60_000);

it('an ordinary end (SIGTERM, as at sign-out) while leaving out, then taken in', async () => {
  const [tom, a, b] = await two();
  for (let i = 0; i < 150; i += 1) await a.write(`photos/${i}.jpg`, `picture ${i}`);
  await a.ok();
  await b.ok();
  const hits: number[] = [];
  for (let t = 0; t < 8; t += 1) {
    const before = Object.keys(await onServer(tom)).length;
    await choose(b, '--leave-out', 'photos', '--yes');
    await b.sync([], {}, (child) => {
      const look = setInterval(async () => {
        const n = (await fs.readdir(b.path('photos')).catch(() => [])).length;
        if (n < 140) { clearInterval(look); child.kill('SIGTERM'); }
      }, 3);
      child.on('close', () => clearInterval(look));
    });
    await choose(b, '--take-in', 'photos');
    await b.sync(); 
    hits.push(before - Object.keys(await onServer(tom)).length);
  }
  expect(hits.every((h) => h === 0)).toBe(true);
}, 150_000);

it('told at once also after a folder was deleted and made again, and quiet afterwards', async () => {
  const [tom, a] = await two();
  await a.write('sub/one.txt', '1');
  const run = a.start(['run', a.folder, '--token-stdin', '--interval', '600', '--settle-ms', '40', '--verbose']);
  const has = async (n: string) => expect.poll(async () => Object.keys(await onServer(tom)), { timeout: 8000 }).toContain(n);
  await has('sub/one.txt');
  await new Promise((r) => setTimeout(r, 600));
  await fs.rm(a.path('sub'), { recursive: true });
  await a.write('sub/two.txt', '2');
  await has('sub/two.txt');
  await new Promise((r) => setTimeout(r, 1000));
  await a.write('sub/deep/er/three.txt', '3');
  await has('sub/deep/er/three.txt');
  await new Promise((r) => setTimeout(r, 1000));
  line.requests.length = 0;
  await new Promise((r) => setTimeout(r, 3000));
  const n = line.requests.length;
  a.started.at(-1)!.kill('SIGTERM');
  await run;
  expect(n).toBe(0);
}, 60_000);
