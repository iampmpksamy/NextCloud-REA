import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FileItem, FolderListing } from '@dainas/shared-types';
import { call, put } from '../helpers/machine';
import { Device, type Line, onServer, startLine } from '../helpers/device';
import { startServer, type TestServer } from '../helpers/test-server';

/**
 * A guest who may only look changes everything in the folder in any order, while the owner works in it and the program
 * is ended. Nothing of the guest may reach the server, nothing that the guest wrote may be lost, and in the end
 * everything of the owner is there. SEED and ROUNDS repeat or lengthen a run.
 */
const SEEDS = process.env['SEED'] ? [Number(process.env['SEED'])] : [1, 2, 3, 4];
const ROUNDS = Number(process.env['ROUNDS'] ?? 20);
const NAMES = ['a', 'b', 'c', 'd.txt', 'e.txt', 'F.txt', 'f.txt'];
let server: TestServer;
let line: Line;
beforeAll(async () => {
  server = await startServer({ people: ['admin', ...SEEDS.flatMap((s) => [`o${s}`, `g${s}`])] });
  line = await startLine(server);
}, 60_000);
afterAll(async () => {
  await line.close();
  await server.close();
});

it.concurrent.each(SEEDS)('a guest who may only look changes nothing and loses nothing (seed %i)', async (seed) => {
  let thrown = 0;
  const roll = (sides: number) => crypto.createHash('sha256').update(`${seed}:${(thrown += 1)}`).digest().readUInt32BE(0) % sides;
  const some = <T>(list: T[]): T | undefined => list[roll(Math.max(1, list.length))];
  const [owner, guest] = [await server.signIn(`o${seed}`), await server.signIn(`g${seed}`)];
  const top = String((await call(owner, 'post', '/files/folders', { parentId: null, name: 'Look' }).expect(201)).body.id);
  await call(owner, 'post', '/shares', { kind: 'person', itemId: top, userId: guest.id, rights: 'view' }).expect(201);
  const d = await Device.connect(server, line, guest, 'guest', ['--shared', 'Look']);
  const log: string[] = [];
  const wrote = new Set<string>();
  // Moved away, and then something new was written in the old place: that one counts as the file, the other as a copy
  const movedFrom = new Map<string, string>();
  const copies = new Set<string>();
  let made = 0;
  const all = async (id = top): Promise<FileItem[]> => {
    const { items } = (await call(owner, 'get', `/files?folder=${id}`).expect(200)).body as FolderListing;
    return [...items, ...(await Promise.all(items.filter((i) => i.kind === 'folder').map((i) => all(i.id)))).flat()];
  };
  const own = async () => {
    const items = await all();
    const [item, into] = [some(items), some([top, ...items.filter((i) => i.kind === 'folder').map((i) => i.id)])!];
    const name = some(NAMES)!;
    const what = roll(6);
    const res =
      what === 0
        ? await call(owner, 'post', '/files/folders', { parentId: into, name })
        : what < 3 || !item
          ? await put(owner, name, `owner ${(made += 1)}`, { parentId: into }).then(() => ({ status: 200 }), () => ({ status: 409 }))
          : what === 3
            ? await call(owner, 'delete', `/files/${item.id}`)
            : await call(owner, 'patch', `/files/${item.id}`, { parentId: into, name });
    log.push(`owner: ${what} ${name} ${item?.name} ${res.status}`);
  };
  const change = async () => {
    const names = Object.keys(await d.tree());
    const [files, folders] = [names.filter((n) => !n.endsWith('/')), ['', ...names.filter((n) => n.endsWith('/'))]];
    const [file, folder, to] = [some(files), some(folders.slice(1)), path.posix.join(some(folders)!, some(NAMES)!)];
    const there = await fs.lstat(d.path(to)).then(() => true, () => false);
    const text = `guest ${(made += 1)}`;
    const what = roll(7);
    let done = 'nothing';
    if (what < 2 && !there) {
      await d.write(to, text);
      wrote.add(text);
      if (movedFrom.has(to)) copies.add(movedFrom.get(to)!);
      done = `write ${to}`;
    } else if (what === 2 && file && !wrote.has(await d.read(file))) {
      await fs.writeFile(d.path(file), text);
      wrote.add(text);
      done = `change ${file}`;
    } else if (what === 3 && file && !there) {
      movedFrom.set(file, await d.read(file));
      await fs.rename(d.path(file), d.path(to));
      done = `move ${file} -> ${to}`;
    } else if (what === 4 && folder && !there && !to.startsWith(folder)) await fs.rename(d.path(folder), d.path(to)).then(() => (done = `move ${folder} -> ${to}`));
    else if (what === 5 && file && !wrote.has(await d.read(file))) await fs.rm(d.path(file)).then(() => (done = `rm ${file}`));
    else if (what === 6 && folder && !Object.entries(await d.tree()).some(([n, x]) => n.startsWith(folder) && wrote.has(x))) {
      await fs.rm(d.path(folder), { recursive: true }).then(() => (done = `rm -r ${folder}`));
    }
    log.push(`guest: ${done}`);
  };
  try {
    for (let round = 0; round < ROUNDS; round += 1) {
      for (let i = roll(3); i >= 0; i -= 1) await change();
      if (roll(2)) await own();
      const before = await onServer(owner, '', top);
      const kill = roll(4) === 0;
      const done = await d.sync(['--verbose'], {}, (child) => {
        if (kill) setTimeout(() => child.kill('SIGKILL'), 20 + roll(300));
      });
      log.push(`sync ${done.code ?? done.signal} ${done.out.trim().replace(/\n/g, ' | ')}`);
      if (done.code !== null) movedFrom.clear();
      expect(done.out).not.toContain('STUCK');
      expect(done.code).not.toBe(1);
      expect(await onServer(owner, '', top)).toEqual(before);
      const here = new Set([...Object.values(await d.tree()), ...(await d.trash()), ...Object.values(await d.tree('.dainas-sync/moving', true))]);
      expect([...wrote].filter((x) => !here.has(x))).toEqual([]);
    }
    const last = await d.sync(['--verbose']);
    log.push(`last ${last.code} ${last.out}`);
    const [here, there] = [await d.tree(), await onServer(owner, '', top)];
    expect([0, 3]).toContain(last.code);
    // Everything of the owner lies in its place, except where the guest wrote something into the file
    expect(Object.entries(there).filter(([n, x]) => here[n] !== x && !wrote.has(here[n] ?? ''))).toEqual([]);
    // And whatever else lies there is the guest's own
    expect(Object.entries(here).filter(([n, x]) => !(n in there) && !n.endsWith('/') && !wrote.has(x) && !copies.has(x))).toEqual([]);
  } catch (err) {
    console.log(`seed ${seed}\n${log.join('\n')}`);
    throw err;
  } finally {
    await d.remove();
  }
}, 200_000);
