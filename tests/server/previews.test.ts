import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileItem } from '@dainas/shared-types';
import { hasPreview } from '@dainas/shared-types';
import { Lifecycle } from '../../apps/api/src/app.module';
import { BlobStore } from '../../apps/api/src/modules/files/blob-store';
import { PreviewsService } from '../../apps/api/src/modules/files/previews.service';
import { call, sha } from '../helpers/machine';
import { type Person, startServer, type TestServer } from '../helpers/test-server';

const noise = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#888', noise: { type: 'gaussian', mean: 128, sigma: 40 } } });

describe('Small pictures', () => {
  let server: TestServer;
  let tom: Person;
  let lena: Person;
  let previews: PreviewsService;
  let photo: Buffer;
  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    [tom, lena] = [await server.signIn('tom'), await server.signIn('lena')];
    previews = server.app.get(PreviewsService);
    photo = await noise(1200, 800).jpeg().withExif({ IFD0: { Artist: 'SECRET-NAME' } }).withMetadata({ orientation: 6 }).toBuffer();
  });
  afterAll(() => server.close());

  const put = async (p: Person, name: string, data: Buffer, more: object = {}): Promise<FileItem> => {
    const { id } = (await call(p, 'post', '/uploads', { parentId: null, name, size: data.length, ...more }).expect(201)).body;
    if (data.length) await call(p, 'put', `/uploads/${id}?offset=0`).set('Content-Type', 'application/octet-stream').send(data).expect(200);
    return (await call(p, 'post', `/uploads/${id}/complete`, { sha256: sha(data) }).expect(200)).body;
  };
  const get = (p: Person, id: string) => call(p, 'get', `/files/${id}/preview`).buffer(true);
  const saved = async () => (await fs.readdir(path.join(server.storage.dataDir, 'previews'), { recursive: true }).catch(() => [])).filter((f) => f.includes('.webp')).map((f) => path.basename(f, '.webp'));
  /** Something that no other test has. */
  const another = () => sharp({ create: { width: 40, height: 30, channels: 3, background: `#${crypto.randomBytes(3).toString('hex')}` } }).png().toBuffer();

  it('are small, turned the right way, and tell nothing that the camera noted', async () => {
    expect(photo.includes('SECRET-NAME')).toBe(true);
    const file = await put(tom, 'photo.jpg', photo);
    const res = await get(tom, file.id).expect(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('private, no-cache');
    const small = await sharp(res.body as Buffer).metadata();
    expect([small.format, small.width, small.height, small.exif]).toEqual(['webp', 341, 512, undefined]);
    expect((res.body as Buffer).includes('SECRET-NAME')).toBe(false);
    expect(await saved()).toContain(file.sha256);
    const again = await call(tom, 'get', `/files/${file.id}/preview`).set('If-None-Match', String(res.headers['etag']));
    expect(again.status).toBe(304);
    for (const [name, data] of [['a.png', await noise(700, 90).png().toBuffer()], ['a.webp', await noise(60, 60).webp().toBuffer()], ['a.gif', await noise(60, 60).gif().toBuffer()], ['a.avif', await noise(64, 64).avif().toBuffer()]] as const) {
      expect([name, (await get(tom, (await put(tom, name, data)).id)).status]).toEqual([name, 200]);
    }
  });

  it('are only for those who can open the file, and end together with a share', async () => {
    const file = await put(tom, 'private.png', await another());
    await get(tom, file.id).expect(200); // It lies ready now
    expect((await get(lena, file.id)).status).toBe(404);
    expect((await server.http().get(`/api/v1/files/${file.id}/preview`)).status).toBe(401);
    const share = (await call(tom, 'post', '/shares', { kind: 'person', itemId: file.id, userId: lena.id, rights: 'view' }).expect(201)).body;
    const { headers } = await get(lena, file.id).expect(200);
    await call(tom, 'delete', `/shares/${share.id}`).expect(204);
    // Also not for a browser that has it already
    expect((await call(lena, 'get', `/files/${file.id}/preview`).set('If-None-Match', String(headers['etag']))).status).toBe(404);
  });

  it('go away together with the content', async () => {
    const data = await another();
    const [one, two] = [await put(tom, 'one.png', data), await put(lena, 'two.png', data)];
    await get(tom, one.id).expect(200);
    const forGood = async (p: Person, id: string) => {
      await call(p, 'delete', `/files/${id}`).expect(204);
      expect((await get(p, id)).status).toBe(404); // Not from the trash
      await call(p, 'delete', `/trash/${id}`).expect(200);
    };
    await forGood(tom, one.id);
    expect(await saved()).toContain(sha(data));
    await forGood(lena, two.id);
    expect(await saved()).not.toContain(sha(data));
  });

  it('do not come back when the file is deleted while one is made', async () => {
    const data = await another();
    const file = await put(tom, 'quick.png', data);
    const inside = previews as unknown as { ask(file: string): Promise<unknown> };
    const ask = inside.ask.bind(previews);
    inside.ask = async (f) => {
      const answer = await ask(f);
      await call(tom, 'delete', `/files/${file.id}`).expect(204);
      await call(tom, 'delete', `/trash/${file.id}`).expect(200);
      return answer;
    };
    await get(tom, file.id);
    inside.ask = ask;
    expect(await saved()).not.toContain(sha(data));
  });

  it('are not made of anything but pictures, whatever the name says', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>');
    const huge = await sharp({ create: { width: 20_000, height: 20_000, channels: 3, background: '#48c' }, limitInputPixels: false }).png().toBuffer();
    // This kind cannot be read in a smaller size, so all of it would lie in memory
    const slow = await sharp({ create: { width: 9000, height: 8000, channels: 3, background: '#48c' } }).jpeg({ progressive: true }).toBuffer();
    for (const [name, data] of [['slow.jpg', slow], ['x.svg', svg], ['svg.png', svg], ['text.jpg', Buffer.from('hello')], ['cut.jpg', photo.subarray(0, photo.length / 2)], ['huge.png', huge], ['empty.png', Buffer.alloc(0)], ['a.txt', Buffer.from('a')]] as const) {
      const res = await get(tom, (await put(tom, name, data)).id);
      expect([name, res.status, JSON.parse(String(res.text ?? res.body)).code]).toEqual([name, 415, 'NO_PREVIEW']);
    }
    await call(tom, 'get', `/files/${(await call(tom, 'post', '/files/folders', { parentId: null, name: 'f' }).expect(201)).body.id}/preview`).expect(400);
    expect(hasPreview({ kind: 'file', mimeType: 'image/heic', size: 5 })).toBe(false);
  });

  it('cannot use up the memory of the server', async () => {
    // Fifty by fifty pixels, and beside them texts that become 8 MB each when they are read: 0.8 GB together
    const chunk = (type: string, data: Buffer) => {
      const body = Buffer.concat([Buffer.from(type), data]);
      const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
      length.writeUInt32BE(data.length);
      sum.writeUInt32BE(zlib.crc32(body));
      return Buffer.concat([length, body, sum]);
    };
    const png = await noise(50, 50).png().toBuffer();
    const text = chunk('zTXt', Buffer.concat([Buffer.from('k\0\0'), zlib.deflateSync(Buffer.alloc(7_900_000, 65))]));
    const bomb = Buffer.concat([png.subarray(0, 33), ...Array<Buffer>(20).fill(text), png.subarray(33)]);
    expect(bomb.length).toBeLessThan(300_000);
    const all = (previews.helpers.all as Set<unknown> as Set<{ pid: number }>);
    let most = 0;
    const watch = setInterval(() => {
      for (const { pid } of all) void fs.readFile(`/proc/${pid}/status`, 'utf8').then((s) => (most = Math.max(most, Number(/VmHWM:\s+(\d+)/.exec(s)?.[1] ?? 0))), () => undefined);
    }, 10);
    const file = await put(tom, 'bomb.png', bomb);
    expect((await get(tom, file.id)).status).toBe(415);
    clearInterval(watch);
    expect(most).toBeGreaterThan(50_000);
    expect(most).toBeLessThan(800_000);
    const next = await put(tom, 'after the bomb.png', await another());
    await get(tom, next.id).expect(200);
  });

  it('are asked for again soon when it was not the fault of the picture', async () => {
    const data = await another();
    const inside = previews as unknown as { ask(file: string): Promise<unknown>; unreadable: Map<string, number> };
    const ask = inside.ask.bind(previews);
    const file = await put(tom, 'gone and back.png', data);
    inside.ask = async (f) => {
      await call(tom, 'delete', `/files/${file.id}`).expect(204);
      await call(tom, 'delete', `/trash/${file.id}`).expect(200);
      return ask(f);
    };
    expect((await get(tom, file.id)).status).toBe(415);
    inside.ask = ask;
    expect(inside.unreadable.get(sha(data))! - Date.now()).toBeLessThan(61_000);
    const bad = await put(tom, 'bad.png', Buffer.from('bad'));
    await get(tom, bad.id).expect(415);
    expect(inside.unreadable.get(bad.sha256!)! - Date.now()).toBeGreaterThan(50 * 60_000);
  });

  it('are not given to somebody whose share ended while they waited', async () => {
    const files = [await put(tom, 'w1.png', await another()), await put(tom, 'w2.png', await another()), await put(tom, 'w3.png', await another())];
    const shares: string[] = [];
    for (const f of files) shares.push((await call(tom, 'post', '/shares', { kind: 'person', itemId: f.id, userId: lena.id, rights: 'view' }).expect(201)).body.id);
    const inside = previews as unknown as { ask(file: string): Promise<unknown> };
    const ask = inside.ask.bind(previews);
    let open: () => void = () => undefined;
    const gate = new Promise<void>((r) => (open = r));
    let begun = 0;
    inside.ask = (f) => ((begun += 1), gate.then(() => ask(f)));
    const first = files.slice(0, 2).map((f) => get(lena, f.id).then((r) => r.status));
    await expect.poll(() => begun).toBe(2); // Both of her turns
    const third = get(lena, files[2]!.id).then((r) => r.status);
    await new Promise((r) => setTimeout(r, 200));
    await call(tom, 'delete', `/shares/${shares[2]}`).expect(204);
    open();
    expect(await Promise.all(first)).toEqual([200, 200]);
    expect(await third).toBe(404);
    inside.ask = ask;
  });

  it('leave nothing behind after a crash, and none of damaged content', async () => {
    const data = await another();
    const file = await put(tom, 'mended.png', data);
    await get(tom, file.id).expect(200);
    const dir = path.join(server.storage.dataDir, 'previews', 'ab');
    await fs.mkdir(dir, { recursive: true });
    const [orphan, old, young] = [path.join(dir, `ab${'0'.repeat(62)}.webp`), path.join(dir, `ab${'1'.repeat(62)}.webp.x.part`), path.join(dir, `ab${'2'.repeat(62)}.webp.x.part`)];
    for (const f of [orphan, old, young]) await fs.writeFile(f, 'x');
    await fs.utimes(old, 1, 1);
    const blobs = server.app.get(BlobStore);
    Object.assign(blobs, { swept: 0 });
    await blobs.sweepPreviews(() => false);
    expect((await fs.readdir(dir)).filter((n) => /^ab(0|1|2)\1{9}/.test(n))).toEqual([path.basename(young)]);
    expect(await saved()).toContain(file.sha256);
    // The same content once more repairs a damaged file. Its small picture may show the damage.
    await put(tom, 'mended again.png', data);
    expect(await saved()).not.toContain(file.sha256);
  });

  it('survive a helper that hangs or ends, and one that does not start', async () => {
    const [slow, fine, later] = [await put(tom, 'slow.png', await another()), await put(tom, 'fine.png', await another()), await put(tom, 'later.png', await another())];
    await get(tom, fine.id).expect(200);
    const all = (previews.helpers.all as Set<unknown> as Set<{ pid: number }>);
    const before = [...all].map((c) => c.pid);
    expect(before.length).toBeGreaterThan(0);
    previews.helpers.withinMs = 0;
    expect((await get(tom, slow.id)).status).toBe(415);
    previews.helpers.withinMs = 20_000;
    await expect.poll(() => [...all].map((c) => c.pid).filter((pid) => before.includes(pid)).length).toBeLessThan(before.length);
    expect((await get(tom, slow.id)).status).toBe(415); // Remembered
    await get(tom, later.id).expect(200);

    for (const c of all) process.kill(c.pid, 'SIGKILL');
    await expect.poll(() => all.size).toBe(0);
    const program = previews.helpers.program;
    previews.helpers.program = '/nowhere.js';
    const next = await put(tom, 'next.png', await another());
    expect((await get(tom, next.id)).status).toBe(415);
    previews.helpers.program = program;
    Object.assign(previews, { offUntil: 0 });
    await get(tom, next.id).expect(200); // It was not the fault of the picture
  });

  it('are made by a process that knows no password, and give way when memory is short', async () => {
    const [child] = [...(previews.helpers.all as Set<unknown> as Set<{ pid: number }>)];
    const settings = (await fs.readFile(`/proc/${child!.pid}/environ`, 'utf8')).split('\0').map((s) => s.split('=')[0]).filter(Boolean);
    expect(settings.filter((s) => !/^(NODE_CHANNEL.*|PWD|OLDPWD|SHLVL|_)$/.test(s!))).toEqual([]);
    expect((await fs.readFile(`/proc/${child!.pid}/oom_score_adj`, 'utf8')).trim()).toBe('1000');
  });

  it('let one person not keep the others waiting', async () => {
    const files: FileItem[] = [];
    for (let i = 0; i < 12; i += 1) files.push(await put(tom, `many ${i}.png`, await another()));
    const hers = await put(lena, 'hers.png', await another());
    const inside = previews as unknown as { ask(file: string): Promise<unknown> };
    const ask = inside.ask.bind(previews);
    // As if each one took a while
    inside.ask = (f) => new Promise((r) => setTimeout(r, 300)).then(() => ask(f));
    let done = 0;
    const all = Promise.all(files.map((f) => get(tom, f.id).expect(200).then(() => (done += 1))));
    await new Promise((r) => setTimeout(r, 60));
    await get(lena, hers.id).expect(200);
    expect(done).toBeLessThan(10);
    await all;
    inside.ask = ask;
  });

  it('take no space that is kept free', async () => {
    const file = await put(tom, 'full.png', await another());
    const { config } = server.app.get(Lifecycle) as unknown as { config: { reservedDiskBytes: number } };
    config.reservedDiskBytes = Number.MAX_SAFE_INTEGER;
    await get(tom, file.id).expect(200);
    config.reservedDiskBytes = 0;
    expect(await saved()).not.toContain(file.sha256);
  });
});
