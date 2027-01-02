import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { INestApplicationContext } from '@nestjs/common';
import type { Agent } from 'supertest';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../../apps/api/src/config';
import { Database } from '../../apps/api/src/database/database.service';
import { AuthService } from '../../apps/api/src/modules/auth/auth.controller';
import { MailService } from '../../apps/api/src/modules/mail/mail.service';
import { BackupsService } from '../../apps/api/src/modules/backup/backups.service';
import { WorkerService } from '../../apps/api/src/modules/backup/worker.service';
import { createWorker } from '../../apps/api/src/worker';
import { type MailServer, startMailServer } from '../helpers/mail-server';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';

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

it('the database notices that a worker is gone without a goodbye, and frees its locks', async () => {
  // Whether the answers stay away cannot be tried inside of one machine. Tried by hand with a container without its network.
  const server = await startServer();
  const disk = await newDisk();
  const w = await workerFor(server, disk);
  const asked = async (name: string) => Number((await w.app.get(Database).query(`SELECT current_setting($1) AS s`, [name]))[0]!['s']);
  expect([await asked('tcp_keepalives_idle'), await asked('tcp_keepalives_interval'), await asked('tcp_keepalives_count')]).toEqual([10, 5, 3]);
  await w.close();
  await server.close();
  await fs.rm(disk, { recursive: true, force: true });
});

