import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileItem, FileVersion, FolderListing } from '@dainas/shared-types';
import { call, sha } from '../helpers/machine';
import { Device, type Line, onServer, startLine } from '../helpers/device';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

/** All places where the program can be ended, see `point` in the code. */
const POINTS = [
  'before-news', 'after-folder', 'after-move', 'after-aside', 'before-aside', 'after-conflict', 'after-trash', 'after-download', 'during-download', 'after-place',
  'during-replace', 'after-send-folder', 'after-send-move', 'after-send-delete', 'after-send-file', 'during-upload', 'before-complete', 'after-untie'
];
let server: TestServer;
let line: Line;
const person = async (name: string) => server.signIn(name);

beforeAll(async () => {
  server = await startServer({ people: ['admin', ...POINTS.map((_, i) => `k${i}`), 'net', 'full', 'back'] });
  line = await startLine(server);
}, 60_000);
afterAll(async () => {
  await line.close();
  await server.close();
});

const top = async (p: Person) => ((await call(p, 'get', '/files').expect(200)).body as FolderListing).items;

it('names every place in the code', async () => {
  const dir = `${import.meta.dirname}/../../crates/sync-engine/src`;
  const code = (await Promise.all(['engine.rs', 'main.rs'].map((f) => fs.readFile(`${dir}/${f}`, 'utf8')))).join('\n');
  const there = new Set([...code.matchAll(/point\("([a-z-]+)"\)/g)].map((m) => m[1]!));
  expect([...there].sort()).toEqual([...POINTS].sort());
});

describe('Ended in the middle, as by a power cut', () => {
  it.concurrent.each(POINTS.map((point, i) => [point, i] as const))('%s: nothing is lost and nothing doubled', async (point, i) => {
    const tom = await person(`k${i}`);
    const [a, b] = [await Device.connect(server, line, tom, 'laptop'), await Device.connect(server, line, tom, 'tower')];
    try {
      const large = 'large '.repeat(1_600_000);
      const start = { 'keep.txt': 'keep', 'move.txt': 'move', 'gone here.txt': 'gone here', 'gone there.txt': 'gone there', 'both.txt': 'before', 'new content.txt': 'old content', 'x.txt': 'X', 'y.txt': 'Y', 'dir/in.txt': 'in', '1.txt': 'one', '2.txt': 'two' };
      for (const [n, text] of Object.entries(start)) await a.write(n, text);
      await a.ok();
      await b.ok();
      // Here
      await b.write('new here/large here.bin', large);
      await fs.rename(b.path('move.txt'), b.path('new here/moved.txt'));
      await fs.rm(b.path('gone here.txt'));
      await b.write('both.txt', 'changed here');
      for (const [from, to] of [['1.txt', 't'], ['2.txt', '1.txt'], ['t', '2.txt']] as const) await fs.rename(b.path(from), b.path(to));
      // There
      await a.write('new there/large there.bin', `${large}!`);
      await a.write('both.txt', 'changed there');
      await a.write('new content.txt', 'new content');
      await fs.rm(a.path('gone there.txt'));
      await fs.rename(a.path('dir'), a.path('new there/dir'));
      await a.ok();
      const rename = async (from: string, to: string) => call(tom, 'patch', `/files/${(await top(tom)).find((x) => x.name === from)!.id}`, { name: to }).expect(200);
      await rename('x.txt', 'z');
      await rename('y.txt', 'x.txt');
      await rename('z', 'y.txt');

      let ends = 0;
      // The first time, the second time, …: until the program gets past all of them
      for (let times = 1; times <= 12; times += 1) {
        const done = await b.sync([], { DAINAS_SYNC_FAULT: `${point}:${times > 8 ? 1000 : 2 - (times % 2)}` });
        if (done.signal !== 'SIGABRT') {
          expect(done.code, done.out).toBe(0);
          break;
        }
        ends += 1;
      }
      expect(ends, 'the program was never ended there').toBeGreaterThan(0);
      await b.ok();
      await a.ok();
      await b.ok();
      const all = await onServer(tom);
      expect(await a.tree()).toEqual(all);
      expect(await b.tree()).toEqual(all);
      const files = Object.entries(all).filter(([n]) => !n.endsWith('/'));
      const conflict = files.filter(([n]) => n.includes('conflicted copy'));
      expect(conflict.map(([, text]) => text)).toEqual(['changed here']);
      expect(Object.fromEntries(files.filter(([n]) => !n.includes('conflicted copy')))).toEqual({
        'keep.txt': 'keep', 'new here/moved.txt': 'move', 'new here/large here.bin': large, 'new there/large there.bin': `${large}!`, 'both.txt': 'changed there',
        'new content.txt': 'new content', 'x.txt': 'Y', 'y.txt': 'X', 'new there/dir/in.txt': 'in', '1.txt': 'two', '2.txt': 'one'
      });
      expect(await fs.readdir(b.path('.dainas-sync', 'moving'))).toEqual([]);
    } finally {
      await a.remove();
      await b.remove();
    }
  }, 120_000);
});

