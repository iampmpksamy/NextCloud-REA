import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FileItem, FolderListing } from '@dainas/shared-types';
import { call, sha } from '../helpers/machine';
import { Device, type Line, onServer, startLine } from '../helpers/device';
import { startServer, type TestServer } from '../helpers/test-server';

/**
 * As random.test.ts, and the third computer leaves out folders and takes them in again, by the second reviewer.
 * Three computers and a browser change the same few files and folders in any order, while the programs are ended.
 * Afterwards all have to be the same, and nothing may be gone that ever lay in a folder when a program came to
 * its end there. What it could not send, and named, is the matter of the person. SEED and ROUNDS repeat or lengthen a run.
 */
const SEEDS = process.env['SEED'] ? [Number(process.env['SEED'])] : [1, 2, 3, 4, 5, 6];
const ROUNDS = Number(process.env['ROUNDS'] ?? 25);
let server: TestServer;
let line: Line;
beforeAll(async () => {
  server = await startServer({ people: ['admin', ...SEEDS.map((s) => `r${s}`)] });
  line = await startLine(server);
}, 60_000);
afterAll(async () => {
  await line.close();
  await server.close();
});

/** With every second seed nobody deletes anything. Then nothing may be in the trash of the server afterwards. */
const keeps = (seed: number) => seed % 2 === 0;
const MORE = ['--allow-deletes', '--verbose'];

/** Always the same numbers for the same seed. */
function dice(seed: number) {
  let n = 0;
  return (sides: number) => crypto.createHash('sha256').update(`${seed}:${(n += 1)}`).digest().readUInt32BE(0) % sides;
}

