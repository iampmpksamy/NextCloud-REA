import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Lifecycle } from '../../apps/api/src/app.module';
import { MIGRATIONS, type Migration } from '../../apps/api/src/database/migrations';
import { migrateDown } from '../../apps/api/src/database/migrator';
import { codeAt, fromBase32, stepAt } from '../../apps/api/src/common/totp';
import { closedServer, openServer } from '../../apps/api/src/maintenance/rescue';
import { Backup, LIST_LOST } from '../../apps/api/src/modules/backup/backup';
import { decrypt, encrypt, encryptedSize, newRecoveryKey, PIECE, readRecoveryKey } from '../../apps/api/src/modules/backup/format';
import { BACKUP_LOCK, BACKUP_RUNNING } from '../../apps/api/src/modules/backup/lock';
import { DiskPlace } from '../../apps/api/src/modules/backup/place';
import { listBackups } from '../../apps/api/src/modules/backup/repository';
import { createStorage, PASSWORD, type Person, startServer, type TestServer, type TestStorage } from '../helpers/test-server';

const call = (p: Person, method: 'get' | 'post' | 'put' | 'delete', url: string, body?: object) => {
  const r = p.agent[method](`/api/v1${url}`).set('X-CSRF-Token', p.csrf);
  return body === undefined ? r : r.send(body);
};
async function put(p: Person, name: string, data: Buffer, more: object = {}) {
  const { id } = (await call(p, 'post', '/uploads', { parentId: null, name, size: data.length, ...more }).expect(201)).body;
  if (data.length) await p.agent.put(`/api/v1/uploads/${id}?offset=0`).set('X-CSRF-Token', p.csrf).set('Content-Type', 'application/octet-stream').send(data).expect(200);
  return (await call(p, 'post', `/uploads/${id}/complete`, { sha256: crypto.createHash('sha256').update(data).digest('hex') }).expect(200)).body as { id: string; versionId: string };
}
const everyFile = async (dir: string) =>
  (await fs.readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
/** The only folder of a server on this disk. */
const ownFolder = async (disk: string) => path.join(disk, (await fs.readdir(disk)).filter((d) => d.startsWith('server-')).sort()[0]!);
const folder = () => fs.mkdtemp(path.join(os.tmpdir(), 'dainas-backup-'));

async function ready(storage: TestStorage, disk: string): Promise<{ backup: Backup; key: string }> {
  const backup = new Backup(storage.pool, storage.dataDir, disk);
  await backup.useTarget(true);
  const { key } = await backup.newKey();
  await backup.confirmKey(key.slice(-4));
  return { backup, key };
}

describe('Files of a backup', () => {
  const key = crypto.randomBytes(32);
  const seal = async (data: Buffer, purpose = 'a') => Buffer.concat(await Readable.from(encrypt(key, purpose, Readable.from([data]))).toArray());
  const open = async (data: Buffer, purpose = 'a', k = key) => Buffer.concat(await Readable.from(decrypt(k, purpose, Readable.from([data]))).toArray());

  it('come back the same at every awkward size', async () => {
    for (const size of [0, 1, PIECE - 1, PIECE, PIECE + 1, 2 * PIECE, 2 * PIECE + 17]) {
      const data = crypto.randomBytes(size);
      const sealed = await seal(data);
      expect(sealed.length, `size ${size}`).toBe(encryptedSize(size));
      expect((await open(sealed)).equals(data), `size ${size}`).toBe(true);
    }
  });

  it('show every change, and an end that is missing', async () => {
    const data = crypto.randomBytes(3 * PIECE);
    const sealed = await seal(data);
    const [head, piece] = [36, PIECE + 16];
    const changed = (at: number) => {
      const copy = Buffer.from(sealed);
      copy[at]! ^= 1;
      return copy;
    };
    const cases: Array<[string, Buffer]> = [
      ...[0, 5, head, head + piece - 1, head + piece, sealed.length - 1].map((at): [string, Buffer] => [`byte ${at}`, changed(at)]),
      ['cut in a piece', sealed.subarray(0, sealed.length - 5)],
      ['cut between pieces', sealed.subarray(0, head + 2 * piece)],
      ['only the head', sealed.subarray(0, head)],
      ['nothing', Buffer.alloc(0)],
      ['pieces swapped', Buffer.concat([sealed.subarray(0, head), sealed.subarray(head + piece, head + 2 * piece), sealed.subarray(head, head + piece), sealed.subarray(head + 2 * piece)])],
      ['a piece twice', Buffer.concat([sealed.subarray(0, head + piece), sealed.subarray(head)])],
      ['something behind it', Buffer.concat([sealed, Buffer.from('x')])]
    ];
    for (const [what, bytes] of cases) await expect(open(bytes), what).rejects.toThrow('damaged');
    await expect(open(sealed, 'b')).rejects.toThrow('damaged');
    await expect(open(sealed, 'a', crypto.randomBytes(32))).rejects.toThrow('damaged');
  });

  it('need a key that shows typing mistakes', () => {
    const recovery = newRecoveryKey();
    expect(recovery).toMatch(/^([A-Z0-9]{4}-){5}[A-Z0-9]{4}$/);
    expect(readRecoveryKey(` ${recovery.toLowerCase().replace(/-/g, ' ')} `)).toBe(recovery);
    const other = recovery[0] === 'A' ? 'B' : 'A';
    for (const wrong of [other + recovery.slice(1), recovery.slice(0, -1), recovery.slice(5) + '-' + recovery.slice(0, 4), '']) {
      expect(() => readRecoveryKey(wrong), wrong).toThrow('not a recovery key');
    }
  });
});

describe('Backup and restore', () => {
  let server: TestServer;
  let disk: string;
  let backup: Backup;
  let key: string;
  let tom: Person;
  let first: string;
  const big = crypto.randomBytes(2 * PIECE + 5);
  const fresh: TestStorage[] = [];
  const empty = async () => {
    const storage = await createStorage();
    fresh.push(storage);
    return storage;
  };
  /** All rows, except what a restore changes on purpose. */
  const rows = async (storage: TestStorage) => {
    const result: Record<string, unknown> = {};
    for (const t of ['users', 'spaces', 'memberships', 'nodes', 'versions', 'blobs', 'second_factors', 'recovery_codes', 'passkeys', 'preferences', 'audit_events']) {
      result[t] = (await storage.pool.query(`SELECT (to_jsonb(t) - 'trashed_at' - 'replaced_at')::text AS row FROM ${t} t ORDER BY 1`)).rows;
    }
    return result;
  };

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'former'] });
    tom = await server.signIn('tom');
    disk = await folder();
    const plan = await put(tom, 'secret plan.txt', Buffer.from('the first version'));
    await put(tom, 'secret plan.txt', Buffer.from('the second version'), { replaces: plan.versionId });
    await put(tom, 'big.bin', big);
    await put(tom, 'empty.txt', Buffer.alloc(0));
    const old = await put(tom, 'old.txt', Buffer.from('thrown away'));
    await call(tom, 'delete', `/files/${old.id}`).expect(204);
    const studio = (await call(tom, 'post', '/workspaces', { name: 'Studio', kind: 'business' }).expect(201)).body;
    await call(tom, 'post', `/workspaces/${studio.id}/members`, { username: 'former' }).expect(201);
    await call(tom, 'post', '/uploads', { parentId: null, name: 'half.bin', size: 100 }).expect(201);
  });
  afterAll(async () => {
    await server.close();
    await Promise.all(fresh.map((s) => s.remove()));
    await fs.rm(disk, { recursive: true, force: true });
  });

  it('does not start before disk and key are ready', async () => {
    backup = new Backup(server.storage.pool, server.storage.dataDir, disk);
    await expect(backup.create()).rejects.toThrow('recovery key');
    await expect(backup.newKey()).rejects.toThrow('disk first');
    await expect(new Backup(server.storage.pool, server.storage.dataDir, server.storage.dataDir).useTarget(false)).rejects.toThrow('same disk');
    await expect(new Backup(server.storage.pool, server.storage.dataDir, path.join(disk, 'nowhere')).useTarget(true)).rejects.toThrow('no backup disk');
    await backup.useTarget(true);
    ({ key } = await backup.newKey());
    await expect(backup.create()).rejects.toThrow('recovery key');
    const abandoned = key;
    ({ key } = await backup.newKey()); // The page was closed before the first one was written down
    expect(key).not.toBe(abandoned);
    await expect(backup.confirmKey('AAAA')).rejects.toThrow('last group');
    await backup.confirmKey(key.slice(-4).toLowerCase());
    const { rows: stored } = await server.storage.pool.query(`SELECT value FROM settings WHERE key = 'backup_key'`);
    expect(stored[0].value).not.toContain(key);
  });

  it('copies everything once, and shows nothing of it on the disk', async () => {
    const one = await backup.create();
    first = one.name;
    expect(one.report).toMatchObject({ people: 3, files: 5, copied: 5, unreadable: [] });
    const again = await backup.create();
    expect(again.report).toMatchObject({ files: 5, copied: 0 });
    expect(await listBackups(new DiskPlace(disk))).toHaveLength(2);
    expect(await backup.check(first)).toEqual({ files: 5, damaged: [], listDamaged: false });
    const hashes = (await server.storage.pool.query('SELECT hash FROM blobs')).rows.map((r) => String(r.hash));
    for (const file of await everyFile(disk)) {
      const text = (await fs.readFile(file)).toString('latin1');
      // Long words only: three letters turn up by chance in megabytes of random bytes
      for (const word of ['secret plan', 'second version', 'former', 'Studio', key, ...hashes]) expect(text.includes(word) && !file.endsWith('.json'), `${word} in ${file}`).toBe(false);
      for (const hash of hashes) expect(file).not.toContain(hash);
      expect(file).not.toMatch(/\.part$|\.unfinished$/);
    }
  });

  it('refuses when the disk is not there, instead of writing somewhere else', async () => {
    const hole = await folder();
    await expect(new Backup(server.storage.pool, server.storage.dataDir, hole).create()).rejects.toThrow('not there');
    expect(await fs.readdir(hole)).toEqual([]);
    const other = await folder();
    await fs.writeFile(path.join(other, '6dainas-backup.json'), JSON.stringify({ format: 1, id: crypto.randomUUID() }));
    await expect(new Backup(server.storage.pool, server.storage.dataDir, other).create()).rejects.toThrow('not there');
    await Promise.all([hole, other].map((d) => fs.rm(d, { recursive: true })));
  });

  it('keeps what a backup needs, even if somebody deletes it for good meanwhile', async () => {
    const gone = await put(tom, 'gone soon.txt', Buffer.from('deleted while the backup runs'));
    const hash = crypto.createHash('sha256').update('deleted while the backup runs').digest('hex');
    const file = path.join(server.storage.dataDir, 'blobs', hash.slice(0, 2), hash.slice(2, 4), hash);
    const holder = await server.storage.pool.connect();
    try {
      await holder.query('SELECT pg_advisory_lock($1), pg_advisory_lock($2)', [BACKUP_LOCK, BACKUP_RUNNING]);
      await expect(backup.create()).rejects.toThrow('Another backup');
      await call(tom, 'delete', `/files/${gone.id}`).expect(204);
      await call(tom, 'delete', `/trash/${gone.id}`).expect(200);
      await server.app.get(Lifecycle).tidy();
      expect((await fs.stat(file)).size).toBeGreaterThan(0);
      await holder.query('SELECT pg_advisory_unlock($1), pg_advisory_unlock($2)', [BACKUP_LOCK, BACKUP_RUNNING]);
    } finally {
      holder.release();
    }
    await server.app.get(Lifecycle).tidy();
    await expect(fs.stat(file)).rejects.toThrow('ENOENT');
  });

  it('brings everything back onto an empty server, where nobody comes in before it is opened', async () => {
    // A second factor needs the server key, which is part of the backup
    const setup = (await call(tom, 'post', '/account/second-factor').expect(201)).body;
    await call(tom, 'post', '/account/second-factor/finish', { ticket: setup.ticket, code: codeAt(fromBase32(setup.secret), stepAt(Date.now())) }).expect(204);
    // As if the backup were made of a server where these had almost run out
    await server.storage.pool.query(`UPDATE nodes SET trashed_at = trashed_at - INTERVAL '200 days'; UPDATE versions SET replaced_at = replaced_at - INTERVAL '200 days'`);
    const { name } = await backup.create();
    const before = await rows(server.storage);
    const times = `SELECT (SELECT COUNT(*) FROM nodes WHERE trashed_at IS NOT NULL AND purged_at IS NULL) AS trashed, (SELECT COUNT(*) FROM versions WHERE replaced_at IS NOT NULL) AS replaced,
      LEAST((SELECT MIN(trashed_at) FROM nodes WHERE purged_at IS NULL), (SELECT MIN(replaced_at) FROM versions)) > NOW() - INTERVAL '1 day' AS fresh`;
    const [aged] = (await server.storage.pool.query(times)).rows;
    await put(tom, 'after the backup.txt', Buffer.from('not in it'));

    const storage = await empty();
    const machine = new Backup(storage.pool, storage.dataDir, disk);
    await expect(machine.restore(name, newRecoveryKey())).rejects.toThrow('not recovery key number 1');
    await expect(machine.restore(name, 'typo')).rejects.toThrow('not a recovery key');
    expect(await fs.readdir(storage.dataDir)).toEqual([]); // Key wrong: nothing changes
    expect(await machine.restore(name, key)).toMatchObject({ files: 5, missing: [] });
    expect(await rows(storage)).toEqual(before);
    const generation = async (s: TestStorage) => (await s.pool.query(`SELECT value FROM settings WHERE key = 'generation'`)).rows[0].value;
    expect(await generation(storage)).not.toBe(await generation(server.storage)); // Devices have to compare everything
    expect(Number(aged.replaced)).toBeGreaterThan(0);
    expect((await storage.pool.query(times)).rows[0]).toEqual({ ...aged, fresh: true }); // Otherwise the first clean-up would delete them
    for (const t of ['sessions', 'uploads', 'tickets', 'device_logins']) expect((await storage.pool.query(`SELECT 1 FROM ${t}`)).rowCount, t).toBe(0);
    await expect(machine.restore(name, key)).rejects.toThrow('already has files');

    const restored = await startServer({ storage });
    try {
      const login = (username: string, password: string) => restored.http().post('/api/v1/auth/login').send({ username, password });
      expect((await login('admin', PASSWORD).expect(503)).body.code).toBe('NOT_OPENED');
      const closed = (await closedServer(storage.pool))!;
      expect(closed.people.map((p) => [p.username, p.role, p.workspaces])).toEqual([['admin', 'admin', []], ['former', 'member', ['Studio (member)']], ['tom', 'member', ['Studio (owner)']]]);
      await expect(openServer(storage.pool, 'tom', [])).rejects.toThrow('no administrator');
      await expect(openServer(storage.pool, 'admin', ['nobody'])).rejects.toThrow('no account');
      await expect(openServer(storage.pool, 'admin', ['Admin'])).rejects.toThrow('cannot be disabled');
      await login('admin', PASSWORD).expect(503);
      const { password } = await openServer(storage.pool, 'admin', ['former']);
      await expect(openServer(storage.pool, 'admin', [])).rejects.toThrow('open already');

      await login('admin', PASSWORD).expect(401);
      await restored.signIn('admin', password, 'chosen after the restore');
      await login('former', PASSWORD).expect(401);
      const step = (await login('tom', PASSWORD).expect(200)).body;
      await storage.pool.query('UPDATE second_factors SET last_step = 0');
      const second = (await restored.http().post('/api/v1/auth/second-factor').send({ ticket: step.secondFactor.ticket, code: codeAt(fromBase32(setup.secret), stepAt(Date.now())) }).expect(200)).body;
      const agent = (await import('supertest')).default.agent(restored.app.getHttpServer());
      const me = (await agent.post('/api/v1/auth/first-password').send({ token: second.firstPassword.ticket, password: 'a new one for tom' }).expect(200)).body;
      const again: Person = { agent, csrf: me.csrfToken, id: me.user.id };
      const items = (await call(again, 'get', '/files').expect(200)).body.items as Array<{ id: string; name: string }>;
      expect(items.map((i) => i.name).sort()).toEqual(['big.bin', 'empty.txt', 'secret plan.txt']);
      const content = await agent.get(`/api/v1/files/${items.find((i) => i.name === 'big.bin')!.id}/content`).buffer(true).parse((res, done) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c)).on('end', () => done(null, Buffer.concat(parts)));
      });
      expect((content.body as Buffer).equals(big)).toBe(true);
      await put(again, 'works again.txt', Buffer.from('new'));
      // Its own next backup needs a disk to be named again. It keeps apart from the original, which may still be alive.
      const clone = new Backup(storage.pool, storage.dataDir, disk);
      await expect(clone.create()).rejects.toThrow('disk first');
      const before = (await listBackups(new DiskPlace(disk))).map((b) => b.name);
      await clone.useTarget(true);
      await expect(clone.remove([before[0]!])).rejects.toThrow('Only backups of this server');
      const own = await clone.create();
      expect(own.report.copied).toBe(own.report.files); // Everything anew in its own folder
      await clone.remove([]);
      expect((await backup.check(before[0]!)).damaged).toEqual([]);
      expect(new Set((await listBackups(new DiskPlace(disk))).map((b) => b.server)).size).toBe(2);
      // The old machine is gone for good: its folder goes over, and the original would simply start a new one
      const third = await empty();
      const heir = new Backup(third.pool, third.dataDir, disk);
      await heir.restore(name, key);
      await heir.useTarget(true, true);
      const { report } = await heir.create();
      expect(report.copied).toBe(0);
      expect((await backup.create()).report.unreadable).toEqual([]);
      await fs.rename(path.join(disk, `server-${await heir.owner()}-key-1`), path.join(disk, `server-${await backup.owner()}-key-1-x`));
      await fs.rm(path.join(disk, `server-${await backup.owner()}-key-1`), { recursive: true });
      await fs.rename(path.join(disk, `server-${await backup.owner()}-key-1-x`), path.join(disk, `server-${await backup.owner()}-key-1`));
      await fs.rm(path.join(disk, `server-${await clone.owner()}-key-1`), { recursive: true });
    } finally {
      await restored.close();
    }
  });

  it('goes on after an interruption, and names what is damaged', async () => {
    const [newest] = await listBackups(new DiskPlace(disk));
    const content = (await everyFile(path.join(await ownFolder(disk), 'content'))).sort();
    const victim = content[0]!;
    const good = await fs.readFile(victim);
    const bad = Buffer.from(good);
    bad[bad.length - 1]! ^= 1;
    await fs.writeFile(victim, bad);

    const storage = await empty();
    const machine = new Backup(storage.pool, storage.dataDir, disk);
    await expect(machine.restore(newest!.name, key)).rejects.toThrow(/1 of \d+ files of this backup are damaged[\s\S]*[0-9a-f]{64}/);
    expect((await storage.pool.query(`SELECT 1 FROM pg_class WHERE relname = 'users'`)).rowCount).toBe(0);
    // Started in between, it is a new server, and the restore can go on
    const between = await startServer({ storage });
    await between.http().get('/api/v1/setup').expect(200, { needed: true, restored: false });
    await between.close();

    // The disk is repaired: the same command goes on. (The server made empty tables when it was started in between.)
    await fs.writeFile(victim, good);
    expect(await machine.restore(newest!.name, key)).toMatchObject({ missing: [] });
    await (await startServer({ storage })).close();

    // Checking finds it too, and the next backup copies it again
    await fs.writeFile(victim, bad);
    expect((await backup.check(newest!.name)).damaged).toHaveLength(1);
    expect((await backup.create()).report.copied).toBeGreaterThanOrEqual(1);
    expect((await backup.check((await listBackups(new DiskPlace(disk)))[0]!.name)).damaged).toEqual([]);
  });

  it('says which files of the server were unreadable, and restores the others on request', async () => {
    const hash = crypto.createHash('sha256').update(big).digest('hex');
    const file = path.join(server.storage.dataDir, 'blobs', hash.slice(0, 2), hash.slice(2, 4), hash);
    const target = await folder();
    const other = await ready(server.storage, target);
    const right = await fs.readFile(file);
    await fs.chmod(file, 0o600);
    const wrong = Buffer.from(right);
    wrong[10]! ^= 1;
    await fs.writeFile(file, wrong);
    const { name, report } = await other.backup.create();
    expect(report.unreadable).toEqual([hash]);
    expect(report.files).toBeGreaterThan(4);
    await fs.writeFile(file, right);

    const storage = await empty();
    const machine = new Backup(storage.pool, storage.dataDir, target);
    await expect(machine.restore(name, other.key)).rejects.toThrow('--without-damaged');
    expect((await machine.restore(name, other.key, undefined, { withoutDamaged: true })).missing).toEqual([hash]);
    // Key number 2 opens nothing of key number 1, and the other way round
    expect((await listBackups(new DiskPlace(target)))[0]!.keyNumber).toBe(2);
    const old = new Backup(server.storage.pool, server.storage.dataDir, disk);
    expect((await old.check(first)).damaged).toEqual([]); // The server still knows its earlier key
    await expect(old.check(first, other.key)).rejects.toThrow('not recovery key number 1');
    expect((await new Backup(server.storage.pool, server.storage.dataDir, disk).check(first, key)).damaged).toEqual([]);
    await fs.rm(target, { recursive: true });
  });

  it('tells a wrong key from a damaged proof, and a damaged list from a good backup', async () => {
    const target = await folder();
    const { backup: own, key: secret } = await ready(server.storage, target);
    const { name } = await own.create();
    const dir = await ownFolder(target);
    const flip = async (file: string, at = -1) => {
      const data = await fs.readFile(file);
      data[at < 0 ? data.length + at : at]! ^= 1;
      await fs.writeFile(file, data);
    };
    await flip(path.join(dir, 'proof'));
    expect((await own.check(name)).damaged).toEqual([]); // The second copy
    await fs.rm(path.join(dir, 'proof'));
    await flip(path.join(dir, 'proof-2'));
    await expect(own.check(name, newRecoveryKey())).rejects.toThrow('not recovery key');
    expect((await own.check(name, secret)).damaged).toEqual([]); // The list itself proves the key
    expect((await fs.readdir(dir)).sort()).toEqual(['backups', 'content', 'proof', 'proof-2']);

    await flip(path.join(dir, 'backups', `${name}.backup`));
    expect(await own.check(name)).toEqual({ files: 0, damaged: [], listDamaged: true });
    expect((await own.holes([name])).get(name)).toBe(LIST_LOST);
    const storage = await empty();
    await expect(new Backup(storage.pool, storage.dataDir, target).restore(name, secret)).rejects.toThrow('Try an older one');
    expect(await fs.readdir(storage.dataDir)).toEqual([]);
    expect((await storage.pool.query(`SELECT 1 FROM pg_class WHERE relname = 'users'`)).rowCount).toBe(0);
    await fs.rm(target, { recursive: true });
  });

  it('restores what it can when the disk has a bad spot, and stops when the disk goes away', async () => {
    const target = await folder();
    const { backup: own, key: secret } = await ready(server.storage, target);
    const { name, report } = await own.create();
    const dir = await ownFolder(target);
    const [victim] = (await everyFile(path.join(dir, 'content'))).sort();
    // Reading it gives an error of the system, not wrong bytes
    await fs.rm(victim!);
    await fs.mkdir(victim!);
    const storage = await empty();
    const machine = new Backup(storage.pool, storage.dataDir, target);
    await expect(machine.restore(name, secret)).rejects.toThrow(/1 of \d+ files/);
    expect(await machine.restore(name, secret, undefined, { withoutDamaged: true })).toMatchObject({ files: report.files - 1 });

    const other = await empty();
    const marker = path.join(target, '6dainas-backup.json');
    const machine2 = new Backup(other.pool, other.dataDir, target);
    let first = true;
    machine2.tick = () => {
      if (first) void fs.rename(dir, `${dir}-away`).then(() => fs.rm(marker));
      first = false;
    };
    await expect(machine2.restore(name, secret)).rejects.toThrow('went away');
    await fs.rm(target, { recursive: true });
  });

  it('refuses a backup of a newer version before it touches anything', async () => {
    const target = await folder();
    const { backup: own, key: secret } = await ready(server.storage, target);
    const { rows: before } = await server.storage.pool.query('SELECT * FROM schema_migrations ORDER BY id');
    await server.storage.pool.query(`INSERT INTO schema_migrations (id, name, fingerprint) VALUES (999, 'later', 'x')`);
    await expect(own.create()).rejects.toThrow('being updated');
    await server.storage.pool.query('DELETE FROM schema_migrations WHERE id = 999');
    expect((await server.storage.pool.query('SELECT * FROM schema_migrations ORDER BY id')).rows).toEqual(before);
    const { name } = await own.create();
    const { MIGRATIONS } = await import('../../apps/api/src/database/migrations');
    const last = (MIGRATIONS as unknown as unknown[]).pop()!;
    try {
      const storage = await empty();
      await fs.writeFile(path.join(storage.dataDir, 'untouched'), '');
      await expect(new Backup(storage.pool, storage.dataDir, target).restore(name, secret)).rejects.toThrow('newer version');
      expect(await fs.readdir(storage.dataDir)).toEqual(['untouched']);
    } finally {
      (MIGRATIONS as unknown as unknown[]).push(last);
    }
    await fs.rm(target, { recursive: true });
  });

  it('can be restored again after a crash at any point', async () => {
    const [newest] = await listBackups(new DiskPlace(disk));
    for (const where of ['before the rows', 'after the rows'] as const) {
      const storage = await empty();
      const machine = new Backup(storage.pool, storage.dataDir, disk);
      const real = storage.pool.connect.bind(storage.pool);
      if (where === 'before the rows') {
        // The connection for the rows is refused: tables may exist, rows do not
        type Callback = Parameters<typeof real>[0];
        (storage.pool as unknown as { connect: unknown }).connect = (done?: Callback) => (done ? real(done) : Promise.reject(new Error('killed')));
        await expect(machine.restore(newest!.name, key)).rejects.toThrow('killed');
        storage.pool.connect = real;
        await (await startServer({ storage })).close();
        await machine.restore(newest!.name, key);
      } else {
        await machine.restore(newest!.name, key);
        await fs.writeFile(path.join(storage.dataDir, 'restore-in-progress'), JSON.stringify({ name: newest!.name, failed: null }));
      }
      const back = await startServer({ storage });
      await back.http().get('/api/v1/setup').expect(200, { needed: false, restored: true });
      await expect(fs.stat(path.join(storage.dataDir, 'restore-in-progress'))).rejects.toThrow('ENOENT');
      // Opened by the command, while the server runs: the page follows
      await openServer(storage.pool, 'admin', []);
      await back.http().get('/api/v1/setup').expect(200, { needed: false, restored: false });
      await back.close();
    }
  });

  it('waits for a clean-up instead of failing, and does not hold open files after damage', async () => {
    const target = await folder();
    const { backup: own } = await ready(server.storage, target);
    const cleaning = await server.storage.pool.connect();
    await cleaning.query('BEGIN');
    await cleaning.query('SELECT pg_advisory_xact_lock_shared($1)', [BACKUP_LOCK]);
    const made = own.create();
    await expect
      .poll(async () => Number((await server.storage.pool.query(`SELECT COUNT(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event = 'advisory'`)).rows[0].n), { timeout: 10_000 })
      .toBe(1);
    await cleaning.query('COMMIT');
    cleaning.release();
    const { name } = await made;
    for (const file of await everyFile(path.join(await ownFolder(target), 'content'))) {
      const data = await fs.readFile(file);
      data[40]! ^= 1;
      await fs.writeFile(file, data);
    }
    if (process.platform === 'linux') {
      const open = async () => (await fs.readdir('/proc/self/fd')).length;
      const before = await open();
      expect((await own.check(name)).damaged.length).toBeGreaterThan(3);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(await open()).toBeLessThanOrEqual(before + 1);
    }
    await fs.rm(target, { recursive: true });
  });

  it('of an older version is brought to this one when it is restored', async () => {
    const list = MIGRATIONS as Migration[];
    const [old, storage] = [await createStorage(), await empty()];
    const target = await folder();
    const before = await startServer({ storage: old, people: ['admin'] });
    await migrateDown(old.pool, 2);
    const later = list.splice(2); // As the server was before older versions and sharing
    let made: { name: string; key: string };
    try {
      const { backup: own, key: ownKey } = await ready(old, target);
      const { rows } = await old.pool.query(`SELECT id, space_id FROM (SELECT gen_random_uuid() AS id, s.id AS space_id FROM spaces s LIMIT 1) x`);
      const hashes = ['old text', 'new text'].map((t) => crypto.createHash('sha256').update(t).digest('hex'));
      for (const [n, t] of ['old text', 'new text'].entries()) {
        const at = path.join(old.dataDir, 'blobs', hashes[n]!.slice(0, 2), hashes[n]!.slice(2, 4));
        await fs.mkdir(at, { recursive: true });
        await fs.writeFile(path.join(at, hashes[n]!), t);
      }
      await old.pool.query(`INSERT INTO blobs (hash, size) SELECT h, 8 FROM unnest($1::text[]) h`, [hashes]);
      await old.pool.query(`WITH n AS (INSERT INTO nodes (id, space_id, name, name_key, kind, version_id, revision) VALUES ($1, $2, 'a.txt', 'a.txt', 'file', md5('1')::uuid, 1) RETURNING id)
        INSERT INTO versions (id, node_id, blob_hash, size, mime_type, created_at) SELECT md5(i::text)::uuid, n.id, ($3::text[])[i + 1], 8, 'text/plain', NOW() - make_interval(days => 200 - i) FROM n, generate_series(0, 1) i`, [rows[0].id, rows[0].space_id, hashes]);
      await old.pool.query('UPDATE spaces SET used_bytes = 16');
      made = { name: (await own.create()).name, key: ownKey };
      await before.close();
    } finally {
      list.push(...later);
    }
    await new Backup(storage.pool, storage.dataDir, target).restore(made.name, made.key);
    const { rows: versions } = await storage.pool.query(`SELECT replaced_at IS NULL AS current, replaced_at > NOW() - INTERVAL '1 day' AS fresh FROM versions ORDER BY created_at`);
    expect(versions).toEqual([{ current: false, fresh: true }, { current: true, fresh: null }]);
    const restored = await startServer({ storage });
    await restored.app.get(Lifecycle).tidy();
    expect((await storage.pool.query('SELECT 1 FROM versions')).rowCount).toBe(2);
    await restored.close();
    expect((await storage.pool.query('SELECT COUNT(*) AS n FROM shares')).rows[0].n).toBe('0');
    expect((await storage.pool.query('SELECT MAX(id) AS v FROM schema_migrations')).rows[0].v).toBe(MIGRATIONS.length);
    await old.remove();
  });
});
