import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { INestApplicationContext } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { ServerKey } from '../../apps/api/src/common/server-key';
import { loadConfig } from '../../apps/api/src/config';
import { DiskPlace } from '../../apps/api/src/modules/backup/place';
import { listBackups } from '../../apps/api/src/modules/backup/repository';
import { Backup, LIST_LOST } from '../../apps/api/src/modules/backup/backup';
import { BackupsService } from '../../apps/api/src/modules/backup/backups.service';
import { WorkerService } from '../../apps/api/src/modules/backup/worker.service';
import { forgetServerKey } from '../../apps/api/src/maintenance/rescue';
import { createWorker } from '../../apps/api/src/worker';
import { createStorage, type Person, startServer, type TestServer } from '../helpers/test-server';

const call = (p: Person, method: 'get' | 'post' | 'put' | 'patch' | 'delete', url: string, body?: object) => {
  const r = p.agent[method](`/api/v1${url}`).set('X-CSRF-Token', p.csrf);
  return body === undefined ? r : r.send(body);
};
async function put(p: Person, name: string, data: Buffer) {
  const { id } = (await call(p, 'post', '/uploads', { parentId: null, name, size: data.length }).expect(201)).body;
  await p.agent.put(`/api/v1/uploads/${id}?offset=0`).set('X-CSRF-Token', p.csrf).set('Content-Type', 'application/octet-stream').send(data).expect(200);
  return (await call(p, 'post', `/uploads/${id}/complete`, { sha256: crypto.createHash('sha256').update(data).digest('hex') }).expect(200)).body as { id: string };
}
const workerFor = async (server: TestServer, disk: string, more = {}): Promise<{ app: INestApplicationContext; worker: WorkerService; close(): Promise<void> }> => {
  process.env['BACKUP_FOLDER'] = disk;
  process.env['BACKUP_ON_SAME_DISK'] = 'true';
  const app = await createWorker(loadConfig({ nodeEnv: 'test', databaseUrl: server.storage.databaseUrl, dataDir: server.storage.dataDir, webOrigin: 'http://localhost', ...more }));
  await app.init();
  return { app, worker: app.get(WorkerService), close: () => app.close() };
};
/** Until there is nothing left to do. */
const work = async (worker: WorkerService, now = new Date()) => {
  for (let i = 0; i < 20; i += 1) if (!(await worker.step(now))) return;
  throw new Error('The worker does not come to rest.');
};
const newDisk = () => fs.mkdtemp(path.join(os.tmpdir(), 'dainas-disk-'));

const SIZE = (text: string) => 36 + text.length + 16;
interface Shown { name: string; damaged: number | null; unreadable: number }

async function setup() {
  const server = await startServer({ people: ['admin', 'tom'] });
  const [admin, tom] = [await server.signIn('admin'), await server.signIn('tom')];
  const disk = await newDisk();
  const w = await workerFor(server, disk);
  const pool = server.storage.pool;
  await call(admin, 'post', '/admin/backups/disk').expect(202);
  await work(w.worker);
  const newKey = async () => {
    const { key } = (await call(admin, 'post', '/admin/backups/recovery-key').expect(201)).body as { key: string };
    await call(admin, 'post', '/admin/backups/recovery-key/confirm', { code: key.slice(-4) }).expect(204);
  };
  await newKey();
  const contents = async () => (await fs.readdir(disk, { recursive: true, withFileTypes: true })).filter((e) => e.isFile() && e.parentPath.includes('/content/')).map((e) => path.join(e.parentPath, e.name));
  return {
    server, admin, tom, disk, w, pool, newKey,
    /** A backup that looks as if it had been made some days ago. */
    async run(days = 0) {
      const { id } = (await call(admin, 'post', '/admin/backups').expect(202)).body;
      await work(w.worker);
      const job = (await call(admin, 'get', `/admin/backups/jobs/${id}`)).body as { state: string; error: string | null; result: { name: string } | null };
      if (job.result && days) await pool.query('UPDATE backups SET created_at = NOW() - make_interval(days => $2) WHERE name = $1', [job.result.name, days]);
      return job;
    },
    async check(name: string) {
      await call(admin, 'post', `/admin/backups/${name}/check`).expect(202);
      await work(w.worker);
    },
    async shown() {
      return new Map(((await call(admin, 'get', '/admin/backups').expect(200)).body.backups as Shown[]).map((b) => [b.name, b]));
    },
    async forget(id: string) {
      await call(tom, 'delete', `/files/${id}`).expect(204);
      await call(tom, 'delete', `/trash/${id}`).expect(200);
    },
    /** The copy of a file on the backup disk, found by its length. */
    async copyOf(text: string) {
      for (const f of await contents()) if ((await fs.stat(f)).size === SIZE(text)) return f;
      throw new Error('There is no such copy.');
    },
    async close() {
      await w.close();
      await server.close();
      await fs.rm(disk, { recursive: true, force: true });
    }
  };
}
const flip = async (file: string) => {
  const data = await fs.readFile(file);
  data[data.length - 1]! ^= 1;
  await fs.writeFile(file, data);
};