describe('A bad line', () => {
  it('loses requests, answers and halves of both, and still nothing is lost or doubled', async () => {
    const tom = await person('net');
    const own = await startLine2();
    const [a, b] = [await Device.connect(server, own, tom, 'laptop'), await Device.connect(server, own, tom, 'tower')];
    try {
      const large = crypto.randomBytes(9_000_000).toString('hex');
      await a.write('large.txt', large);
      for (let i = 0; i < 12; i += 1) await a.write(`d${i % 3}/f${i}.txt`, `text ${i}`);
      let n = 0;
      own.trouble = () => {
        const roll = sha(Buffer.from(String((n += 1)))).charCodeAt(0) % 12; // Always the same row of accidents
        return roll === 0 ? 'before' : roll === 1 ? 'after' : roll === 2 ? 'half' : null;
      };
      const untilDone = async (d: Device) => {
        for (let i = 0; i < 80; i += 1) if ((await d.sync()).code === 0) return i;
        throw new Error('It never got through.');
      };
      expect(await untilDone(a)).toBeGreaterThan(3);
      expect(await untilDone(b)).toBeGreaterThan(3);
      await fs.rm(b.path('d0'), { recursive: true });
      await fs.rename(b.path('d1'), b.path('d2/d1'));
      await b.write('large.txt', `${large}, changed`);
      await untilDone(b);
      await untilDone(a);
      own.trouble = () => null;
      const all = await onServer(tom);
      expect(await a.tree()).toEqual(all);
      expect(await b.tree()).toEqual(all);
      expect(Object.keys(all).filter((k) => !k.endsWith('/'))).toHaveLength(9);
      expect(all['large.txt']).toBe(`${large}, changed`);
      // What had arrived was not sent again
      const sent = own.requests.filter((r) => r.startsWith('PUT /uploads')).length;
      expect(sent).toBeLessThan(40);
    } finally {
      await a.remove();
      await b.remove();
      await own.close();
    }
  }, 120_000);
});

/** A second line to the same server. */
async function startLine2(): Promise<Line> {
  const listening = { app: { listen: () => Promise.resolve(), getHttpServer: () => server.app.getHttpServer() } } as unknown as TestServer;
  return startLine(listening);
}

it('a server that takes no more files is named, and everything else goes on', async () => {
  const tom = await person('full');
  const a = await Device.connect(server, line, tom, 'laptop');
  try {
    await server.storage.pool.query('UPDATE spaces SET quota_bytes = 100 WHERE person_id = $1', [tom.id]);
    await a.write('too large.txt', 'x'.repeat(1000));
    await a.write('small.txt', 'fits');
    const done = await a.sync();
    expect(done.code).toBe(3);
    expect(done.out).toContain('too large.txt: There is not enough space left');
    expect(await onServer(tom)).toEqual({ 'small.txt': 'fits' });
    const [item] = (await top(tom)) as FileItem[];
    await call(tom, 'patch', `/files/${item!.id}`, { name: 'renamed.txt' }).expect(200);
    await a.sync();
    expect(Object.keys(await a.tree())).toEqual(expect.arrayContaining(['renamed.txt', 'too large.txt']));
  } finally {
    await a.remove();
  }
});

it('ended while a file was replaced, and then the older version came back: it is not deleted', async () => {
  const tom = await person('back');
  const [a, b] = [await Device.connect(server, line, tom, 'laptop'), await Device.connect(server, line, tom, 'tower')];
  try {
    await a.write('plan.txt', 'first');
    await a.ok();
    await b.ok();
    await a.write('plan.txt', 'second');
    await a.ok();
    // As on Windows, and on disks that cannot exchange two files in one step
    const ended = await b.sync([], { DAINAS_SYNC_NO_SWAP: '1', DAINAS_SYNC_FAULT: 'during-replace' });
    expect(ended.signal).toBe('SIGABRT');
    expect(await b.tree()).toEqual({});
    const plan = (await top(tom))[0]!;
    const { items } = (await call(tom, 'get', `/files/${plan.id}/versions`).expect(200)).body as { items: FileVersion[] };
    await call(tom, 'post', `/files/${plan.id}/versions/${items.at(-1)!.id}/restore`).expect((r) => expect(r.status).toBeLessThan(300));
    await b.ok();
    await a.ok();
    expect(await onServer(tom)).toEqual({ 'plan.txt': 'first' });
    expect(await b.tree()).toEqual({ 'plan.txt': 'first' });
    expect(await a.tree()).toEqual({ 'plan.txt': 'first' });
  } finally {
    await a.remove();
    await b.remove();
  }
}, 60_000);
