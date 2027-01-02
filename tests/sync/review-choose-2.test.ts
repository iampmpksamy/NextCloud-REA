import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import type { FileItem, FolderListing } from '@dainas/shared-types';
import { call } from '../helpers/machine';
import { Device, type Line, onServer, startLine } from '../helpers/device';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

/** Third review: the fixes in choosing folders. All but the controls failed with the code that was reviewed. */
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


const names = async (d: Device) => Object.keys(await d.tree());
const patch = (p: Person, id: string, body: object) => call(p, 'patch', `/files/${id}`, body).expect(200);
const times = async (d: Device, n: number) => { let out = ''; for (let i = 0; i < n; i += 1) { const r = await d.sync(['--verbose']); out += `\n--- ${r.code ?? r.signal}\n${r.out}`; } return out; };
/** Which of the two pictures is still here after the program was ended. */
const left = async (d: Device) => (await names(d)).find((n) => n.endsWith('.jpg'))!;

it('T1 somebody puts a file into a new folder inside the one that is to be left out', async () => {
  const [tom, , b] = await filled();
  const photos = await item(tom, 'photos');
  const made = (await call(tom, 'post', '/files/folders', { parentId: photos.id, name: '2027' })).body as FileItem;
  expect(made.id).toBeTruthy();
  await patch(tom, (await item(tom, 'top.txt')).id, { parentId: made.id });
  await choose(b, '--leave-out', 'photos', '--yes');
  const said = await times(b, 4);
  expect(await names(b), said).toEqual(['work/', 'work/plan.txt']);
  expect(Object.keys(await onServer(tom))).toContain('photos/2027/top.txt');
}, 100_000);

it('T1b control: the same into a folder that is known here', async () => {
  const [tom, , b] = await filled();
  await patch(tom, (await item(tom, 'top.txt')).id, { parentId: (await item(tom, 'photos')).id });
  await choose(b, '--leave-out', 'photos', '--yes');
  const said = await times(b, 4);
  expect(await names(b), said).toEqual(['work/', 'work/plan.txt']);
}, 100_000);

it('T2 ended while leaving out, taken in, one look at an unreadable folder', async () => {
  const [tom, , b] = await filled();
  const before = await onServer(tom);
  await choose(b, '--leave-out', 'photos', '--yes');
  expect((await b.sync([], { DAINAS_SYNC_FAULT: 'after-trash:1' })).signal).toBe('SIGABRT');
  expect(await choose(b, '--take-in', 'photos')).toContain('0 ');
  await fs.chmod(b.path('photos'), 0);
  let said = await times(b, 1);
  await fs.chmod(b.path('photos'), 0o755);
  said += await times(b, 2);
  expect(await onServer(tom), said).toEqual(before);
}, 100_000);

it('T3 ended while leaving out, then a picture is moved out of the folder to keep it', async () => {
  const [tom, , b] = await filled();
  await choose(b, '--leave-out', 'photos', '--yes');
  expect((await b.sync([], { DAINAS_SYNC_FAULT: 'after-trash:1' })).signal).toBe('SIGABRT');
  await fs.rename(b.path(await left(b)), b.path('work/keep.jpg'));
  const said = await times(b, 2);
  expect(await names(b), said).toEqual(['top.txt', 'work/', 'work/keep.jpg', 'work/plan.txt']);
  expect(Object.keys(await onServer(tom))).toContain('work/keep.jpg');
}, 100_000);

const many = async () => {
  const [tom, a, b] = await two();
  for (let i = 0; i < 150; i += 1) await a.write(`photos/${i}.jpg`, `picture ${i}`);
  await a.write('work/w.txt', 'w');
  await a.ok();
  await b.ok();
  return [tom, a, b] as const;
};
/** Does something at the moment in which a part of the pictures has left; the program stands still meanwhile. */
const meanwhile = (d: Device, act: () => Promise<unknown>) => {
  let did = false;
  return d.sync(['--verbose'], {}, (child) => {
    const look = setInterval(async () => {
      const n = (await fs.readdir(d.path('photos')).catch(() => [])).filter((x) => x.endsWith('.jpg')).length;
      if (n < 130 && !did) {
        did = true;
        clearInterval(look);
        child.kill('SIGSTOP');
        await act().finally(() => child.kill('SIGCONT'));
      }
    }, 2);
    child.on('close', () => clearInterval(look));
  }).then((r) => { expect(did).toBe(true); return r; });
};

