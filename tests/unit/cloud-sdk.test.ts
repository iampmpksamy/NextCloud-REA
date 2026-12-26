import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DainasCloudClient, PAUSED, Sha256, UploadMemory } from '@dainas/cloud-sdk';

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
  function serve(trouble: (method: string, path: string, body: Uint8Array) => Response | 'offline' | undefined) {
    const calls: string[] = [];
    let stored = Buffer.alloc(0);
    vi.stubGlobal('fetch', async (url: string, init: { method: string; body?: Blob | string }) => {
      const path = url.replace('/api/v1', '');
      calls.push(`${init.method} ${path}`);
      const raw = init.body instanceof Blob ? new Uint8Array(await init.body.arrayBuffer()) : new Uint8Array();
      const problem = trouble(init.method, path, raw);
      if (problem === 'offline') throw new TypeError('Failed to fetch');
      if (problem) return problem;
      const state = () => ({ id: 'u1', received: stored.length, size: 0, maxChunkBytes: 1000 });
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

    const full = serve((method) => (method === 'PUT' ? error(507, 'DISK_FULL') : undefined));
    await expect(run(new DainasCloudClient().upload(file(crypto.randomBytes(10)), { parentId: null }))).rejects.toMatchObject({ code: 'DISK_FULL' });
    expect(full.calls.filter((c) => c.startsWith('PUT'))).toHaveLength(1);
    expect(full.calls.at(-1)).toBe('DELETE /uploads/u1');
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
      if (method === 'PUT') return error(507, 'DISK_FULL');
      return method === 'DELETE' && (cancels += 1) < 3 ? error(409, 'UPLOAD_BUSY') : undefined;
    });
    await expect(run(new DainasCloudClient().upload(file(crypto.randomBytes(10)), { parentId: null }))).rejects.toMatchObject({ code: 'DISK_FULL' });
    expect(server.calls.filter((c) => c.startsWith('DELETE'))).toHaveLength(3);
  });

  it('goes on after a pause, after errors and after a reload, reads nothing twice, and sends the right checksum', async () => {
    vi.useFakeTimers();
    const data = crypto.randomBytes(5500);
    const memory = new UploadMemory();
    let stop = new AbortController();
    let mode: 'pause' | 'error' | 'late' | 'fine' = 'pause';
    const server = serve((method, path) => {
      if (method === 'PUT' && server.stored().length === 2000 && mode === 'pause') {
        stop.abort(PAUSED);
        return 'offline';
      }
      if (method === 'PUT' && server.stored().length === 4000 && mode === 'error') return error(503, 'AWAY');
      if (path.endsWith('/complete') && mode === 'late') return error(503, 'AWAY');
      return undefined;
    });
    const parts: number[] = [];
    const source = file(data);
    const slice = source.slice.bind(source);
    source.slice = (a, b) => (parts.push(a ?? 0), Object.assign(slice(a, b)));
    vi.spyOn(File.prototype, 'size', 'get').mockReturnValue(5500);
    const attempt = () => run(new DainasCloudClient().upload(source, { parentId: null, memory, signal: stop.signal }));
    const originalJson = Response.json;
    vi.spyOn(Response, 'json').mockImplementation((body, init) => originalJson(body && typeof body === 'object' && 'received' in body ? { ...body, size: 5500 } : body, init));
    await expect(attempt()).rejects.toBeDefined();
    expect(memory.id).toBe('u1');
    [stop, mode] = [new AbortController(), 'error'];
    await expect(attempt()).rejects.toMatchObject({ statusCode: 503 });
    mode = 'late';
    await expect(attempt()).rejects.toMatchObject({ statusCode: 503 });
    mode = 'fine';
    expect(await attempt()).toMatchObject({ ok: true, sha256: sha(data) });
    expect(server.calls.filter((c) => c === 'POST /uploads')).toHaveLength(1);
    expect(server.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
    expect(memory.hash.bytes).toBe(5500);

    // Another page, which knows only the ID: everything is read again, but nothing is sent again
    const before = server.calls.length;
    const read: number[] = [];
    const again = await run(new DainasCloudClient().upload(source, { parentId: null, memory: new UploadMemory('u1'), onReading: (n) => read.push(n) }));
    expect(again).toMatchObject({ ok: true });
    expect(read.at(-1)).toBe(5500);
    expect(server.calls.slice(before)).toEqual(['GET /uploads/u1', 'POST /uploads/u1/complete']);
    vi.restoreAllMocks();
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