describe('The history of backups', () => {
  it('outlives one damaged file, which the next backup copies again', async () => {
    const s = await setup();
    try {
      await put(s.tom, 'first.txt', Buffer.from('first'));
      const names = [(await s.run(130)).result!.name];
      const gone = await put(s.tom, 'photo.jpg', Buffer.from('precious, deleted by mistake'));
      await put(s.tom, 'later.txt', Buffer.from('later file'));
      for (const days of [100, 70, 40]) names.push((await s.run(days)).result!.name);
      await s.forget(gone.id);
      const today = (await s.run()).result!.name;
      await flip(await s.copyOf('later file'));
      await s.check(today);
      expect([...(await s.shown()).values()].filter((b) => b.damaged)).toHaveLength(4);
      expect((await s.run()).state).toBe('done');
      const left = await s.shown();
      expect([...left.keys()]).toEqual(expect.arrayContaining(names));
      expect([...left.values()].filter((b) => b.damaged)).toEqual([]);
      await s.copyOf('precious, deleted by mistake');
    } finally {
      await s.close();
    }
  });

  it('outlives a lost file that the server does not have any more', async () => {
    const s = await setup();
    try {
      const photo = await put(s.tom, 'photo.jpg', Buffer.from('precious, deleted by mistake'));
      const other = await put(s.tom, 'other.txt', Buffer.from('unimportant'));
      const names: string[] = [];
      for (const days of [100, 70, 40]) names.push((await s.run(days)).result!.name);
      await s.forget(photo.id);
      await s.forget(other.id);
      await fs.rm(await s.copyOf('unimportant'));
      await s.run();
      await s.run();
      const left = await s.shown();
      for (const n of names) expect(left.get(n)).toMatchObject({ damaged: 1 });
      await s.copyOf('precious, deleted by mistake');
      // One whose list is lost is worth nothing. It goes, or it would keep everything else on the disk.
      const list = (await fs.readdir(s.disk, { recursive: true })).find((f) => f.endsWith(`${names[0]}.backup`))!;
      await flip(path.join(s.disk, list));
      await s.run();
      await s.run();
      expect([...(await s.shown()).keys()].sort()).toEqual(expect.arrayContaining(names.slice(1)));
      expect((await s.shown()).has(names[0]!)).toBe(false);
    } finally {
      await s.close();
    }
  });

  it('remembers damage on a disk that became read-only, and heals it later', async () => {
    const s = await setup();
    try {
      await put(s.tom, 'a.txt', Buffer.from('content a'));
      const { name } = (await s.run()).result!;
      const copy = await s.copyOf('content a');
      await flip(copy);
      await fs.chmod(path.dirname(copy), 0o555);
      await s.check(name);
      await fs.chmod(path.dirname(copy), 0o755);
      expect((await s.shown()).get(name)).toMatchObject({ damaged: 1 });
      const next = (await s.run()).result!.name;
      expect([...(await s.shown()).values()].filter((b) => b.damaged)).toEqual([]);
      await s.check(next);
      expect((await s.shown()).get(next)).toMatchObject({ damaged: 0 });
    } finally {
      await s.close();
    }
  });

  it('is not judged while the disk cannot be read', async () => {
    const s = await setup();
    try {
      await put(s.tom, 'a.txt', Buffer.from('content a'));
      const { name } = (await s.run()).result!;
      const dir = path.dirname(await s.copyOf('content a'));
      await fs.chmod(dir, 0o000);
      const job = await s.run();
      await fs.chmod(dir, 0o755);
      expect(job).toMatchObject({ state: 'failed', error: expect.stringContaining('could not be read (EACCES)') });
      expect((await s.shown()).get(name)?.damaged).toBeFalsy();
    } finally {
      await s.close();
    }
  });

  it('keeps a good old backup when the disk fails for a moment during a check', async () => {
    const s = await setup();
    try {
      const photo = await put(s.tom, 'photo.jpg', Buffer.from('precious, deleted by mistake'));
      const old = (await s.run(100)).result!.name;
      await s.forget(photo.id);
      await put(s.tom, 'b.txt', Buffer.from('content b'));
      await s.run();
      const list = path.join(s.disk, (await fs.readdir(s.disk, { recursive: true })).find((f) => f.endsWith(`${old}.backup`))!);
      await fs.chmod(list, 0o000);
      await s.check(old);
      await fs.chmod(list, 0o600);
      expect((await s.pool.query(`SELECT state, error FROM jobs WHERE kind = 'check'`)).rows).toEqual([{ state: 'failed', error: expect.stringContaining('could not read the list') }]);
      // Also if it had been noted as lost: it is looked at again before anything is removed
      await s.pool.query('UPDATE backups SET damaged = $2 WHERE name = $1', [old, LIST_LOST]);
      await s.run();
      expect((await s.shown()).get(old)?.damaged).toBeFalsy();
      await s.copyOf('precious, deleted by mistake');
    } finally {
      await s.close();
    }
  });

  it('hears of damage that a check on the command line has found', async () => {
    const s = await setup();
    try {
      await put(s.tom, 'a.txt', Buffer.from('content a'));
      const { name } = (await s.run()).result!;
      const copy = await s.copyOf('content a');
      await flip(copy);
      await fs.chmod(path.dirname(copy), 0o555);
      const byHand = new Backup(s.pool, s.server.storage.dataDir, s.disk);
      expect((await byHand.check(name)).damaged).toHaveLength(1);
      await fs.chmod(path.dirname(copy), 0o755);
      // Of two backups in one second, chance decides which one is kept for this day
      await new Promise((done) => setTimeout(done, 1000));
      const next = (await s.run()).result!;
      expect((await byHand.check(next.name)).damaged).toEqual([]);
    } finally {
      await s.close();
    }
  });

  it('does not hide other trouble behind old damage, and a new backup counts although an old folder cannot be read', async () => {
    const s = await setup();
    try {
      const other = await put(s.tom, 'other.txt', Buffer.from('unimportant'));
      const old = (await s.run(100)).result!.name;
      await s.forget(other.id);
      await put(s.tom, 'b.txt', Buffer.from('content b'));
      await call(s.admin, 'put', '/admin/backups/settings', { enabled: true, hour: 2, timeZone: 'UTC' }).expect(200);
      const lost = await s.copyOf('unimportant');
      await fs.rm(lost);
      await s.run();
      await s.run();
      const problem = async () => (await call(s.admin, 'get', '/admin/backups')).body.problem as string;
      expect(await problem()).toContain(`backup.js remove ${old}`);
      const told = async () => (await s.pool.query(`SELECT 1 FROM settings WHERE key = 'backup_warned' AND value LIKE '%older%'`)).rowCount;
      await s.server.app.get(BackupsService).warn();
      await s.run();
      expect(await told()).toBe(1); // A good backup does not make it news again
      await s.pool.query(`UPDATE settings SET value = $1 WHERE key = 'restore_tested'`, [JSON.stringify({ at: new Date().toISOString(), ok: false, text: 'It failed.' })]);
      expect(await problem()).toContain('The last restore test did not work');

      await s.newKey();
      await fs.chmod(path.dirname(lost), 0o000);
      const job = await s.run();
      await fs.chmod(path.dirname(lost), 0o755);
      expect(job).toMatchObject({ state: 'done', error: null });
    } finally {
      await s.close();
    }
  });

  it('counts a lost file also when another one was never in the backup', async () => {
    const s = await setup();
    try {
      await put(s.tom, 'bad.txt', Buffer.from('bad on server'));
      await put(s.tom, 'good.txt', Buffer.from('good one'));
      const hash = crypto.createHash('sha256').update('bad on server').digest('hex');
      const file = path.join(s.server.storage.dataDir, 'blobs', hash.slice(0, 2), hash.slice(2, 4), hash);
      await fs.chmod(file, 0o600);
      await fs.writeFile(file, 'BAD on server');
      const { name } = (await s.run()).result!;
      const engine = new Backup(s.pool, s.server.storage.dataDir, s.disk);
      expect((await engine.holes([name])).get(name)).toBe(0);
      await fs.writeFile(file, 'bad on server');
      await s.run(1);
      await fs.rm(await s.copyOf('good one'));
      expect((await engine.holes([name])).get(name)).toBe(1);
    } finally {
      await s.close();
    }
  });

  it('goes on after the server key was lost, with a new recovery key', async () => {
    const s = await setup();
    try {
      await put(s.tom, 'a.txt', Buffer.from('content a'));
      const before = (await s.run(3)).result!.name;
      const { dataDir } = s.server.storage;
      await fs.rm(path.join(dataDir, 'server-key'));
      await forgetServerKey(s.pool, dataDir);
      await s.server.app.get(ServerKey).start(null, async (id) => void (await s.pool.query(`INSERT INTO settings (key, value) VALUES ('server_key_id', $1)`, [id])));
      expect((await call(s.admin, 'get', '/admin/backups')).body.key).toBeNull();
      await call(s.admin, 'post', '/admin/backups').expect(409);
      await s.newKey();
      for (let i = 0; i < 2; i += 1) expect(await s.run()).toMatchObject({ state: 'done', error: null });
      const there = await listBackups(new DiskPlace(s.disk));
      expect(there.map((b) => b.name)).toContain(before);
      expect(new Set(there.map((b) => b.keyNumber))).toEqual(new Set([1, 2]));
      await call(s.admin, 'post', '/admin/restores', { name: there[0]!.name }).expect(202);
      await work(s.w.worker);
      expect((await s.pool.query(`SELECT state, error FROM jobs WHERE kind = 'copy'`)).rows).toEqual([{ state: 'done', error: null }]);
    } finally {
      await s.close();
    }
  });
});