it('T3b the same without any end: moved out while the others leave', async () => {
  const [, , b] = await many();
  await choose(b, '--leave-out', 'photos', '--yes');
  let which = '';
  const r = await meanwhile(b, async () => {
    which = (await fs.readdir(b.path('photos')))[0]!;
    await fs.rename(b.path('photos', which), b.path('work/keep.jpg'));
  });
  expect(which).not.toBe('');
  const said = r.out.slice(-1500) + (await times(b, 1));
  expect(await names(b), said).toContain('work/keep.jpg');
}, 100_000);

it('T4 a download ends in the folder while it leaves', async () => {
  const [tom, , b] = await many();
  await b.write('photos/film.part', 'half a film');
  await b.ok();
  await choose(b, '--leave-out', 'photos', '--yes');
  const r = await meanwhile(b, async () => {
    await fs.rename(b.path('photos/film.part'), b.path('photos/film.mkv'));
    await fs.writeFile(b.path('photos/letter.txt'), 'written now');
  });
  const said = r.out.slice(-1500) + (await times(b, 1));
  const [here, there] = [Object.values(await b.tree()), Object.values(await onServer(tom))];
  expect([...here, ...there], `${said}\ntrash: ${(await b.trash()).filter((x) => !x.startsWith('picture'))}`).toContain('written now');
}, 100_000);

it('T4b control: the same without a *.part', async () => {
  const [tom, , b] = await many();
  await choose(b, '--leave-out', 'photos', '--yes');
  await meanwhile(b, () => fs.writeFile(b.path('photos/letter.txt'), 'written now'));
  await times(b, 1);
  expect([...Object.values(await b.tree()), ...Object.values(await onServer(tom))]).toContain('written now');
}, 100_000);

it('T5 a new folder takes the name of one that takes the name of what is in the new one', async () => {
  const [tom, , b] = await two();
  await b.write('Project/p.txt', 'p');
  await b.write('Archive/a.txt', 'a');
  await b.ok();
  await fs.mkdir(b.path('new'));
  await fs.rename(b.path('Archive'), b.path('new/Archive'));
  await fs.rename(b.path('Project'), b.path('Archive'));
  await fs.rename(b.path('new'), b.path('project'));
  await b.write('project/fresh.txt', 'fresh');
  const said = await times(b, 3);
  expect(await onServer(tom), said).toEqual(await b.tree());
}, 100_000);

it('T5b two new folders, each with the name of what lies in the other', async () => {
  const [tom, , b] = await two();
  await b.write('x/p.txt', 'p');
  await b.write('y/a.txt', 'a');
  await b.ok();
  await fs.mkdir(b.path('n1'));
  await fs.mkdir(b.path('n2'));
  await fs.rename(b.path('x'), b.path('n1/x'));
  await fs.rename(b.path('y'), b.path('n2/y'));
  await fs.rename(b.path('n1'), b.path('Y'));
  await fs.rename(b.path('n2'), b.path('X'));
  const said = await times(b, 3);
  expect(await onServer(tom), said).toEqual(await b.tree());
}, 100_000);

it('T6 a new folder "Photos" gets the files of "photos", which is deleted', async () => {
  const [tom, , b] = await filled();
  await fs.mkdir(b.path('Photos'));
  await fs.rename(b.path('photos/2025'), b.path('Photos/2025'));
  await fs.rm(b.path('photos'), { recursive: true });
  await b.write('Photos/fresh.txt', 'fresh');
  const said = await times(b, 3);
  expect(await onServer(tom), said).toEqual(await b.tree());
}, 100_000);

