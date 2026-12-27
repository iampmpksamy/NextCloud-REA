import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FileItem, FolderListing } from '@dainas/shared-types';
import { call } from '../helpers/machine';
import { Device, type Line, onServer, startLine } from '../helpers/device';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

const PEOPLE = Array.from({ length: 14 }, (_, i) => `p${i}`);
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
const choose = async (d: Device, ...more: string[]) => {
  const done = await d.start(['choose', d.folder, ...more]);
  return `${done.code} ${done.out}`;
};
beforeAll(async () => {
  server = await startServer({ people: ['admin', ...PEOPLE] });
  line = await startLine(server);
}, 60_000);
afterEach(async () => {
  for (const d of devices.splice(0)) await d.remove();
});
afterAll(async () => {
  await line.close();
  await server.close();
});
const files = { 'photos/2025/a.jpg': 'a', 'photos/2026/b.jpg': 'b', 'work/plan.txt': 'plan', 'top.txt': 'top' };
const filled = async () => {
  const [tom, a, b] = await two();
  for (const [n, text] of Object.entries(files)) await a.write(n, text);
  await a.ok();
  return [tom, a, b] as const;
};

describe('Choosing folders', () => {
  it('can happen before anything was fetched, and leaves the server and other computers alone', async () => {
    const [tom, a] = await filled();
    const c = await Device.connect(server, line, tom, 'small');
    devices.push(c);
    expect(await choose(c)).toBe('0 [x] photos  (2 files, 1 KB)\n[x] photos/2025  (1 files, 1 KB)\n[x] photos/2026  (1 files, 1 KB)\n[x] work  (1 files, 1 KB)\n');
    expect(await choose(c, '--leave-out', 'photos', '--yes')).toContain('Only the copy on this computer goes');
    line.requests.length = 0;
    await c.ok();
    expect(line.requests.filter((r) => r.endsWith('/content'))).toHaveLength(2);
    expect(await c.tree()).toEqual({ 'work/': '', 'work/plan.txt': 'plan', 'top.txt': 'top' });
    await a.write('photos/2026/new.jpg', 'new');
    await a.ok();
    await c.ok();
    expect(Object.keys(await c.tree())).toHaveLength(3);
    expect(await choose(c)).toContain('[ ] photos/2026  (2 files');
    expect(await choose(c, '--take-in', 'photos/2026')).toContain('“photos” above it is left out');
    expect(await choose(c, '--take-in', 'photos')).toContain('0 ');
    await c.ok();
    expect(await c.tree()).toEqual(await onServer(tom));
  });

  it('takes away only the copy here, asks before, and waits for what was not sent', async () => {
    const [tom, a, b] = await filled();
    await b.ok();
    const before = await onServer(tom);
    expect(await choose(b, '--leave-out', 'photos/2025')).toContain('1 '); // The answer from the input is no "yes"
    expect(await choose(b, '--leave-out', 'nowhere', '--yes')).toContain('There is no folder “nowhere”');
    await b.ok();
    expect(await b.tree()).toEqual(before);

    await b.write('photos/2025/changed here.jpg', 'not sent yet');
    await b.write('photos/2025/a.jpg', 'a, changed here');
    await choose(b, '--leave-out', 'photos/2025', '--yes');
    await b.sync();
    await b.ok();
    expect(Object.keys(await b.tree()).filter((n) => n.includes('2025'))).toEqual([]);
    expect(await onServer(tom)).toEqual({ ...before, 'photos/2025/a.jpg': 'a, changed here', 'photos/2025/changed here.jpg': 'not sent yet' });
    expect(await b.trash()).toEqual(expect.arrayContaining(['a, changed here', 'not sent yet']));
    await a.ok();
    expect(await a.tree()).toEqual(await onServer(tom));
  });

  it('goes by the folder and not by its name, whatever happens to it on the server', async () => {
    const [tom, a, b] = await filled();
    await b.ok();
    expect(await choose(b, '--leave-out', 'photos', '--yes')).toContain('0 ');
    await b.ok();
    const photos = await item(tom, 'photos');
    await call(tom, 'patch', `/files/${photos.id}`, { name: 'pictures', parentId: (await item(tom, 'work')).id }).expect(200);
    await b.ok();
    expect(Object.keys(await b.tree()).sort()).toEqual(['top.txt', 'work/', 'work/plan.txt']);
    // Something that is put in there leaves this computer
    await call(tom, 'patch', `/files/${(await item(tom, 'top.txt')).id}`, { parentId: photos.id }).expect(200);
    await b.ok();
    expect(Object.keys(await b.tree()).sort()).toEqual(['work/', 'work/plan.txt']);
    expect(await b.trash()).toEqual(['a', 'b', 'top']);
    // The folder around it is deleted here: what is not here is not deleted there
    await fs.rm(b.path('work'), { recursive: true });
    await b.sync();
    await b.sync();
    const all = Object.keys(await onServer(tom));
    expect(all).toEqual(expect.arrayContaining(['work/', 'work/pictures/', 'work/pictures/top.txt', 'work/pictures/2025/a.jpg']));
    expect(all).not.toContain('work/plan.txt');
    // The same name again is something else, and is named
    await b.write('work/pictures/other.txt', 'other');
    const said = await b.sync();
    expect(said.code).toBe(3);
    expect(said.out).toContain('was left out here');
    expect(await b.read('work/pictures/other.txt')).toBe('other');
    await a.ok();
  });

  it('survives being ended in the middle', async () => {
    const [tom, , b] = await filled();
    await b.ok();
    const before = await onServer(tom);
    await choose(b, '--leave-out', 'photos', '--yes');
    let ends = 0;
    for (let i = 0; i < 6; i += 1) {
      const done = await b.sync([], { DAINAS_SYNC_FAULT: 'after-trash:1' });
      if (done.signal === 'SIGABRT') ends += 1;
      else break;
    }
    expect(ends).toBeGreaterThan(1);
    await b.ok();
    expect(Object.keys(await b.tree()).sort()).toEqual(['top.txt', 'work/', 'work/plan.txt']);
    expect(await onServer(tom)).toEqual(before);
  });
});

