import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { type ChildProcess, spawn } from 'node:child_process';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import type { FileItem, FolderListing } from '@dainas/shared-types';
import { call, sha } from '../helpers/machine';
import { Device, type Line, onServer, startLine } from '../helpers/device';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

/** What an independent reviewer found, T1 to T20. */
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
const top = async (p: Person) => ((await call(p, 'get', '/files').expect(200)).body as FolderListing).items;
const item = async (p: Person, name: string) => (await top(p)).find((i) => i.name === name) as FileItem;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
beforeAll(async () => { server = await startServer({ people: ['admin', ...PEOPLE] }); line = await startLine(server); }, 60_000);
afterEach(async () => { line.trouble = () => null;
  for (const d of devices.splice(0)) await d.remove(); });
afterAll(async () => { await line.close();
  await server.close(); });


const club = async (p: Person): Promise<{ id: string }> => {
  const made = await call(p, 'post', '/workspaces', { name: 'Club', kind: 'business' });
  if (made.status >= 300) throw new Error(JSON.stringify(made.body));
  return made.body;
};
const proxy = async (own: (req: http.IncomingMessage, res: http.ServerResponse) => boolean) => {
  const web = http.createServer((req, res) => {
    if (own(req, res)) { req.resume(); return; }
    const on = http.request(line.url + req.url!, { method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode!, r.headers); r.pipe(res); }); req.pipe(on);
  });
  await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(web.address() as { port: number }).port}`, end: () => { web.closeAllConnections();
  web.close(); } };
};

it('trash keeps both when one file takes the place of a deleted one', async () => {
  const [tom, a, b] = await two();
  await a.write('p.txt', 'content of p');
  await a.write('q.txt', 'content of q');
  await a.ok();
  await b.ok();
  const [p, q] = [await item(tom, 'p.txt'), await item(tom, 'q.txt')];
  await call(tom, 'delete', `/files/${p.id}`).expect(204);
  await call(tom, 'patch', `/files/${q.id}`, { name: 'p.txt' }).expect(200);
  await a.ok();
  await a.write('p.txt', 'new q');
  await a.ok();
  await b.ok();
  expect(await b.trash()).toEqual(['content of p', 'content of q']);
}, 60_000);

it('a change made between the look and a move is noticed', async () => {
  const [tom, a, b] = await two();
  const big = Buffer.alloc(40_000_000, 'x');
  await a.write('a-big.bin', 'small');
  await a.write('z.txt', 'before');
  await a.ok();
  await b.ok();
  // same size + other version on the server => b must hash its touched copy during arrange
  await a.write('a-big.bin', big);
  await a.ok();
  await b.ok();
  await a.write('a-big.bin', Buffer.concat([big.subarray(1), Buffer.from('y')]));
  await a.ok();
  await fs.utimes(b.path('a-big.bin'), new Date(), new Date());
  await call(tom, 'patch', `/files/${(await item(tom, 'z.txt')).id}`, { name: 'zz.txt' }).expect(200);
  const run = b.sync();
  while (!line.requests.at(-1)?.includes('changes')) await wait(1);
  await wait(120);
  await fs.writeFile(b.path('z.txt'), 'IMPORTANT EDIT');
  await run;
  await b.sync();
  const on = await onServer(tom);
  expect(Object.values(on).filter((x) => x.length < 100)).toContain('IMPORTANT EDIT');
}, 150_000);

it('a lost answer, then deleted on the server', async () => {
  const [tom, a] = await two();
  await a.write('x.txt', 'text');
  line.trouble = (r) => (r.url!.endsWith('/complete') ? 'after' : null);
  await a.sync();
  line.trouble = () => null;
  await call(tom, 'delete', `/files/${(await item(tom, 'x.txt')).id}`).expect(204);
  await a.sync();
  await a.ok();
  expect(await onServer(tom)).toEqual(await a.tree());
}, 60_000);

it('a name that is no valid text is not a deleted file', async () => {
  const [tom, a, b] = await two();
  await a.write('Bild.txt', 'picture');
  await a.write('dir/in.txt', 'in');
  await a.ok();
  await b.ok();
  const raw = (n: number[]) => Buffer.concat([Buffer.from(`${a.folder}/`), Buffer.from(n)]);
  await fs.rename(a.path('Bild.txt'), raw([0x42, 0xfc]));
  await fs.rename(a.path('dir'), raw([0x44, 0xfc]));
  expect((await a.sync()).out).toContain('no valid text');
  await b.sync();
  expect(Object.keys(await onServer(tom))).toEqual(expect.arrayContaining(['Bild.txt', 'dir/in.txt']));
  expect(Object.keys(await b.tree())).toContain('dir/in.txt');
  // With a good name again, it is the same file
  await fs.rename(raw([0x42, 0xfc]), a.path('Bild neu.txt'));
  await fs.rename(raw([0x44, 0xfc]), a.path('dir'));
  await a.ok();
  expect(Object.keys(await onServer(tom)).sort()).toEqual(['Bild neu.txt', 'dir/', 'dir/in.txt']);
}, 60_000);

it('one damaged file on the server does not stop all others', async () => {
  const [tom, a, b] = await two();
  await a.write('a damaged.txt', 'damaged content');
  await a.write('b good.txt', 'good');
  await a.ok();
  const h = sha(Buffer.from('damaged content'));
  await fs.rm(path.join(server.storage.dataDir, 'blobs', h.slice(0, 2), h.slice(2, 4), h));
  await b.write('mine.txt', 'made on b');
  expect((await b.sync()).out).toContain('a damaged.txt: The server could not do it');
  expect(Object.keys(await b.tree())).toContain('b good.txt');
  expect((await top(tom)).map((i) => i.name)).toContain('mine.txt');
}, 60_000);

it('a device that was signed out can be connected again', async () => {
  const [tom, a] = await two();
  await a.write('x.txt', 'x');
  await a.ok();
  await call(tom, 'post', '/devices/revoke-others').expect(204);
  const said = (await a.sync()).out;
  const again = await Device.connect(server, line, tom, 'laptop', [], a.folder).then((d) => d.ok()).then(() => 'connected', (e) => String(e));
  expect(said).toContain('Connect it again');
  expect(again).toBe('connected');
  const other = await server.signIn(PEOPLE[next++]!);
  await expect(Device.connect(server, line, other, 'laptop', [], a.folder)).rejects.toThrow('other files');
}, 60_000);

it('folder names such as x.part', async () => {
  const [tom, a] = await two();
  await a.write('Season 1.part/letter.txt', 'letter');
  await a.write('known.txt', 'k');
  await a.ok();
  await fs.rename(a.path('known.txt'), a.path('Season 1.part/known.txt'));
  await a.ok();
  expect(await onServer(tom)).toEqual({ 'Season 1.part/': '', 'Season 1.part/letter.txt': 'letter', 'Season 1.part/known.txt': 'k' });
}, 60_000);

it('the generation changes during a download', async () => {
  const [, a, b] = await two();
  await a.write('x.txt', 'x');
  await a.ok();
  let once = true;
  const run = b.start(['run', b.folder, '--token-stdin', '--interval', '1', '--settle-ms', '40']);
  await wait(1500);
  await a.write('y.txt', 'y'.repeat(20_000_000)); 
  line.trouble = (r) => { if (once && r.url!.endsWith('/content')) { once = false; void server.storage.pool.query(`UPDATE settings SET value = gen_random_uuid()::text WHERE key = 'generation'`); } return null; };
  await a.sync();
  const done = await Promise.race([run, wait(8000).then(() => null)]);
  expect(done).toBeNull();
  await expect.poll(async () => Object.keys(await b.tree())).toEqual(['x.txt', 'y.txt']);
  b.started.at(-1)!.kill('SIGKILL');
  await run;
}, 60_000);

it('a change made between the look and the trash wins', async () => {
  const [tom, a, b] = await two();
  await a.write('deep/er/big.bin', Buffer.alloc(40_000_000, 'x'));
  await a.write('z.txt', 'before');
  await a.ok();
  await b.ok();
  await fs.utimes(b.path('deep/er/big.bin'), new Date(), new Date());
  await call(tom, 'delete', `/files/${(await item(tom, 'z.txt')).id}`).expect(204);
  await call(tom, 'delete', `/files/${(await item(tom, 'deep')).id}`).expect(204);
  const run = b.sync();
  line.requests.length = 0;
  while (!line.requests.at(-1)?.includes('changes')) await wait(1);
  await wait(120);
  const there = fss.existsSync(b.path('z.txt'));
  await fs.writeFile(b.path('z.txt'), 'IMPORTANT EDIT');
  await run;
  await b.ok();
  expect(there).toBe(true);
  expect(Object.values(await b.tree())).toContain('IMPORTANT EDIT');
}, 100_000);

it('a program that writes right after the file was replaced', async () => {
  const [tom, a, b] = await two();
  let lost = 0;
  await a.write('f.txt', 'v0');
  await a.ok();
  await b.ok();
  for (let i = 1; i <= 12; i += 1) {
    await a.write('f.txt', `v${i}`);
  await a.ok();
    const target = b.path('f.txt');
    const w = spawn(process.execPath, ['-e', `const fs=require('fs');const f=${JSON.stringify(target)};const i=fs.statSync(f).ino;const end=Date.now()+8000;process.stdout.write('r');for(;;){let s;try{s=fs.statSync(f)}catch{continue}if(s.ino!==i){fs.appendFileSync(f,' +edit${i}');break}if(Date.now()>end)break}`]);
    await new Promise((r) => w.stdout.once('data', r));
    const ended = new Promise((r) => w.on('close', r));
    await b.sync();
  await ended;
  await b.sync();
    const [here, there] = [await b.read('f.txt'), (await onServer(tom))['f.txt']];
    if (here !== there) lost += 1;
    await b.write('f.txt', `r${i} ${'.'.repeat(i)}`);
  await b.ok();
  await a.ok();
  }
  expect(lost).toBe(0);
}, 100_000);

it('a synced folder inside a synced folder', async () => {
  const [tom, a] = await two();
  await a.write('one.txt', '1');
  await a.write('sub/two.txt', '2');
  await a.ok();
  await expect(Device.connect(server, line, tom, 'inner', [], a.path('sub'))).rejects.toThrow('connected already');
  const outer = await fs.mkdtemp(path.join(path.dirname(a.folder), 'dainas-outer-'));
  await fs.rename(a.folder, path.join(outer, 'inner'));
  await expect(Device.connect(server, line, tom, 'outer', [], outer)).rejects.toThrow('connected already');
  await fs.rename(path.join(outer, 'inner'), a.folder);
  await fs.rmdir(outer);
  // One that was put there later is left alone
  const other = await Device.connect(server, line, tom, 'other');
  await fs.rename(other.folder, a.path('moved in'));
  expect((await a.sync()).out).toContain('moved in: Links, devices, other disks and folders with a connection of their own');
  expect(Object.keys(await onServer(tom)).sort()).toEqual(['one.txt', 'sub/', 'sub/two.txt']);
}, 60_000);

it('connected again after the journal was removed by hand', async () => {
  const [tom, a] = await two();
  await a.write('private.txt', 'private');
  await a.ok();
  const space = await club(tom);
  let child: ChildProcess | undefined;
  const run = a.start(['run', a.folder, '--token-stdin', '--interval', '1', '--settle-ms', '40'], {}, (c) => (child = c));
  await a.write('more.txt', 'm');
  await wait(2500); child!.kill('SIGINT');
  await run;
  await fs.rm(a.path('.dainas-sync/journal.db'));
  const again = await Device.connect(server, line, tom, 'laptop2', ['--workspace', 'Club'], a.folder);
  await again.write('for the club.txt', 'club');
  await again.ok();
  expect(Object.keys(await onServer(tom, space.id))).toContain('for the club.txt');
  expect(Object.keys(await onServer(tom))).not.toContain('for the club.txt');
}, 60_000);

it('a page of something else answers the deleting', async () => {
  const [tom, a] = await two();
  await a.write('x.txt', 'x');
  await a.write('y.txt', 'y');
  await a.ok();
  const web = http.createServer((req, res) => {
    if (req.method === 'DELETE') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>Please sign in</html>'); return; }
    const on = http.request(line.url + req.url!, { method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode!, r.headers); r.pipe(res); }); req.pipe(on);
  });
  await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
  const c = await Device.connect(server, { ...line, url: `http://127.0.0.1:${(web.address() as { port: number }).port}` } as Line, tom, 'c'); devices.push(c);
  await c.ok();
  await fs.rm(c.path('x.txt'));
  expect(await c.sync()).toMatchObject({ code: 1, out: expect.stringContaining('unexpected answer 200') });
  web.closeAllConnections();
  web.close();
  expect(Object.keys(await onServer(tom))).toHaveLength(2);
}, 60_000);