it('T8 left out while its files are being fetched', async () => {
  const [tom, a] = await two();
  for (let i = 0; i < 150; i += 1) await a.write(`photos/${i}.jpg`, `picture ${i}`);
  await a.ok();
  const c = await Device.connect(server, line, tom, 'small');
  devices.push(c);
  line.requests.length = 0;
  const count = () => line.requests.filter((r) => r.endsWith('/content')).length;
  const run = c.sync();
  while (count() < 10) await new Promise((r) => setTimeout(r, 2));
  expect(await choose(c, '--leave-out', 'photos', '--yes')).toContain('0 ');
  const then = count();
  await run;
  expect(count() - then, `${then} were fetched before the choice`).toBeLessThan(20);
}, 100_000);

it('T9 autostart --off for a folder that is gone, written with / at the end or with ..', async () => {
  const [, a] = await two();
  const dir = await fs.mkdtemp(path.join(path.dirname(a.folder), 'dainas-rev3-'));
  try {
    await fs.writeFile(path.join(dir, 'secret-tool'), '#!/bin/sh\necho key\n', { mode: 0o755 });
    await fs.writeFile(path.join(dir, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const env = { PATH: `${dir}:${process.env['PATH']}`, HOME: dir };
    for (const given of [`${a.folder}/`, `${dir}/../${path.basename(a.folder)}`]) {
      expect(await a.start(['autostart', `${a.folder}/`], env)).toMatchObject({ code: 0 });
      await fs.rename(a.folder, `${a.folder}-moved`);
      const off = await a.start(['autostart', given, '--off'], env);
      await fs.rename(`${a.folder}-moved`, a.folder);
      expect(off.code, `${given} ${off.out}`).toBe(0);
    }
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}, 60_000);

it('T5c the same with files: a new folder has the name that a file had', async () => {
  const [tom, , b] = await two();
  await b.write('report', 'r');
  await b.write('old', 'o');
  await b.ok();
  await fs.mkdir(b.path('new'));
  await fs.rename(b.path('old'), b.path('new/old'));
  await fs.rename(b.path('report'), b.path('old'));
  await fs.rename(b.path('new'), b.path('report'));
  await b.write('report/fresh.txt', 'fresh');
  const said = await times(b, 3);
  expect(await onServer(tom), said).toEqual(await b.tree());
}, 100_000);

it('T4c control: a picture is changed while the folder leaves', async () => {
  const [tom, , b] = await many();
  await choose(b, '--leave-out', 'photos', '--yes');
  await meanwhile(b, async () => fs.writeFile(b.path('photos', (await fs.readdir(b.path('photos')))[0]!), 'changed now'));
  await times(b, 1);
  expect([...Object.values(await b.tree()), ...Object.values(await onServer(tom))]).toContain('changed now');
}, 100_000);

it('T10 autostart a second time, while the service runs', async () => {
  const [, a] = await two();
  const dir = await fs.mkdtemp(path.join(path.dirname(a.folder), 'dainas-rev3-'));
  try {
    await fs.writeFile(path.join(dir, 'secret-tool'), '#!/bin/sh\necho key\n', { mode: 0o755 });
    await fs.writeFile(path.join(dir, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const env = { PATH: `${dir}:${process.env['PATH']}`, HOME: dir };
    expect(await a.start(['autostart', a.folder], env)).toMatchObject({ code: 0 });
    // What systemd would do
    let said = '';
    const service = a.start(['run', a.folder, '--token-stdin', '--interval', '600'], {}, (c) => c.stdout!.on('data', (x: Buffer) => (said += String(x))));
    const child = a.started.at(-1)!;
    await expect.poll(() => said, { timeout: 10_000 }).toContain('In step');
    const again = await a.start(['autostart', a.folder], env);
    child.kill('SIGTERM');
    await service;
    expect(again.out).not.toContain('in another place');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
}, 60_000);