it('notices a change here at once, long before the next look', async () => {
  const [tom, a] = await two();
  await a.write('sub/first.txt', 'first');
  const running = a.start(['run', a.folder, '--token-stdin', '--interval', '600', '--settle-ms', '40']);
  await expect.poll(async () => Object.keys(await onServer(tom))).toContain('sub/first.txt');
  await new Promise((r) => setTimeout(r, 500));
  await a.write('sub/second.txt', 'second');
  await expect.poll(async () => Object.keys(await onServer(tom))).toContain('sub/second.txt');
  await a.write('made later/third.txt', 'third');
  await expect.poll(async () => Object.keys(await onServer(tom))).toContain('made later/third.txt');
  await fs.rename(a.path('sub/first.txt'), a.path('made later/moved.txt'));
  await expect.poll(async () => Object.keys(await onServer(tom))).toContain('made later/moved.txt');
  a.started.at(-1)!.kill('SIGTERM');
  await running;
});

describe('With stand-ins for the programs of the desktop', () => {
  /** Notes what it is asked, and keeps one key, as the real ones do. */
  const desktop = async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dainas-desktop-'));
    await fs.writeFile(path.join(dir, 'secret-tool'), `#!/bin/sh\necho "secret-tool $*" >> "${dir}/log"\ncase "$1" in\n  store) shift 2; cat > "${dir}/key"; echo "$*" > "${dir}/for";;\n  lookup) shift; [ "$*" = "$(cat "${dir}/for")" ] && cat "${dir}/key";;\nesac\n`, { mode: 0o755 });
    await fs.writeFile(path.join(dir, 'systemctl'), `#!/bin/sh\necho "systemctl $*" >> "${dir}/log"\n`, { mode: 0o755 });
    return { dir, env: { PATH: `${dir}:${process.env['PATH']}`, HOME: dir }, log: () => fs.readFile(path.join(dir, 'log'), 'utf8') };
  };

  it('connects with a code, keeps the key in the keyring, and starts by itself', async () => {
    const [tom, a] = await two();
    const d = await desktop();
    const folder = path.join(d.dir, 'My files 100%');
    await fs.mkdir(folder);
    try {
      let said = '';
      const connecting = a.start(['connect', line.url, folder, '--name', 'desk'], d.env, (child) => child.stderr!.on('data', (x: Buffer) => (said += String(x))));
      await expect.poll(() => /[A-Z0-9]{4}-[A-Z0-9]{4}\s*\n/.exec(said)?.[0]).toBeTruthy();
      const code = /\n\s+([A-Z0-9]{4}-[A-Z0-9]{4})\s*\n/.exec(said)![1]!;
      await call(tom, 'post', `/devices/login/${code}/approve`).expect(204);
      expect(await connecting).toMatchObject({ code: 0 });
      const key = await fs.readFile(path.join(d.dir, 'key'), 'utf8');
      expect(key.length).toBeGreaterThan(20);
      expect(await d.log()).not.toContain(key); // Other programs can read arguments
      await fs.writeFile(path.join(folder, 'x.txt'), 'x');
      expect(await a.start(['run', folder, '--once', '--settle-ms', '40'], d.env)).toMatchObject({ code: 0 });
      expect(await onServer(tom)).toEqual({ 'x.txt': 'x' });

      expect((await a.start(['autostart', folder], d.env)).out).toContain('starts with your sign-in');
      const units = path.join(d.dir, '.config/systemd/user');
      const [unit] = await fs.readdir(units);
      expect(await fs.readFile(path.join(units, unit!), 'utf8')).toContain(`run "${folder.replace('%', '%%')}"`);
      expect(await d.log()).toContain(`systemctl --user enable --now ${unit}`);
      expect((await a.start(['autostart', folder, '--off'], d.env)).code).toBe(0);
      expect(await fs.readdir(units)).toEqual([]);

      // Somebody changes the notes in the folder: the key is not given to another server
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(path.join(folder, '.dainas-sync/journal.db'));
      db.exec(`UPDATE meta SET value = 'http://127.0.0.1:1' WHERE key = 'server'`);
      db.close();
      expect(await a.start(['run', folder, '--once'], d.env)).toMatchObject({ code: 1, out: expect.stringContaining('There is no key for this folder') });
    } finally {
      await fs.rm(d.dir, { recursive: true, force: true });
    }
  });
});