it('what was written right after a move is replaced without a second version', async () => {
  const [tom, a, b] = await two();
  await a.write('a-big.bin', Buffer.alloc(30_000_000, 'x'));
  await a.write('z.txt', 'before');
  await a.ok();
  await b.ok();
  await a.write('a-big.bin', Buffer.alloc(30_000_000, 'y'));
  await a.ok();
  await fs.utimes(b.path('a-big.bin'), new Date(), new Date());
  await call(tom, 'patch', `/files/${(await item(tom, 'z.txt')).id}`, { name: 'zz.txt' }).expect(200);
  line.requests.length = 0;
  const run = b.sync();
  while (!line.requests.at(-1)?.includes('changes')) await wait(1);
  await wait(100);
  await fs.writeFile(b.path('z.txt'), 'IMPORTANT EDIT');
  await run;
  await a.ok();
  await a.write('zz.txt', 'from a');
  await a.ok();
  await b.sync();
  await b.sync();
  // Sent before the other one was written, so it is an older version of the file
  const { items } = (await call(tom, 'get', `/files/${(await item(tom, 'zz.txt')).id}/versions`).expect(200)).body as { items: Array<{ sha256?: string; size: number }> };
  expect(items.map((v) => v.size)).toContain('IMPORTANT EDIT'.length);
}, 100_000);