describe('A restored server on the disk of the old one', () => {
  it('says why it cannot take over later, and gives a new key a free number', async () => {
    const server = await startServer({ people: ['admin'] });
    const [a, b] = [await createStorage(), await createStorage()];
    const disk = await newDisk();
    try {
      const old = new Backup(server.storage.pool, server.storage.dataDir, disk);
      const confirm = async (x: Backup) => {
        const made = await x.newKey();
        await x.confirmKey(made.key.slice(-4));
        return made;
      };
      await old.useTarget(true);
      const { key } = await confirm(old);
      const first = await old.create();
      await confirm(old);
      await old.create();

      const late = new Backup(a.pool, a.dataDir, disk);
      await late.restore(first.name, key);
      await late.useTarget(true);
      await late.create();
      const before = (await fs.readdir(disk)).sort();
      await expect(late.useTarget(true, true)).rejects.toThrow('backups of its own');
      expect((await fs.readdir(disk)).sort()).toEqual(before);

      const heir = new Backup(b.pool, b.dataDir, disk);
      await heir.restore(first.name, key);
      await heir.useTarget(true, true);
      expect((await confirm(heir)).number).toBe(3);
      await heir.create();
    } finally {
      await server.close();
      await a.remove();
      await b.remove();
      await fs.rm(disk, { recursive: true, force: true });
    }
  });
});
