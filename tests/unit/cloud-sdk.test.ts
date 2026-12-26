import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DainasCloudClient, PAUSED, Sha256, UploadError, UploadMemory } from '@dainas/cloud-sdk';

const sha = (data: Uint8Array) => crypto.createHash('sha256').update(data).digest('hex');

describe('SHA-256 in pieces', () => {
  it('agrees with OpenSSL for every length around the block size, however it is cut', () => {
    for (let length = 0; length <= 200; length += 1) {
      const data = crypto.randomBytes(length);
      const cut = Math.floor(length / 3);
      expect(new Sha256().update(data.subarray(0, cut)).update(data.subarray(cut)).hex(), String(length)).toBe(sha(data));
    }
    const large = crypto.randomBytes(3_000_001);
    const hash = new Sha256();
    for (let at = 0; at < large.length; at += 70_001) hash.update(large.subarray(at, at + 70_001));
    expect(hash.hex()).toBe(sha(large));
    expect(hash.hex()).toBe(sha(large)); // Asking changes nothing
    expect(hash.update(large.subarray(0, 77)).hex()).toBe(sha(Buffer.concat([large, large.subarray(0, 77)])));
  });
});

describe('The client', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const user = (id: string) => ({ id, username: id });

  /** A server that keeps one upload. `trouble` may answer in its place. */
  function serve(trouble: (method: string, path: string, body: Uint8Array) => Response | 'offline' | undefined, size = 0) {
    const calls: string[] = [];
    let stored = Buffer.alloc(0);
    let id = 'u1';
    vi.stubGlobal('fetch', async (url: string, init: { method: string; body?: Blob | string }) => {
      const path = url.replace('/api/v1', '');
      if (init.method === 'POST' && path === '/uploads') id = (JSON.parse(init.body as string) as { id: string }).id;
      calls.push(`${init.method} ${path.replace(id, 'u1')}`);
      const raw = init.body instanceof Blob ? new Uint8Array(await init.body.arrayBuffer()) : new Uint8Array();
      const problem = trouble(init.method, path, raw);
      if (problem === 'offline') throw new TypeError('Failed to fetch');
      if (problem) return problem;
      const state = () => ({ id, received: stored.length, size, maxChunkBytes: 1000 });
      if (init.method === 'PUT') stored = Buffer.concat([stored, raw]);
      if (path.endsWith('/complete')) {
        const { sha256 } = JSON.parse(init.body as string) as { sha256: string };
        return Response.json({ id: 'f1', sha256, ok: sha256 === sha(stored) });
      }
      return Response.json(state());
    });
    return { calls, stored: () => stored, append: (data: Uint8Array) => (stored = Buffer.concat([stored, data])) };
  }
  const error = (status: number, code: string) => Response.json({ code, message: code }, { status });
  const file = (data: Uint8Array) => new File([data as BlobPart], 'x.bin');
  const run = async <T>(work: Promise<T>): Promise<T> => {
    const settled = work.then((value) => ({ value }), (reason: unknown) => ({ reason }));
    await vi.runAllTimersAsync();
    const result = await settled;
    if ('reason' in result) throw result.reason;
    return result.value;
  };

  it('continues where the server stopped, also when an answer got lost, and sends the right checksum', async () => {
    vi.useFakeTimers();
    const data = crypto.randomBytes(4500);
    let puts = 0;
    let finishes = 0;
    const server = serve((method, path, body) => {
      if (method === 'PUT' && (puts += 1) === 2) return 'offline'; // Nothing arrived
      if (method === 'PUT' && puts === 3) {
        server.append(body); // Arrived, but the answer did not
        return error(504, 'HTTP_504');
      }
      if (path.endsWith('/complete') && (finishes += 1) < 3) return finishes === 1 ? error(504, 'HTTP_504') : error(409, 'UPLOAD_BUSY');
      return undefined;
    });
    const done = await run(new DainasCloudClient().upload(file(data), { parentId: null }));
    expect(done).toMatchObject({ ok: true, sha256: sha(data) });
    expect(server.stored().equals(data)).toBe(true);
    expect(server.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('keeps what the server has when the server stays away, and cancels only after a refusal', async () => {
    vi.useFakeTimers();
    const away = serve((_m, path) => (path.endsWith('/complete') ? error(503, 'DATABASE_UNAVAILABLE') : undefined));
    await expect(run(new DainasCloudClient().upload(file(crypto.randomBytes(10)), { parentId: null }))).rejects.toMatchObject({ statusCode: 503 });
    expect(away.calls.some((c) => c.startsWith('DELETE'))).toBe(false);

    const refused = serve((method) => (method === 'PUT' ? error(403, 'VIEW_ONLY') : undefined));
    await expect(run(new DainasCloudClient().upload(file(crypto.randomBytes(10)), { parentId: null }))).rejects.toMatchObject({ code: 'VIEW_ONLY' });
    expect(refused.calls.filter((c) => c.startsWith('PUT'))).toHaveLength(1);
    expect(refused.calls.at(-1)).toBe('DELETE /uploads/u1');

    // A full disk says nothing about this file
    const full = serve((method) => (method === 'PUT' ? error(507, 'DISK_FULL') : undefined));
    await expect(run(new DainasCloudClient().upload(file(crypto.randomBytes(10)), { parentId: null }))).rejects.toMatchObject({ code: 'DISK_FULL' });
    expect(full.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
  });

  it('gives up when nothing moves any more, also if the server still answers questions', async () => {
    vi.useFakeTimers();
    const stuck = serve((method) => (method === 'PUT' ? error(500, 'INTERNAL_ERROR') : undefined));
    await expect(run(new DainasCloudClient().upload(file(crypto.randomBytes(10)), { parentId: null }))).rejects.toMatchObject({ statusCode: 500 });
    expect(stuck.calls.filter((c) => c.startsWith('PUT'))).toHaveLength(5);
  });

  it('cancels again when the server is still busy with the upload', async () => {
    vi.useFakeTimers();
    let cancels = 0;
    const server = serve((method) => {
      if (method === 'PUT') return error(403, 'VIEW_ONLY');
      return method === 'DELETE' && (cancels += 1) < 3 ? error(409, 'UPLOAD_BUSY') : undefined;
    });
    await expect(run(new DainasCloudClient().upload(file(crypto.randomBytes(10)), { parentId: null }))).rejects.toMatchObject({ code: 'VIEW_ONLY' });
    expect(server.calls.filter((c) => c.startsWith('DELETE'))).toHaveLength(3);
  });

  it('goes on after a pause, after errors and after a reload, sends nothing twice, and sends the right checksum', async () => {
    vi.useFakeTimers();
    const data = crypto.randomBytes(5500);
    const memory = new UploadMemory();
    let stop = new AbortController();
    let mode: 'pause' | 'error' | 'late' | 'fine' = 'pause';
    let sent = 0;
    const server = serve((method, path, body) => {
      if (method === 'PUT' && server.stored().length === 2000 && mode === 'pause') {
        stop.abort(PAUSED);
        return 'offline';
      }
      if (method === 'PUT' && server.stored().length === 4000 && mode === 'error') return error(503, 'AWAY');
      if (path.endsWith('/complete') && mode === 'late') return error(503, 'AWAY');
      if (method === 'PUT') sent += body.length;
      return undefined;
    }, 5500);
    const attempt = () => run(new DainasCloudClient().upload(file(data), { parentId: null, memory, signal: stop.signal }));
    await expect(attempt()).rejects.toBeDefined();
    expect(memory.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    [stop, mode] = [new AbortController(), 'error'];
    await expect(attempt()).rejects.toMatchObject({ statusCode: 503 });
    mode = 'late';
    await expect(attempt()).rejects.toMatchObject({ statusCode: 503 });
    mode = 'fine';
    expect(await attempt()).toMatchObject({ ok: true, sha256: sha(data) });
    expect(sent).toBe(5500);
    expect(server.calls.filter((c) => c === 'POST /uploads')).toHaveLength(1);
    expect(server.calls.some((c) => c.startsWith('DELETE'))).toBe(false);

    // Another page, which knows only the ID
    const before = server.calls.length;
    const read: number[] = [];
    const again = await run(new DainasCloudClient().upload(file(data), { parentId: null, memory: new UploadMemory(memory.id), onReading: (n) => read.push(n) }));
    expect(again).toMatchObject({ ok: true });
    expect(read.at(-1)).toBe(5500);
    expect(server.calls.slice(before)).toEqual(['GET /uploads/u1', 'POST /uploads/u1/complete']);
  });

  it('never makes a mixture when the file changes, whether between two attempts or in the middle of one', async () => {
    vi.useFakeTimers();
    const [old, now] = [crypto.randomBytes(5000), crypto.randomBytes(5000)];
    const sums: string[] = [];
    // The same file object, as in browsers that go on reading what is there now
    let content = old;
    const live = { name: 'x.bin', size: 5000, lastModified: 1, slice: (a: number, b: number) => new Blob([content.subarray(a, b) as BlobPart]) } as unknown as File;
    const start = (at: 'pause' | 'middle') => {
      const stop = new AbortController();
      const server = serve((method) => {
        if (method === 'PUT' && server.stored().length === 3000 && content === old) {
          content = now;
          if (at === 'pause') {
            stop.abort(PAUSED);
            return 'offline';
          }
        }
        return undefined;
      }, 5000);
      const judge = globalThis.fetch;
      vi.stubGlobal('fetch', async (url: string, init: { method: string; body?: Blob | string }) => {
        if (!url.endsWith('/complete')) return judge(url, init as never);
        const { sha256 } = JSON.parse(init.body as string) as { sha256: string };
        sums.push(sha256);
        return sha256 === sha(server.stored()) ? Response.json({ id: 'f1', sha256 }) : error(422, 'CHECKSUM_MISMATCH');
      });
      return { server, stop };
    };
    const { stop } = start('pause');
    const memory = new UploadMemory();
    await expect(run(new DainasCloudClient().upload(live, { parentId: null, memory, signal: stop.signal }))).rejects.toBeDefined();
    await expect(run(new DainasCloudClient().upload(live, { parentId: null, memory }))).rejects.toMatchObject({ code: 'CHECKSUM_MISMATCH' });
    expect(sums).toEqual([sha(now)]); // That of the file, not of the mixture
    expect(memory.id).toBeNull(); // The next attempt begins again

    content = old;
    sums.length = 0;
    start('middle');
    await expect(run(new DainasCloudClient().upload(live, { parentId: null }))).rejects.toBeInstanceOf(UploadError);
    expect(sums).toEqual([]);
    // Only a few bytes in the middle of a piece that was sent long ago
    content = Buffer.from(old);
    const quiet = serve((method) => {
      if (method === 'PUT' && quiet.stored().length === 3000) content = Buffer.from(content).fill(7, 1400, 1404);
      return undefined;
    }, 5000);
    await expect(run(new DainasCloudClient().upload(live, { parentId: null }))).rejects.toBeInstanceOf(UploadError);
    expect(quiet.calls.some((c) => c.endsWith('/complete'))).toBe(false);
    // Shorter than it was
    content = old.subarray(0, 100);
    start('middle');
    await expect(run(new DainasCloudClient().upload(live, { parentId: null }))).rejects.toMatchObject({ name: 'NotReadableError' });
  });

  it('begins again when the server has forgotten the upload, and refuses a file of another size', async () => {
    vi.useFakeTimers();
    const gone = serve((method) => (method === 'GET' ? error(404, 'NOT_FOUND') : undefined));
    const data = crypto.randomBytes(300);
    expect(await run(new DainasCloudClient().upload(file(data), { parentId: null, memory: new UploadMemory('old') }))).toMatchObject({ ok: true });
    expect(gone.calls.slice(0, 2)).toEqual(['GET /uploads/old', 'POST /uploads']);
    const other = serve(() => undefined); // Says size 0
    await expect(run(new DainasCloudClient().upload(file(data), { parentId: null, memory: new UploadMemory('u1') }))).rejects.toThrow('not the same file');
    expect(other.calls).toEqual(['GET /uploads/u1']);
  });

  it('takes no answer of an upload that somebody else has finished meanwhile', async () => {
    vi.useFakeTimers();
    const data = crypto.randomBytes(50);
    const over = () => serve((method) => (method === 'GET' ? Response.json({ id: 'u1', received: 50, size: 50, maxChunkBytes: 1000, finished: true }) : undefined));
    const old = over();
    await run(new DainasCloudClient().upload(file(data), { parentId: null, memory: new UploadMemory('listed', true) }));
    expect(old.calls.slice(0, 3)).toEqual(['GET /uploads/listed', 'POST /uploads', 'PUT /uploads/u1?offset=0']);
    // The own one, whose answer got lost
    const own = over();
    await run(new DainasCloudClient().upload(file(data), { parentId: null, memory: new UploadMemory('mine') })).catch(() => undefined);
    expect(own.calls).toEqual(['GET /uploads/mine', 'POST /uploads/mine/complete']);
  });

  it('begins only once, also when the answer got lost, and leaves nothing behind when it is stopped there', async () => {
    vi.useFakeTimers();
    let posts = 0;
    const ids = new Set<string>();
    const lost = serve((method, path) => (method === 'POST' && path === '/uploads' && (posts += 1) < 3 ? 'offline' : undefined));
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: { method: string; body?: string }) => {
      if (init.method === 'POST' && url.endsWith('/uploads')) ids.add((JSON.parse(init.body!) as { id: string }).id);
      return real(url, init as never);
    });
    expect(await run(new DainasCloudClient().upload(file(crypto.randomBytes(10)), { parentId: null }))).toMatchObject({ ok: true });
    expect([posts, ids.size]).toEqual([3, 1]);
    expect(lost.calls.some((c) => c.startsWith('DELETE'))).toBe(false);

    const stop = new AbortController();
    let there = false;
    const late = serve((method) => {
      if (method === 'POST') {
        stop.abort();
        setTimeout(() => (there = true), 500); // Arrives after the first DELETE
        return 'offline';
      }
      if (method === 'DELETE' && !there) return error(404, 'NOT_FOUND');
      return undefined;
    });
    await expect(run(new DainasCloudClient().upload(file(crypto.randomBytes(10)), { parentId: null, signal: stop.signal }))).rejects.toBeDefined();
    expect(late.calls.filter((c) => c.startsWith('DELETE'))).toHaveLength(2);
  });

  it('never repeats a write for somebody who signed in in another tab', async () => {
    const client = new DainasCloudClient();
    let session = { authenticated: true, user: user('meera'), csrfToken: 'm1' };
    const writes: Array<Record<string, string>> = [];
    vi.stubGlobal('fetch', async (url: string, init: { method: string; headers: Record<string, string> }) => {
      if (url.endsWith('/auth/session')) return Response.json(session);
      writes.push(init.headers);
      return init.headers['X-CSRF-Token'] === session.csrfToken ? Response.json({}) : error(403, 'CSRF_INVALID');
    });
    const changed = vi.fn();
    client.onAccountChanged = changed;
    await client.getSession();

    session = { ...session, csrfToken: 'm2' }; // The same person, signed in again
    await client.createFolder({ parentId: null, name: 'a' });
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({ 'X-Account': 'meera', 'X-CSRF-Token': 'm2' });

    session = { authenticated: true, user: user('tom'), csrfToken: 't1' };
    await expect(client.createFolder({ parentId: null, name: 'b' })).rejects.toMatchObject({ code: 'CSRF_INVALID' });
    expect(writes).toHaveLength(3);
    expect(changed).toHaveBeenCalledOnce();
  });
});