it('a proxy that takes no large bodies stops everything', async () => {
  const [tom] = await two();
  const p = await proxy((req, res) => { if (req.method === 'PUT' && Number(req.headers['content-length']) > 1_000_000) { res.writeHead(413, { 'content-type': 'text/html' }); res.end('<html>413</html>'); return true; } return false; });
  const c = await Device.connect(server, { ...line, url: p.url } as Line, tom, 'c'); devices.push(c);
  await c.write('a large.bin', 'x'.repeat(2_000_000));
  await c.write('b small.txt', 'small');
  expect((await c.sync()).out).toContain('a large.bin: The server could not do it: it is too large');
  p.end();
  expect(Object.keys(await onServer(tom))).toContain('b small.txt');
}, 60_000);

it('a lost answer, then moved on the server', async () => {
  const [tom, a] = await two();
  await a.write('x.txt', 'text');
  line.trouble = (r) => (r.url!.endsWith('/complete') ? 'after' : null);
  await a.sync();
  line.trouble = () => null;
  await call(tom, 'patch', `/files/${(await item(tom, 'x.txt')).id}`, { name: 'moved.txt' }).expect(200);
  await a.ok();
  expect(await a.tree()).toEqual({ 'moved.txt': 'text' });
  expect(await onServer(tom)).toEqual(await a.tree());
}, 60_000);

