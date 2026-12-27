import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FileItem, FolderListing } from '@dainas/shared-types';
import { call, put } from '../helpers/machine';
import { Device, type Line, onServer, startLine } from '../helpers/device';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

/** What the reviewer of shared folders tried. The numbers are those of the review in MILESTONE-04-PROGRESS.md. */
const PEOPLE = Array.from({ length: 20 }, (_, i) => [`tom${i}`, `lena${i}`]).flat();
let server: TestServer;
let line: Line;
let gate: http.Server;
let next = 0;
/** Waited for before a request goes on: something happens on the server in exactly this moment. */
let before: (req: http.IncomingMessage) => Promise<void> = () => Promise.resolve();
const devices: Device[] = [];
beforeAll(async () => {
  server = await startServer({ people: ['admin', ...PEOPLE] });
  line = await startLine(server);
  const real = line.url;
  gate = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (d: Buffer) => parts.push(d));
    req.on('end', () => {
      void before(req).then(() => {
        const on = http.request(real + (req.url ?? ''), { method: req.method, headers: req.headers }, (answer) => {
          res.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(res);
        });
        on.on('error', () => res.destroy());
        on.end(Buffer.concat(parts));
      });
    });
  });
  await new Promise<void>((done) => gate.listen(0, '127.0.0.1', done));
  line.url = `http://127.0.0.1:${(gate.address() as AddressInfo).port}`;
}, 60_000);
afterEach(async () => {
  before = () => Promise.resolve();
  for (const d of devices.splice(0)) {
    await fs.chmod(d.path('locked'), 0o700).catch(() => undefined);
    await d.remove();
  }
});
afterAll(async () => {
  gate.closeAllConnections();
  gate.close();
  await line.close();
  await server.close();
});

const items = async (p: Person, folder = '') => ((await call(p, 'get', `/files${folder && `?folder=${folder}`}`).expect(200)).body as FolderListing).items;
const mkdir = async (p: Person, name: string, parentId: string | null = null) => String((await call(p, 'post', '/files/folders', { parentId, name }).expect(201)).body.id);
const share = async (p: Person, itemId: string, to: Person, rights: 'edit' | 'view') =>
  String((await call(p, 'post', '/shares', { kind: 'person', itemId, userId: to.id, rights }).expect(201)).body.id);
const start = async (rights: 'edit' | 'view') => {
  const n = next++;
  const [tom, lena] = [await server.signIn(`tom${n}`), await server.signIn(`lena${n}`)];
  const top = await mkdir(tom, 'Garden');
  const inside = await mkdir(tom, 'plans', top);
  await put(tom, 'list.txt', 'list', { parentId: top });
  await put(tom, 'beds.txt', 'beds', { parentId: inside });
  const id = await share(tom, top, lena, rights);
  const d = await Device.connect(server, line, lena, 'laptop', ['--shared', 'Garden']);
  devices.push(d);
  await d.ok();
  const file = async (name: string, folder = top) => (await items(tom, folder)).find((i) => i.name === name) as FileItem;
  return { n, tom, lena, top, inside, id, d, file, there: () => onServer(tom, '', top) };
};

