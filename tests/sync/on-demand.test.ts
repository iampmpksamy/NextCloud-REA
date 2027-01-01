import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FolderListing } from '@dainas/shared-types';
import { call, put } from '../helpers/machine';
import { Device, type Line, onServer, startLine } from '../helpers/device';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

/** Files that come when somebody opens them. Only a real Windows has what this needs; Wine has not. */
const PEOPLE = Array.from({ length: 9 }, (_, i) => `p${i}`);
let server: TestServer;
let line: Line;
let next = 0;
const devices: Device[] = [];
const fetched = () => line.requests.filter((r) => r.endsWith('/content')).length;
const large = Buffer.from(Array.from({ length: 3_000_017 }, (_, i) => i % 253));
const sum = (b: Buffer) => createHash('sha256').update(b).digest('hex');
/** Names and sizes, without reading anything. */
const names = async (d: Device) => {
  const all: Record<string, number> = {};
  for (const e of await fs.readdir(d.folder, { recursive: true, withFileTypes: true })) {
    const at = `${e.parentPath}\\${e.name}`.slice(d.folder.length + 1).replaceAll('\\', '/');
    if (!at.startsWith('.dainas-sync') && !e.isDirectory()) all[at] = (await fs.stat(d.path(at))).size;
  }
  return all;
};
const until = async (is: () => Promise<boolean>) => {
  for (let i = 0; i < 200; i++) {
    if (await is().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('It did not happen.');
};
const items = async (p: Person) => ((await call(p, 'get', '/files').expect(200)).body as FolderListing).items;
/** One computer with everything, and one on which files come when they are opened. */
const two = async () => {
  const tom = await server.signIn(PEOPLE[next++]!);
  const a = await Device.connect(server, line, tom, 'laptop');
  const b = await Device.connect(server, line, tom, 'small');
  devices.push(a, b);
  await a.write('large.bin', large);
  for (const n of ['one', 'two', 'three', 'four', 'five']) await a.write(`texts/${n}.txt`, n);
  await a.write('empty.txt', '');
  await a.ok();
  const on = await b.start(['on-demand', b.folder, '--on']);
  expect(on.out).toContain('New files come when somebody opens them');
  line.requests.length = 0;
  await b.ok();
  return [tom, a, b] as const;
};
/** Runs until `stop`. */
const runs = async (d: Device) => {
  let out = '';
  let child: Parameters<NonNullable<Parameters<Device['start']>[2]>>[0];
  const end = d.start(['run', d.folder, '--token-stdin', '--settle-ms', '100', '--interval', '1'], {}, (c) => {
    child = c;
    c.stdout!.on('data', (x: Buffer) => (out += String(x)));
  });
  await until(async () => out.includes('In step'));
  return async () => {
    child.kill();
    await end;
  };
};
const ALL = { 'large.bin': large.length, 'texts/one.txt': 3, 'texts/two.txt': 3, 'texts/three.txt': 5, 'texts/four.txt': 4, 'texts/five.txt': 4, 'empty.txt': 0 };

describe.skipIf(process.platform !== 'win32')('Files that come when they are opened', () => {
  beforeAll(async () => {
    server = await startServer({ people: ['admin', ...PEOPLE] });
    line = await startLine(server);
  }, 60_000);
  afterEach(async () => {
    line.trouble = () => null;
    for (const d of devices.splice(0)) await d.remove();
  });
  afterAll(async () => {
    await line?.close();
    await server?.close();
  });

  it('are there with their names and sizes, and only what is opened comes', async () => {
    const [, , b] = await two();
    expect(await names(b)).toEqual(ALL);
    expect(fetched()).toBe(0);
    const stop = await runs(b);
    expect(await b.read('texts/one.txt')).toBe('one');
    expect(fetched()).toBe(1);
    expect(sum(await fs.readFile(b.path('large.bin')))).toBe(sum(large));
    const before = fetched();
    expect(sum(await fs.readFile(b.path('large.bin')))).toBe(sum(large));
    expect(await b.read('empty.txt')).toBe('');
    await stop();
    await b.ok();
    expect(fetched()).toBe(before);
    expect(await names(b)).toEqual(ALL);
    // What was opened stays. The rest cannot come without the program, and that is an error at once
    expect(await b.read('texts/one.txt')).toBe('one');
    const began = Date.now();
    await expect(b.read('texts/two.txt')).rejects.toThrow();
    expect(Date.now() - began).toBeLessThan(20_000);
  }, 120_000);

  it('can be renamed, moved, changed and deleted, and the server learns it', async () => {
    const [tom, a, b] = await two();
    const stop = await runs(b);
    await fs.rename(b.path('texts', 'two.txt'), b.path('moved.txt'));
    await fs.rm(b.path('texts', 'three.txt'));
    await until(async () => 'moved.txt' in (await onServer(tom)) && !('texts/three.txt' in (await onServer(tom))));
    expect(fetched()).toBe(0);
    await fs.appendFile(b.path('texts', 'four.txt'), ' and more');
    await fs.writeFile(b.path('texts', 'five.txt'), 'new!');
    await until(async () => (await onServer(tom))['texts/five.txt'] === 'new!' && (await onServer(tom))['texts/four.txt'] === 'four and more');
    await stop();
    await a.ok();
    await b.ok();
    expect(await a.tree()).toEqual({ 'empty.txt': '', 'large.bin': expect.any(String), 'moved.txt': 'two', 'texts/': '', 'texts/one.txt': 'one', 'texts/four.txt': 'four and more', 'texts/five.txt': 'new!' });
    expect(await b.read('texts/four.txt')).toBe('four and more');
  }, 120_000);

  it('follow the server: what is not here stays away, and what is here stays here', async () => {
    const [tom, a, b] = await two();
    const stop = await runs(b);
    expect(await b.read('texts/one.txt')).toBe('one');
    await stop();
    await a.write('texts/one.txt', 'one, newer');
    await a.write('texts/two.txt', 'two, newer');
    await fs.rm(a.path('texts', 'three.txt'));
    await a.ok();
    line.requests.length = 0;
    await b.ok();
    expect(fetched()).toBe(1);
    expect(await b.read('texts/one.txt')).toBe('one, newer');
    expect(await names(b)).toEqual({ ...ALL, 'texts/one.txt': 10, 'texts/two.txt': 10, 'texts/three.txt': undefined });
    // Only content lies in the trash, no empty names
    const trash = [];
    for (const e of await fs.readdir(b.path('.dainas-sync', 'trash'), { recursive: true, withFileTypes: true })) if (!e.isDirectory()) trash.push(await fs.readFile(`${e.parentPath}\\${e.name}`, 'utf8'));
    expect(trash).toEqual(['one']);
    const again = await runs(b);
    expect(await b.read('texts/two.txt')).toBe('two, newer');
    await again();
    expect(Object.keys(await onServer(tom))).toHaveLength(7);
  }, 120_000);

  it('say an error when the line breaks or the content is wrong, and come later', async () => {
    const [, , b] = await two();
    const stop = await runs(b);
    line.trouble = (r) => (r.url!.includes('/content') ? 'half' : null);
    await expect(fs.readFile(b.path('large.bin'))).rejects.toThrow();
    line.trouble = () => null;
    expect(sum(await fs.readFile(b.path('large.bin')))).toBe(sum(large));
    await stop();
  }, 120_000);

  it('give their space back, but never with a change that is not on the server', async () => {
    const [tom, , b] = await two();
    const stop = await runs(b);
    for (const n of ['one', 'two']) await b.read(`texts/${n}.txt`);
    await b.write('texts/mine.txt', 'mine');
    await until(async () => 'texts/mine.txt' in (await onServer(tom)));
    expect((await b.start(['free', b.path('texts'), '--token-stdin'])).out).toContain('another dainas-sync');
    await stop();
    await b.ok();
    await b.write('texts/two.txt', 'TWO');
    // Nobody knows what the server has: nothing goes
    line.trouble = () => 'before';
    expect((await b.start(['free', b.path('texts'), '--token-stdin'])).code).toBe(1);
    line.trouble = () => null;
    expect(await b.read('texts/mine.txt')).toBe('mine');
    const freed = await b.start(['free', b.path('texts'), '--token-stdin']);
    expect(freed.out).toContain('2 files are on the server only now.');
    expect(freed.out).toContain('two.txt: it has changes that are not on the server');
    expect(freed.code).toBe(3);
    expect(await b.read('texts/two.txt')).toBe('TWO');
    await expect(b.read('texts/mine.txt')).rejects.toThrow();
    line.requests.length = 0;
    await b.ok();
    expect(fetched()).toBe(0);
    expect((await onServer(tom))['texts/two.txt']).toBe('TWO');
    const again = await runs(b);
    expect(await b.read('texts/mine.txt')).toBe('mine');
    await again();
  }, 120_000);

  it('all come back when nobody wants that any more', async () => {
    const [tom, , b] = await two();
    expect((await b.start(['on-demand', b.folder, '--off'])).out).toContain('All files are kept');
    await b.ok();
    await b.ok();
    expect(sum(await fs.readFile(b.path('large.bin')))).toBe(sum(large));
    expect(await b.read('texts/five.txt')).toBe('five');
    expect(Object.keys(await onServer(tom))).toHaveLength(8);
    expect((await b.start(['free', b.path('texts'), '--token-stdin'])).out).toContain('All files of this folder are to be on this computer');
  }, 120_000);

  it('are not deleted on the server when Windows forgets about the folder', async () => {
    const [tom, , b] = await two();
    const done = spawnSync('powershell', ['-NoProfile', '-Command', `Add-Type -Namespace W -Name C -MemberDefinition '[DllImport("cldapi.dll", CharSet=CharSet.Unicode)] public static extern int CfUnregisterSyncRoot(string p);'; [W.C]::CfUnregisterSyncRoot('${b.folder}')`]);
    expect(String(done.stdout).trim()).toBe('0');
    expect(Object.keys(await names(b))).not.toContain('large.bin');
    await b.ok();
    await b.ok();
    expect(await names(b)).toEqual(ALL);
    expect(Object.keys(await onServer(tom))).toHaveLength(8);
  }, 120_000);

  it('can be opened before anything else has reached the server, and are freed only if it has the same', async () => {
    const [tom, , b] = await two();
    line.trouble = (r) => (r.url!.includes('/content') ? null : 'before');
    const waits = b.start(['run', b.folder, '--token-stdin'], {}, (c) => setTimeout(() => c.kill(), 8000));
    await until(async () => (await b.read('texts/one.txt')) === 'one');
    await waits;
    line.trouble = () => null;
    const { id, versionId } = (await items(tom)).find((i) => i.name === 'large.bin')!;
    const again = await runs(b);
    expect(sum(await fs.readFile(b.path('large.bin')))).toBe(sum(large));
    await again();
    await put(tom, 'large.bin', 'small now', { fileId: id, replaces: versionId });
    const freed = await b.start(['free', b.path('large.bin'), '--token-stdin']);
    expect(freed.out).toContain('the server has something else');
    expect(sum(await fs.readFile(b.path('large.bin')))).toBe(sum(large));
  }, 120_000);

  it('newer on the server than here: an error, and the new one a moment later', async () => {
    const [tom, , b] = await two();
    const stop = await runs(b);
    const old = (await items(tom)).find((i) => i.name === 'empty.txt')!;
    await put(tom, 'empty.txt', 'now with something', { fileId: old.id, replaces: old.versionId });
    await until(async () => (await b.read('empty.txt')) === 'now with something');
    await stop();
  }, 120_000);
});
