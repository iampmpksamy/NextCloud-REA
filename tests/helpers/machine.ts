import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { INestApplicationContext } from '@nestjs/common';
import { type AppConfig, loadConfig } from '../../apps/api/src/config';
import { WorkerService } from '../../apps/api/src/modules/backup/worker.service';
import { createWorker } from '../../apps/api/src/worker';
import { type Person, startServer, type TestServer } from './test-server';

export const call = (p: Person, method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
  const r = p.agent[method](`/api/v1${url}`).set('X-CSRF-Token', p.csrf);
  return body === undefined ? r : r.send(body);
};
export const sha = (data: Buffer) => crypto.createHash('sha256').update(data).digest('hex');
export async function put(p: Person, name: string, text: string, more: object = {}): Promise<{ id: string; versionId: string }> {
  const data = Buffer.from(text);
  const { id } = (await call(p, 'post', '/uploads', { parentId: null, name, size: data.length, ...more }).expect(201)).body;
  await p.agent.put(`/api/v1/uploads/${id}?offset=0`).set('X-CSRF-Token', p.csrf).set('Content-Type', 'application/octet-stream').send(data).expect(200);
  return (await call(p, 'post', `/uploads/${id}/complete`, { sha256: sha(data) }).expect(200)).body;
}
export const names = async (p: Person, query = '') => ((await call(p, 'get', `/files${query}`).expect(200)).body.items as Array<{ name: string }>).map((i) => i.name).sort();
const read = async (p: Person, id: string) => Buffer.from((await call(p, 'get', `/files/${id}/content`).buffer(true).expect(200)).body as Buffer).toString();
/** The text of a file, whatever its type is. */
export const text = async (p: Person, id: string) => {
  const res = await call(p, 'get', `/files/${id}/content`).expect(200);
  return res.text ?? (await read(p, id));
};

export interface Machine {
  server: TestServer;
  disk: string;
  admin: Person;
  worker: WorkerService;
  work(now?: Date): Promise<void>;
  /** Asks for something, lets the worker do it, and gives back how it ended. */
  job(p: Person, method: 'post' | 'delete', url: string, body?: object): Promise<{ state: string; error: string | null; result: Record<string, unknown> | null }>;
  onDisk(): Promise<string[]>;
  close(): Promise<void>;
}
/** With a backup disk and a key. */
export async function machine(people: string[], config: Partial<AppConfig> = {}): Promise<Machine> {
  const server = await startServer({ people, config });
  const disk = await fs.mkdtemp(path.join(os.tmpdir(), 'dainas-disk-'));
  process.env['BACKUP_FOLDER'] = disk;
  process.env['BACKUP_ON_SAME_DISK'] = 'true';
  const app: INestApplicationContext = await createWorker(loadConfig({ nodeEnv: 'test', databaseUrl: server.storage.databaseUrl, dataDir: server.storage.dataDir, reservedDiskBytes: 0, ...config }));
  await app.init();
  const worker = app.get(WorkerService);
  const admin = await server.signIn(people[0]!);
  const seen = async (p: Person, url: string) => ((await call(p, 'get', url.replace('/promote', '')).expect(200)).body as { madeAt: string | null }).madeAt;
  const m: Machine = {
    server, disk, admin, worker,
    async work(now = new Date()) {
      for (let i = 0; i < 20; i += 1) if (!(await worker.step(now))) return;
      throw new Error('The worker does not come to rest.');
    },
    async job(p, method, url, body) {
      // As the page does: what it saw is part of the request
      const more = url.startsWith('/admin/restores/') ? { ...body, madeAt: await seen(p, url) } : body;
      const { id } = (await call(p, method, url, more).expect(202)).body;
      await m.work();
      return (await server.storage.pool.query('SELECT state, error, result FROM jobs WHERE id = $1', [id])).rows[0];
    },
    async onDisk() {
      return (await fs.readdir(path.join(server.storage.dataDir, 'blobs'), { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => e.name).sort();
    },
    async close() {
      await app.close();
      await server.close();
      await fs.rm(disk, { recursive: true, force: true });
    }
  };
  await m.job(admin, 'post', '/admin/backups/disk');
  const { key } = (await call(admin, 'post', '/admin/backups/recovery-key').expect(201)).body;
  await call(admin, 'post', '/admin/backups/recovery-key/confirm', { code: key.slice(-4) }).expect(204);
  return m;
}
export const newest = async (m: Machine, p = m.admin) => ((await call(p, 'get', '/admin/backups').expect(200)).body.backups as Array<{ name: string }>)[0]!.name;
export const blobFile = (m: Machine, data: string) => {
  const hash = sha(Buffer.from(data));
  return path.join(m.server.storage.dataDir, 'blobs', hash.slice(0, 2), hash.slice(2, 4), hash);
};