describe('findings', () => {
  it('F1 control: renamed here and deleted by the owner, readable', async () => {
    const { tom, d, file } = await start('view');
    await fs.rename(d.path('list.txt'), d.path('mine.txt'));
    await call(tom, 'delete', `/files/${(await file('list.txt')).id}`).expect(204);
    const done = await d.sync();
    expect(done.code, done.out).toBe(0);
  }, 90_000);

  it('F1 renamed here, cannot be read at the moment, and deleted by the owner: no crash', async () => {
    const { tom, d, file } = await start('view');
    await fs.rename(d.path('list.txt'), d.path('mine.txt'));
    await fs.chmod(d.path('mine.txt'), 0o000);
    await call(tom, 'delete', `/files/${(await file('list.txt')).id}`).expect(204);
    const done = await d.sync();
    // Not only once: every start ends like this, as long as the file is like that
    expect(`${done.out} ${(await d.sync()).out}`).not.toContain('panicked');
  }, 90_000);

  it('F2 one folder of the guest cannot be read: what was deleted comes back, or it says why not', async () => {
    const { d } = await start('view');
    await d.write('locked/own.txt', 'own');
    expect((await d.sync()).code).toBe(3);
    await fs.chmod(d.path('locked'), 0o000);
    await fs.rm(d.path('list.txt'));
    const done = await d.sync();
    expect(done.out).not.toContain('STUCK');
  }, 90_000);

  it('F2 the program that runs all the time says so as well', async () => {
    const { d } = await start('view');
    await d.write('locked/own.txt', 'own');
    expect((await d.sync()).code).toBe(3);
    await fs.chmod(d.path('locked'), 0o000);
    await fs.rm(d.path('list.txt'));
    const run = d.start(['run', d.folder, '--token-stdin', '--settle-ms', '40', '--interval', '1'], {}, (c) => setTimeout(() => c.kill('SIGTERM'), 15_000));
    expect((await run).out).toContain('cannot be read');
  }, 90_000);

  it('F2 control: for editing the same ends with a message', async () => {
    const { d } = await start('edit');
    await d.write('locked/own.txt', 'own');
    await d.ok();
    await fs.chmod(d.path('locked'), 0o000);
    await fs.rm(d.path('list.txt'));
    const done = await d.sync();
    expect(done.code, done.out).toBe(3);
    expect(done.out).toContain('nothing is deleted on the server');
  }, 90_000);

  it('F3 leaving out a folder in which the guest has written something', async () => {
    const { d } = await start('view');
    await d.write('plans/note.txt', 'note');
    expect((await d.sync()).code).toBe(3);
    expect((await d.start(['choose', d.folder, '--leave-out', 'plans', '--yes'])).code).toBe(0);
    const done = await d.sync();
    expect(done.out).not.toContain('as soon as everything in it has been sent');
  }, 90_000);

  for (const how of ['trash', 'date'] as const) {
    it(`F4 access ends for a while in the moment in which a deletion is sent (${how})`, async () => {
      const { tom, id, top, d, there } = await start('edit');
      await fs.rm(d.path('list.txt'));
      let done = false;
      before = async (q) => {
        if (q.method !== 'DELETE' || done) return;
        done = true;
        if (how === 'trash') await call(tom, 'delete', `/files/${top}`).expect(204);
        else await server.storage.pool.query(`UPDATE shares SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1`, [id]);
      };
      const first = await d.sync();
      expect(done).toBe(true);
      expect(first.code, first.out).toBe(1);
      if (how === 'trash') expect((await call(tom, 'post', `/trash/${top}/restore`, {})).status).toBeLessThan(300);
      else await call(tom, 'patch', `/shares/${id}`, { expiresAt: null }).expect(200);
      await d.sync();
      expect(await d.tree()).toEqual(await there());
    }, 90_000);
  }

  it('F5 editing ends while two names are exchanged: a name of the program that stays is told', async () => {
    const { tom, id, top, d, there } = await start('edit');
    await put(tom, 'b.txt', 'b', { parentId: top });
    await d.ok();
    await fs.rename(d.path('list.txt'), d.path('x'));
    await fs.rename(d.path('b.txt'), d.path('list.txt'));
    await fs.rename(d.path('x'), d.path('b.txt'));
    expect((await d.sync([], { DAINAS_SYNC_FAULT: 'after-untie:1' })).signal).toBe('SIGABRT');
    await call(tom, 'patch', `/shares/${id}`, { rights: 'view' }).expect(200);
    const done = await d.sync();
    const left = Object.keys(await there()).filter((n) => n.includes('moving'));
    expect(left).toHaveLength(1);
    expect(done.code, done.out).toBe(3);
    expect(done.out).toContain(`${left[0]}: This program gave it this name for a moment`);
  }, 90_000);

  it('F6 a large file changed by the guest is not read again in every round', async () => {
    const { tom, top, d } = await start('view');
    await put(tom, 'big.bin', Buffer.alloc(20_000_000, 1) as unknown as string, { parentId: top });
    await d.ok();
    const f = await fs.open(d.path('big.bin'), 'r+');
    await f.write('changed', 100);
    await f.close();
    let pid = 0;
    const run = d.start(['run', d.folder, '--token-stdin', '--settle-ms', '40', '--interval', '1'], {}, (c) => (pid = c.pid!));
    const read = async () => Number(/rchar: (\d+)/.exec(await fs.readFile(`/proc/${pid}/io`, 'utf8'))![1]);
    await new Promise((r) => setTimeout(r, 6000));
    const a = await read();
    await new Promise((r) => setTimeout(r, 8000));
    const b = await read();
    process.kill(pid);
    await run;
    expect(b - a).toBeLessThan(20_000_000);
  }, 90_000);

  it('F7 deleted while only viewing was allowed, program off; then editing is allowed', async () => {
    const { tom, id, d, there } = await start('view');
    await fs.rm(d.path('list.txt'));
    await call(tom, 'patch', `/shares/${id}`, { rights: 'edit' }).expect(200);
    await d.sync();
    expect(Object.keys(await there())).toContain('list.txt');
  }, 90_000);

  it('F7 moved, changed and new while only viewing was allowed: the places go back, the content is sent', async () => {
    const { tom, id, d, there } = await start('view');
    await fs.rename(d.path('plans'), d.path('mine'));
    await d.write('list.txt', 'by lena');
    await d.write('new.txt', 'new');
    expect((await d.sync([], { DAINAS_SYNC_FAULT: 'after-move:1' })).signal).toBe('SIGABRT');
    await fs.rename(d.path('plans/beds.txt'), d.path('beds.txt'));
    await call(tom, 'patch', `/shares/${id}`, { rights: 'edit' }).expect(200);
    await d.ok();
    expect(await there()).toEqual({ 'list.txt': 'by lena', 'new.txt': 'new', 'plans/': '', 'plans/beds.txt': 'beds' });
    expect(await d.tree()).toEqual(await there());
    // From now on it counts
    await fs.rm(d.path('list.txt'));
    await d.ok();
    expect(Object.keys(await there())).not.toContain('list.txt');
  }, 90_000);
});