describe('Backups in the browser and by the clock', () => {
  let server: TestServer;
  let admin: Person;
  let tom: Person;
  let disk: string;
  let mail: MailServer;
  let w: Awaited<ReturnType<typeof workerFor>>;
  let key = '';
  const overview = async () => (await call(admin, 'get', '/admin/backups').expect(200)).body;
  const settle = () => w.app.get(MailService).settled();

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom'], config: { allowedPrivateHosts: ['localhost'] } });
    [admin, tom] = [await server.signIn('admin'), await server.signIn('tom')];
    disk = await newDisk();
    mail = await startMailServer({});
    w = await workerFor(server, disk, { allowedPrivateHosts: ['localhost'] });
    await put(tom, 'a.txt', Buffer.from('content a'));
    await call(admin, 'put', '/admin/mail', { host: 'localhost', port: mail.port, encryption: 'tls', username: null, sender: 'cloud@example.com' }).expect(200);
    await server.storage.pool.query(`UPDATE settings SET value = jsonb_set(value::jsonb, '{verified}', 'true')::text WHERE key = 'mail'`);
    await server.storage.pool.query(`UPDATE users SET email = 'admin@example.com' WHERE username = 'admin'`);
  });
  afterAll(async () => {
    await w.close();
    await server.close();
    await mail.close();
    await fs.rm(disk, { recursive: true, force: true });
  });

  it('are set up in the right order, by an administrator only', async () => {
    expect(await overview()).toMatchObject({ enabled: false, disk: false, key: null, backups: [], late: false, next: null });
    for (const [method, url, body] of [
      ['get', '/admin/backups', undefined], ['post', '/admin/backups', {}], ['post', '/admin/backups/recovery-key', {}], ['post', '/admin/backups/disk', {}],
      ['put', '/admin/backups/settings', { enabled: true, hour: 2, timeZone: 'UTC' }]
    ] as const) await call(tom, method, url, body).expect(403);
    await call(admin, 'post', '/admin/backups').expect(409);
    await call(admin, 'post', '/admin/backups/recovery-key').expect(409);
    await call(admin, 'put', '/admin/backups/settings', { enabled: true, hour: 2, timeZone: 'Asia/Kolkata' }).expect(409);
    await call(admin, 'put', '/admin/backups/settings', { enabled: false, hour: 2, timeZone: 'Mars/Olympus' }).expect(400);

    const job = (await call(admin, 'post', '/admin/backups/disk').expect(202)).body;
    await call(admin, 'post', '/admin/backups/disk').expect(409); // One at a time
    expect((await overview()).running).toMatchObject({ kind: 'use_disk', state: 'queued' });
    await work(w.worker);
    expect((await call(admin, 'get', `/admin/backups/jobs/${job.id}`).expect(200)).body).toMatchObject({ state: 'done', error: null });
    const made = (await call(admin, 'post', '/admin/backups/recovery-key').expect(201)).body;
    key = made.key;
    await call(admin, 'post', '/admin/backups').expect(409); // Not confirmed yet
    await call(admin, 'post', '/admin/backups/recovery-key/confirm', { code: 'AAAA' }).expect(409);
    await call(admin, 'post', '/admin/backups/recovery-key/confirm', { code: key.slice(-4) }).expect(204);
    expect(JSON.stringify(await overview())).not.toContain(key.slice(0, 9));
    const audit = await server.storage.pool.query(`SELECT target FROM audit_events WHERE action LIKE 'backup%'`);
    expect(JSON.stringify(audit.rows)).not.toContain(key.slice(0, 9));
  });

  it('are made on request, and shown with their result', async () => {
    await call(admin, 'post', '/admin/backups').expect(202);
    await work(w.worker);
    const now = await overview();
    expect(now.backups).toHaveLength(1);
    expect(now.backups[0]).toMatchObject({ files: 1, unreadable: 0, keyNumber: 1, checkedAt: null });
    expect(now).toMatchObject({ lastError: null, running: null, lastGood: now.backups[0].createdAt });
    await call(admin, 'post', `/admin/backups/${now.backups[0].name}/check`).expect(202);
    await call(admin, 'post', '/admin/backups/2020-01-01T00-00-00Z-abcdef/check').expect(404);
    await work(w.worker);
    expect((await overview()).backups[0]).toMatchObject({ damaged: 0, checkedAt: expect.any(String) });
  });

  it('run every day by themselves, once', async () => {
    await call(admin, 'put', '/admin/backups/settings', { enabled: true, hour: 2, timeZone: 'Asia/Kolkata' }).expect(200);
    await work(w.worker);
    const [first] = (await overview()).backups;
    expect((await overview()).backups).toHaveLength(1); // Turned on just now: the first one comes tonight
    await server.storage.pool.query(`UPDATE jobs SET started_at = started_at - INTERVAL '2 days', created_at = created_at - INTERVAL '2 days'`);
    await server.storage.pool.query(`UPDATE settings SET value = jsonb_set(value::jsonb, '{since}', to_jsonb((NOW() - INTERVAL '2 days')::text))::text WHERE key = 'backup_schedule'`);
    await work(w.worker);
    await work(w.worker);
    const now = await overview();
    expect((await server.storage.pool.query(`SELECT 1 FROM jobs WHERE kind = 'create'`)).rowCount).toBe(2);
    expect(now.backups).toHaveLength(1); // The newest of a day stays
    expect(now.backups[0].name > first.name).toBe(true);
    expect(Date.parse(now.next)).toBeGreaterThan(Date.now());
    const [job] = (await server.storage.pool.query(`SELECT created_by FROM jobs WHERE kind = 'create' ORDER BY created_at DESC LIMIT 1`)).rows;
    expect(job.created_by).toBeNull();
  });

  it('tell the administrators when they fail, when files are unreadable, and when none came for two days', async () => {
    const marker = path.join(disk, '6dainas-backup.json');
    const text = await fs.readFile(marker, 'utf8');
    await fs.rm(marker);
    await call(admin, 'post', '/admin/backups').expect(202);
    await work(w.worker);
    await settle();
    expect((await overview()).lastError).toContain('The backup disk is not there');
    expect(mail.mails.at(-1)).toMatchObject({ to: 'admin@example.com', text: expect.stringContaining('The backup disk is not there') });
    await fs.writeFile(marker, text);

    // The API warns by itself: a worker that does not run cannot. Once a day, not every ten minutes.
    const api = server.app.get(BackupsService);
    const sent = async () => {
      await server.app.get(MailService).settled();
      return mail.mails.splice(0).map((m) => m.text);
    };
    await sent();
    const later = (hours: number) => new Date(Date.now() + hours * 3600_000);
    await api.warn(later(49));
    await api.warn(later(49.2));
    expect(await sent()).toEqual([expect.stringContaining('no complete backup for more than two days')]);
    await api.warn(later(74));
    expect(await sent()).toHaveLength(1);
    await server.storage.pool.query(`INSERT INTO settings (key, value) VALUES ('worker_alive', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [later(-1).toISOString()]);
    await server.storage.pool.query(`DELETE FROM settings WHERE key = 'backup_warned'`);
    await api.warn();
    expect(await sent()).toEqual([expect.stringContaining('The worker does not run')]);
    expect((await overview()).problem).toContain('The worker does not run');
    await server.storage.pool.query(`DELETE FROM settings WHERE key IN ('worker_alive', 'backup_warned')`);
    // A backup from the future is no proof of anything
    await server.storage.pool.query(`UPDATE backups SET created_at = created_at + INTERVAL '5 years'`);
    await server.storage.pool.query(`UPDATE settings SET value = jsonb_set(value::jsonb, '{since}', to_jsonb((NOW() - INTERVAL '3 days')::text))::text WHERE key = 'backup_schedule'`);
    expect(await overview()).toMatchObject({ lastGood: null, late: true });
    await server.storage.pool.query(`UPDATE backups SET created_at = created_at - INTERVAL '5 years'`);

    const [blob] = (await server.storage.pool.query('SELECT hash FROM blobs')).rows;
    const fresh = await put(tom, 'soon damaged.bin', Buffer.from('will be damaged'));
    const hash = crypto.createHash('sha256').update('will be damaged').digest('hex');
    const file = path.join(server.storage.dataDir, 'blobs', hash.slice(0, 2), hash.slice(2, 4), hash);
    await fs.chmod(file, 0o600);
    await fs.writeFile(file, 'WILL be damaged');
    await call(admin, 'post', '/admin/backups').expect(202);
    await work(w.worker);
    await settle();
    const now = await overview();
    expect(now.backups[0]).toMatchObject({ unreadable: 1 });
    expect(now.lastGood).toBe(now.backups[1].createdAt); // The one before still counts as the last good one
    expect(mail.mails.at(-1)!.text).toContain('1 files could not be read');
    expect(blob.hash).not.toBe(hash);
    await call(tom, 'delete', `/files/${fresh.id}`).expect(204);
    await call(tom, 'delete', `/trash/${fresh.id}`).expect(200);
  });

  it('are tidied up without touching content that a remaining one needs', async () => {
    const count = async () => (await fs.readdir(path.join(disk, (await fs.readdir(disk)).find((d) => d.startsWith('server-'))!, 'content'), { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).length;
    const gone = await put(tom, 'only today.txt', Buffer.from('only in one backup'));
    const { id } = (await call(admin, 'post', '/admin/backups').expect(202)).body;
    await work(w.worker);
    // Not the first of the list: two backups of the same second have no order
    const withFile = (await call(admin, 'get', `/admin/backups/jobs/${id}`).expect(200)).body.result.name as string;
    await call(tom, 'delete', `/files/${gone.id}`).expect(204);
    await call(tom, 'delete', `/trash/${gone.id}`).expect(200);
    const before = await count();
    // That backup and all others of today become old: the newest of the same day stays instead of them
    await new Promise((done) => setTimeout(done, 1000 - (Date.now() % 1000))); // Of the same second either could stay
    await call(admin, 'post', '/admin/backups').expect(202);
    await work(w.worker);
    const left = (await overview()).backups as Array<{ name: string }>;
    expect(left.map((b) => b.name)).not.toContain(withFile);
    expect(await count()).toBe(before - 1);
    await call(admin, 'post', `/admin/backups/${left[0]!.name}/check`).expect(202);
    await work(w.worker);
    expect((await overview()).backups[0]).toMatchObject({ damaged: 0 });
  });

  it('are marked when they are damaged, with a mail, and healed by the next one', async () => {
    const dir = path.join(disk, (await fs.readdir(disk)).find((d) => d.startsWith('server-'))!);
    const flip = async (file: string) => {
      const data = await fs.readFile(file);
      data[data.length - 1]! ^= 1;
      await fs.writeFile(file, data);
    };
    const [today] = (await overview()).backups as Array<{ name: string }>;
    const file = (await fs.readdir(path.join(dir, 'content'), { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name))[0]!;
    await flip(file);
    mail.mails.splice(0);
    await call(admin, 'post', `/admin/backups/${today!.name}/check`).expect(202);
    await work(w.worker);
    await settle();
    expect((await overview()).backups[0]).toMatchObject({ damaged: 1 });
    expect((await overview()).problem).toContain('damaged');
    expect(mail.mails.at(-1)!.text).toContain('1 of');
    await call(admin, 'post', '/admin/backups').expect(202);
    await work(w.worker);
    expect((await overview()).backups.every((b: { damaged: number | null }) => !b.damaged)).toBe(true);
    expect((await overview()).problem).toBeNull();

    // The list itself
    const [newest] = (await overview()).backups as Array<{ name: string }>;
    await flip(path.join(dir, 'backups', `${newest!.name}.backup`));
    mail.mails.splice(0);
    await call(admin, 'post', `/admin/backups/${newest!.name}/check`).expect(202);
    await work(w.worker);
    await settle();
    expect(mail.mails.at(-1)!.text).toContain('cannot be restored');
    expect(await overview()).toMatchObject({ lastGood: null, problem: expect.stringContaining('damaged') });
    const { rows } = await server.storage.pool.query(`SELECT 1 FROM audit_events WHERE action = 'backup.check.failed'`);
    expect(rows).toHaveLength(2);
    await call(admin, 'post', '/admin/backups').expect(202);
    await work(w.worker);
    expect((await overview()).lastGood).not.toBeNull();
  });

  it('start again after the worker was killed in the middle', async () => {
    await call(admin, 'post', '/admin/backups').expect(202);
    await server.storage.pool.query(`UPDATE jobs SET state = 'running', started_at = NOW() WHERE state = 'queued'`);
    await call(admin, 'post', '/admin/backups').expect(409);
    const other = await workerFor(server, disk);
    const running = other.worker.run(() => Promise.resolve());
    const states = async () => (await server.storage.pool.query(`SELECT state, error FROM jobs WHERE kind = 'create' ORDER BY created_at DESC LIMIT 2`)).rows;
    // It is noted as interrupted, and the daily backup is repeated at once
    await expect.poll(states, { timeout: 8000 }).toEqual([{ state: 'done', error: null }, { state: 'failed', error: expect.stringContaining('Interrupted') }]);
    other.worker.stop();
    await running;
    await other.close();
    expect((await overview()).lastError).toBeNull();
  });
});

describe('A new server takes over a backup', () => {
  const setCookies = (agent: Agent) => agent;
  let old: TestServer;
  let fresh: TestServer;
  let disk: string;
  let w: Awaited<ReturnType<typeof workerFor>>;
  let key = '';
  const code = () => (fresh.app.get(AuthService) as unknown as { setupCode: string }).setupCode;
  const post = (agent: Agent | ReturnType<typeof request>, url: string, body: object) => agent.post(`/api/v1/setup/restore${url}`).send(body);

  beforeAll(async () => {
    disk = await newDisk();
    old = await startServer({ people: ['admin', 'tom', 'former'] });
    const admin = await old.signIn('admin');
    await put(await old.signIn('tom'), 'kept.txt', Buffer.from('kept'));
    const first = await workerFor(old, disk);
    await call(admin, 'post', '/admin/backups/disk').expect(202);
    await work(first.worker);
    key = (await call(admin, 'post', '/admin/backups/recovery-key').expect(201)).body.key;
    await call(admin, 'post', '/admin/backups/recovery-key/confirm', { code: key.slice(-4) }).expect(204);
    await call(admin, 'post', '/admin/backups').expect(202);
    await work(first.worker);
    for (const [url, body] of [['/look', { code: 'x' }], ['', { code: 'x', name: 'x', recoveryKey: key }], ['/continue', { code: 'x', recoveryKey: key }], ['/open', { administrator: 'admin', password: PASSWORD, disable: [], askEverybody: true }]] as const) {
      expect([401, 409], url).toContain((await post(old.http(), url, body)).status); // Never on a server that is in use
    }
    await first.close();
    fresh = await startServer();
    w = await workerFor(fresh, disk);
  });
  afterAll(async () => {
    await w.close();
    await Promise.all([old.close(), fresh.close()]);
    await fs.rm(disk, { recursive: true, force: true });
  });

  it('with the code from its log and the recovery key, and opens only for that browser', async () => {
    const mine = setCookies(request.agent(fresh.app.getHttpServer()));
    expect((await post(mine, '/look', { code: 'WRONG' }).expect(403)).body.code).toBe('WRONG_SETUP_CODE');
    const looking = post(mine, '/look', { code: code() }).then((r) => r);
    await expect.poll(() => w.worker.step(), { timeout: 5000 }).toBe(true);
    const [found] = (await looking).body.items as Array<{ name: string; keyNumber: number }>;
    expect(found!.keyNumber).toBe(1);
    expect((await post(mine, '', { code: code(), name: found!.name, recoveryKey: 'typo' }).expect(400)).body.code).toBe('WRONG_RECOVERY_KEY');

    // A key that looks right but belongs to another backup
    const { newRecoveryKey } = await import('../../apps/api/src/modules/backup/format');
    await post(mine, '', { code: code(), name: found!.name, recoveryKey: newRecoveryKey() }).expect(202);
    await fresh.http().get('/api/v1/setup/restore').expect(401);
    await work(w.worker);
    expect((await mine.get('/api/v1/setup/restore').expect(200)).body).toEqual({ state: 'failed', text: 'This is not recovery key number 1.' });

    await post(mine, '', { code: code(), name: found!.name, recoveryKey: key.toLowerCase() }).expect(202);
    const { rows } = await fresh.storage.pool.query(`SELECT input::text AS input FROM jobs WHERE kind = 'restore' AND state = 'queued'`);
    expect(rows[0].input).not.toContain(key.slice(0, 9));
    const setup = await fresh.http().post('/api/v1/setup').send({ code: code(), username: 'thief', displayName: 'T', password: PASSWORD });
    expect(setup.status).toBe(409); // Nobody sets it up while it is being restored
    await work(w.worker);
    // The page may be closed: the server notices by itself, and another browser can take over
    await expect.poll(async () => (await fresh.http().get('/api/v1/setup')).body.restored, { timeout: 8000 }).toBe(true);
    expect((await mine.get('/api/v1/setup/restore').expect(200)).body.state).toBe('restored');
    expect((await fresh.http().get('/api/v1/setup').expect(200)).body).toEqual({ needed: false, restored: true });
    await fresh.http().post('/api/v1/setup').send({ code: code(), username: 'thief', displayName: 'T', password: PASSWORD }).expect(409);
    await fresh.http().post('/api/v1/auth/login').send({ username: 'admin', password: PASSWORD }).expect(503);

    // Another browser: not without code and key; with both it takes over, and the first is out
    const other = request.agent(fresh.app.getHttpServer());
    await other.get('/api/v1/setup/restore/access').expect(401);
    await post(other, '/continue', { code: 'WRONG', recoveryKey: key }).expect(403);
    await post(other, '/continue', { code: code(), recoveryKey: newRecoveryKey() }).expect(403);
    await post(other, '/continue', { code: code(), recoveryKey: key }).expect(204);
    await mine.get('/api/v1/setup/restore/access').expect(401);
    const { people } = (await other.get('/api/v1/setup/restore/access').expect(200)).body;
    expect(people.map((p: { username: string }) => p.username)).toEqual(['admin', 'former', 'tom']);

    const open = (agent: Agent | ReturnType<typeof request>, more = {}) =>
      post(agent, '/open', { administrator: 'admin', password: 'chosen in the restore', disable: ['former'], askEverybody: true, ...more });
    await open(mine).expect(401);
    await open(fresh.http()).expect(401);
    await open(other, { administrator: 'tom' }).expect(409);
    await open(other, { password: 'short' }).expect(400);
    await open(other).expect(204);
    await open(other).expect(401);
    expect((await fresh.http().get('/api/v1/setup')).body).toEqual({ needed: false, restored: false });
    const admin = await fresh.signIn('admin', 'chosen in the restore');
    await fresh.http().post('/api/v1/auth/login').send({ username: 'former', password: PASSWORD }).expect(401);
    const tom = await fresh.signIn('tom', PASSWORD, 'new for tom too');
    expect(((await call(tom, 'get', '/files').expect(200)).body.items as Array<{ name: string }>).map((i) => i.name)).toEqual(['kept.txt']);
    await put(tom, 'works.txt', Buffer.from('works'));

    // The new machine goes on with backups after choosing the disk again
    expect((await call(admin, 'get', '/admin/backups').expect(200)).body).toMatchObject({ disk: false, previous: true, key: { number: 1, confirmed: true } });
    await call(admin, 'post', '/admin/backups/disk', { continueOld: true }).expect(202);
    await work(w.worker);
    expect((await call(admin, 'get', '/admin/backups')).body).toMatchObject({ disk: true, previous: false, backups: [{ files: 1 }] });
    await call(admin, 'post', '/admin/backups').expect(202);
    await work(w.worker);
    expect((await call(admin, 'get', '/admin/backups')).body.backups[0]).toMatchObject({ files: 2, unreadable: 0 });
  });
});