it.concurrent.each(SEEDS)('three computers end up the same, whatever happens (seed %i)', async (seed) => {
  const roll = dice(seed);
  const tom = await server.signIn(`r${seed}`);
  const devices = await Promise.all(['one', 'two', 'three'].map((n) => Device.connect(server, line, tom, n)));
  const log: string[] = [];
  const seen = new Set<string>();
  const some = <T>(list: T[]): T | undefined => list[roll(Math.max(1, list.length))];
  const NAMES = ['a', 'b', 'c', 'd.txt', 'e.txt', 'F.txt', 'f.txt', 'g'];
  let made = 0;

  const onDisk = async (d: Device) => {
    const all = Object.keys(await d.tree());
    return { files: all.filter((n) => !n.endsWith('/')), folders: ['', ...all.filter((n) => n.endsWith('/'))] };
  };
  const change = async (d: Device) => {
    const { files, folders } = await onDisk(d);
    const [file, folder, to] = [some(files), some(folders.slice(1)), path.posix.join(some(folders)!, some(NAMES)!)];
    const what = roll(10);
    const act = async (name: string, work: () => Promise<unknown>) => {
      // As a person would see it: that name is taken, or it does not go there
      const done = await work().then(() => 'ok', (e: NodeJS.ErrnoException) => e.code ?? String(e));
      log.push(`${d.name}: ${name} ${done}`);
    };
    const free = async (p: string) => {
      if (await fs.lstat(d.path(p)).then(() => true, () => false)) throw Object.assign(new Error(), { code: 'TAKEN' });
    };
    const text = () => `${seed}/${(made += 1)} ${'.'.repeat(roll(50))}`;
    if (what < 3) await act(`write ${to}`, async () => fs.writeFile(d.path(to), text()));
    else if (what === 3) await act(`mkdir ${to}`, () => fs.mkdir(d.path(to)));
    else if (what < 6 && file) await act(`change ${file}`, () => fs.writeFile(d.path(file), text()));
    else if (what === 6 && file) await act(`move ${file} -> ${to}`, async () => (await free(to), fs.rename(d.path(file), d.path(to))));
    else if (what === 7 && folder) await act(`move ${folder} -> ${to}`, async () => (await free(to), fs.rename(d.path(folder), d.path(to))));
    else if (what === 8 && file && !keeps(seed)) await act(`rm ${file}`, () => fs.rm(d.path(file)));
    else if (what === 9 && folder && !keeps(seed) && roll(2)) await act(`rm -r ${folder}`, () => fs.rm(d.path(folder), { recursive: true }));
  };
  const browser = async () => {
    const all: FileItem[] = [];
    const below = async (id: string | null): Promise<void> => {
      for (const i of ((await call(tom, 'get', `/files${id ? `?folder=${id}` : ''}`).expect(200)).body as FolderListing).items) {
        all.push(i);
        if (i.kind === 'folder') await below(i.id);
      }
    };
    await below(null);
    const [item, into] = [some(all), some([null, ...all.filter((i) => i.kind === 'folder').map((i) => i.id)])];
    if (!item) return;
    const res = await (roll(4) === 0 && !keeps(seed)
      ? call(tom, 'delete', `/files/${item.id}`)
      : call(tom, 'patch', `/files/${item.id}`, { parentId: into ?? null, name: some(NAMES)! }));
    log.push(`browser: ${item.name} ${res.status}`);
  };
  /** What the program will find. */
  const contents = async (d: Device) => Object.entries(await d.tree()).filter(([name]) => !name.endsWith('/')).map(([, text]) => text);

  try {
    for (let round = 0; round < ROUNDS; round += 1) {
      for (let i = roll(4); i >= 0; i -= 1) await change(some(devices)!);
      if (roll(3) === 0) await browser();
      const d = some(devices)!;
      const before = await contents(d);
      const trouble = roll(4);
      if (roll(2) === 0) {
        const c = devices[2]!;
        const list = await c.start(['choose', c.folder]);
        const lines = [...list.out.matchAll(/^\[(.)\] (.*) {2}\(\d+ files/gm)];
        const pick = some(lines);
        if (pick) {
          const r = await c.start(['choose', c.folder, pick[1] === 'x' ? '--leave-out' : '--take-in', pick[2]!, '--yes']);
          log.push(`three: choose ${pick[1] === 'x' ? 'out' : 'in'} ${pick[2]} ${r.code} ${r.out.trim()}`);
        }
      }
      const done = await d.sync(MORE, {}, (child) => {
        if (trouble === 0) setTimeout(() => child.kill('SIGKILL'), 20 + roll(400));
      });
      log.push(`${d.name}: sync ${done.code ?? done.signal} ${done.out.trim().replace(/\n/g, ' | ')}`);
      if (done.code === 1 || done.out.includes('STUCK')) throw new Error(`${d.name}: ${done.out.slice(-3000)}`);
      if (done.code === 0) for (const text of before) seen.add(text);
      // While the others change something
      if (roll(3) === 0) {
        const late = some(devices)!;
        // The test may look for a file that the program has just moved
        await Promise.all([some(devices)!.sync(MORE), change(late).catch((e: NodeJS.ErrnoException) => log.push(`${late.name}: too late ${e.code}`))]);
      }
    }
    for (const d of devices) for (const text of await contents(d)) seen.add(text);
    // Names that differ only in capital letters stay where they are, so they get other ones first
    const settle = async (d: Device) => {
      const { files, folders } = await onDisk(d);
      const all = [...files, ...folders].map((x) => x.replace(/\/$/, '')).sort();
      const twice = all.filter((x, i) => all.findIndex((y) => y.toLowerCase() === x.toLowerCase() && path.dirname(y) === path.dirname(x)) < i);
      for (const n of twice.sort((x, y) => y.length - x.length)) await fs.rename(d.path(n), d.path(`${n}-${d.name}${(made += 1)}`));
    };
    for (let i = 0; i < 5; i += 1) {
      const c = devices[2]!;
      for (let again = true; again;) {
        again = false;
        const list = await c.start(['choose', c.folder]);
        for (const m of list.out.matchAll(/^\[ \] (.*) {2}\(\d+ files/gm)) {
          const r = await c.start(['choose', c.folder, '--take-in', m[1]!]);
          log.push(`three: end in ${m[1]} ${r.code} ${r.out.trim()}`);
          if (r.code === 0) again = true;
        }
      }
      for (const d of devices) {
        await settle(d);
        const done = await d.sync(MORE);
        log.push(`end, ${d.name}: ${done.code} ${done.out.trim().replace(/\n/g, ' | ')} ${Object.keys(await d.tree()).join(' ')}`);
      }
      log.push(`end, server: ${Object.keys(await onServer(tom)).join(' ')}`);
    }
    const all = await onServer(tom);
    for (const d of devices) {
      const last = await d.sync(MORE);
      log.push(`last, ${d.name}: ${last.out}`);
      expect(last.code, last.out).toBe(0);
      expect(await d.tree(), d.name).toEqual(all);
      expect(await fs.readdir(d.path('.dainas-sync', 'moving'))).toEqual([]);
    }
    if (keeps(seed)) {
      const t = await server.storage.pool.query(`SELECT n.name FROM nodes n JOIN spaces s ON s.id = n.space_id WHERE s.person_id = $1 AND n.trashed_at IS NOT NULL`, [tom.id]);
      expect(t.rows).toEqual([]);
    }
    const { rows } = await server.storage.pool.query('SELECT hash FROM blobs');
    const stored = new Set(rows.map((r) => String(r.hash)));
    const thrown = new Set((await Promise.all(devices.map((d) => d.trash()))).flat());
    expect([...seen].filter((text) => !stored.has(sha(Buffer.from(text))) && !thrown.has(text))).toEqual([]);
    expect(seen.size).toBeGreaterThan(ROUNDS / 3);
  } catch (err) {
    console.log(`seed ${seed}\n${log.join('\n')}`);
    throw err;
  } finally {
    for (const d of devices) await d.remove();
  }
}, 280_000);