describe('checks', () => {
  it('C6 a folder of the guest at the place of a deleted one, exchanged folders, a link in the place of a file', async () => {
    const { tom, top, d, there } = await start('view');
    const q = await mkdir(tom, 'q', top);
    await put(tom, 'q.txt', 'q', { parentId: q });
    await d.ok();
    await fs.rename(d.path('plans'), d.path('q', 'plans'));
    await fs.rename(d.path('q'), d.path('plans'));
    await d.write('q/own.txt', 'own');
    await fs.rm(d.path('list.txt'));
    await d.write('list.txt/inside.txt', 'inside');
    expect((await d.sync()).code).toBe(3);
    expect(await d.tree()).toMatchObject(await there());
    expect(Object.values(await d.tree())).toEqual(expect.arrayContaining(['own', 'inside']));
  }, 90_000);

  it('C1 rights go to view in the middle of an upload, and back', async () => {
    const { tom, id, d, there } = await start('edit');
    const text = 'x'.repeat(3_000_000);
    await d.write('large.txt', text);
    await d.write('list.txt', 'by lena');
    let done = false;
    before = async (q) => {
      if (done || !(q.url ?? '').includes('/uploads/')) return;
      done = true;
      await call(tom, 'patch', `/shares/${id}`, { rights: 'view' }).expect(200);
    };
    const first = await d.sync();
    expect(done).toBe(true);
    expect(first.code, first.out).toBe(3);
    expect(await there()).toEqual({ 'list.txt': 'list', 'plans/': '', 'plans/beds.txt': 'beds' });
    expect(await d.read('list.txt')).toBe('by lena');
    await call(tom, 'patch', `/shares/${id}`, { rights: 'edit' }).expect(200);
    await d.ok();
    expect((await there())['large.txt']).toBe(text);
    expect(await d.tree()).toEqual(await there());
  }, 90_000);

  it('C2 the same folder through a person and a workspace: the better right counts, and ends', async () => {
    const { n, tom, top, d, there } = await start('view');
    const space = (await call(tom, 'post', '/workspaces', { name: 'Team', kind: 'business' }).expect(201)).body.id as string;
    await call(tom, 'post', `/workspaces/${space}/members`, { username: `lena${n}`, role: 'member' }).expect(201);
    const s2 = String((await call(tom, 'post', '/shares', { kind: 'space', itemId: top, spaceId: space, rights: 'edit' }).expect(201)).body.id);
    await d.write('new.txt', 'new');
    await d.ok();
    expect((await there())['new.txt']).toBe('new');
    await call(tom, 'delete', `/shares/${s2}`).expect(204);
    await fs.rm(d.path('list.txt'));
    await d.write('two.txt', 'two');
    expect((await d.sync()).code).toBe(3);
    expect(await d.tree()).toEqual({ ...(await there()), 'two.txt': 'two' });
  }, 90_000);

  it('C3 the date passes and is extended, the owner changes much meanwhile; root renamed and moved', async () => {
    const { tom, id, top, inside, d, there, file } = await start('edit');
    await server.storage.pool.query(`UPDATE shares SET expires_at = NOW() - INTERVAL '1 second' WHERE id = $1`, [id]);
    expect((await d.sync()).code).toBe(1);
    const other = await mkdir(tom, 'Other');
    await call(tom, 'patch', `/files/${inside}`, { parentId: other }).expect(200);
    await call(tom, 'delete', `/files/${(await file('list.txt')).id}`).expect(204);
    const sub = await mkdir(tom, 'sub', other);
    await put(tom, 'deep.txt', 'deep', { parentId: sub });
    await call(tom, 'patch', `/files/${sub}`, { parentId: top }).expect(200);
    await call(tom, 'patch', `/files/${top}`, { parentId: other, name: 'Yard' }).expect(200);
    await call(tom, 'patch', `/shares/${id}`, { expiresAt: null }).expect(200);
    await d.ok();
    expect(await there()).toEqual({ 'sub/': '', 'sub/deep.txt': 'deep' });
    expect(await d.tree()).toEqual(await there());
  }, 90_000);

  it('C4 back to a backup while only viewing: own files stay, all others are there', async () => {
    const { d, there } = await start('view');
    await d.write('own.txt', 'own');
    await d.write('list.txt', 'mine');
    await fs.rm(d.path('plans/beds.txt'));
    await server.storage.pool.query(`UPDATE settings SET value = gen_random_uuid()::text WHERE key = 'generation'`);
    expect((await d.sync()).code).toBe(3);
    expect(await d.tree()).toMatchObject(await there());
    expect(Object.values(await d.tree()).sort()).toEqual(['', 'beds', 'list', 'mine', 'own']);
  }, 90_000);

  it('C5 ended at any place while things are put back', async () => {
    const { tom, top, d, there } = await start('view');
    await put(tom, 'c.txt', 'c', { parentId: top });
    await d.ok();
    for (const point of ['after-move', 'after-aside', 'after-folder', 'after-download', 'after-place']) {
      await fs.rename(d.path('list.txt'), d.path('x'));
      await fs.rename(d.path('c.txt'), d.path('list.txt'));
      await fs.rename(d.path('x'), d.path('c.txt'));
      await fs.rm(d.path('plans'), { recursive: true });
      await d.write('own.txt', `own ${point}`);
      expect((await d.sync([], { DAINAS_SYNC_FAULT: `${point}:1` })).signal, point).toBe('SIGABRT');
      expect((await d.sync()).code, point).toBe(3);
      expect(await d.tree(), point).toEqual({ ...(await there()), 'own.txt': `own ${point}` });
    }
  }, 90_000);
});