it('401 of something in between ends the program', async () => {
  const [tom] = await two();
  let on = false;
  const p = await proxy((_q, res) => { if (on) { res.writeHead(401, { 'content-type': 'text/html' }); res.end('<html>hotel</html>'); } return on; });
  const c = await Device.connect(server, { ...line, url: p.url } as Line, tom, 'c'); devices.push(c);
  const run = c.start(['run', c.folder, '--token-stdin', '--interval', '1', '--settle-ms', '40']);
  await wait(1000);
  on = true;
  const done = await Promise.race([run, wait(5000).then(() => null)]);
  p.end();
  expect(done).toBeNull();
}, 60_000);

it('says that something is open, also in its notes', async () => {
  const [, a] = await two();
  for (let i = 0; i < 20; i += 1) await a.write(`f${i}.txt`, 'x');
  await a.ok();
  for (let i = 0; i < 15; i += 1) await fs.rm(a.path(`f${i}.txt`));
  expect((await a.sync()).out).not.toContain('In step');
  expect(JSON.parse(await a.read('.dainas-sync/status.json'))).toMatchObject({ state: 'needs attention' });
}, 60_000);

it('access to a workspace ends; hard links; journal lost', async () => {
  const [tom, a, b] = await two();
  const space = await club(tom);
  const leaName = PEOPLE[next++]!;
  const lea = await server.signIn(leaName);
  const added = await call(tom, 'post', `/workspaces/${space.id}/members`, { username: leaName });
  expect(added.status).toBeLessThan(300);
  {
    const c = await Device.connect(server, line, lea, 'c', ['--workspace', 'Club']); devices.push(c);
    await c.write('w.txt', 'w');
  await c.ok();
    await call(tom, 'delete', `/workspaces/${space.id}/members/${lea.id}`).expect(204);
    expect((await c.sync()).out).toContain('no access');
    expect(await c.tree()).toEqual({ 'w.txt': 'w' });
  }
  await a.write('one.txt', 'one');
  await fs.link(a.path('one.txt'), a.path('two.txt'));
  await a.ok();
  await b.ok();
  await b.write('one.txt', 'one new');
  await b.ok();
  await a.ok();
  expect(await a.tree()).toEqual({ 'one.txt': 'one new', 'two.txt': 'one' });
  await fs.rm(a.path('.dainas-sync'), { recursive: true });
  await fs.rm(a.path('two.txt'));
  const again = await Device.connect(server, line, tom, 'again', [], a.folder);
  await again.ok();
  expect(await a.tree()).toEqual(await onServer(tom));
}, 60_000);

it('a lost answer, moved on the server, then edited here', async () => {
  const [tom, a] = await two();
  await a.write('x.txt', 'text');
  line.trouble = (r) => (r.url!.endsWith('/complete') ? 'after' : null);
  await a.sync();
  line.trouble = () => null;
  await call(tom, 'patch', `/files/${(await item(tom, 'x.txt')).id}`, { name: 'moved.txt' }).expect(200);
  await a.sync();
  await a.sync();
  await a.write('moved.txt', 'edited here'); 
  await a.ok();
  expect(await onServer(tom)).toEqual(await a.tree());
}, 100_000);
