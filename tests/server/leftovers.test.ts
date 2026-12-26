import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Lifecycle } from '../../apps/api/src/app.module';
import { unknownFiles } from '../../apps/api/src/maintenance/rescue';
import { Backup } from '../../apps/api/src/modules/backup/backup';
import { BackupsService } from '../../apps/api/src/modules/backup/backups.service';
import { FilesService } from '../../apps/api/src/modules/files/files.service';
import { BlobStore } from '../../apps/api/src/modules/files/blob-store';
import { BACKUP_LOCK } from '../../apps/api/src/modules/backup/lock';
import { blobFile, call, type Machine, machine, newest, put, sha, text } from '../helpers/machine';
import { createStorage, type Person } from '../helpers/test-server';
import { createConfiguredApp } from '../../apps/api/src/create-app';

describe('Content that nobody knows', () => {
  let m: Machine;
  let tom: Person;
  let files: FilesService;
  const sql = (q: string, values: unknown[] = []) => m.server.storage.pool.query(q, values);
  const drop = async (content: string) => {
    const file = blobFile(m, content);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  };
  const there = (content: string) => fs.stat(blobFile(m, content)).then(() => true, () => false);
  /** Looks again as if a day had gone by in this process. */
  const nextDay = async () => {
    (files as unknown as { lookedForLeftovers: number }).lookedForLeftovers = 0;
    return files.removeLeftovers();
  };
  const age = (days: number) => sql(`UPDATE leftovers SET seen_at = NOW() - make_interval(days => $1), looks = $1, counted_at = NOW()`, [days]);
  const noted = async () => (await sql('SELECT hash FROM leftovers ORDER BY hash')).rows.map((r) => r.hash as string);

  beforeAll(async () => {
    m = await machine(['admin', 'tom']);
    tom = await m.server.signIn('tom');
    files = m.server.app.get(FilesService);
  });
  afterAll(() => m.close());

  it('goes after a week, and nothing else', async () => {
    const mine = await put(tom, 'mine.txt', 'mine');
    const old = await put(tom, 'old.txt', 'an older version');
    await put(tom, 'old.txt', 'a newer version', { replaces: old.versionId });
    const trashed = await put(tom, 'trash.txt', 'in the trash');
    await call(tom, 'delete', `/files/${trashed.id}`).expect(204);
    await drop('left by a crash');
    const foreign = [path.join(m.server.storage.dataDir, 'blobs', 'README.txt'), path.join(path.dirname(blobFile(m, 'left by a crash')), 'notes.txt'), path.join(path.dirname(blobFile(m, 'left by a crash')), 'f'.repeat(64))];
    for (const f of foreign) await fs.writeFile(f, 'put there by somebody');

    await nextDay();
    expect(await noted()).toEqual([sha(Buffer.from('left by a crash'))]);
    await age(6);
    await nextDay();
    expect(await there('left by a crash')).toBe(true);
    await age(8);
    await files.removeLeftovers(); // Looked at today already
    expect(await there('left by a crash')).toBe(true);
    await nextDay();
    expect(await there('left by a crash')).toBe(false);
    expect(await noted()).toEqual([]);
    for (const content of ['mine', 'an older version', 'a newer version', 'in the trash']) expect(await there(content), content).toBe(true);
    for (const f of foreign) await fs.rm(f); // Fails if one is gone
    expect(await text(tom, mine.id)).toBe('mine');
  });

  it('stays when it is known again, and its week begins again when it was put there again', async () => {
    await drop('uploaded later');
    await drop('put there twice');
    await nextDay();
    await age(8);
    await put(tom, 'later.txt', 'uploaded later');
    await new Promise((r) => setTimeout(r, 20));
    await drop('put there twice');
    await nextDay();
    expect(await there('uploaded later')).toBe(true);
    expect(await there('put there twice')).toBe(true);
    expect(await noted()).toEqual([sha(Buffer.from('put there twice'))]);
    await nextDay();
    expect(await there('put there twice')).toBe(true);
    await age(8);
    await nextDay();
    expect(await there('put there twice')).toBe(false);
  });

  it('stays when an upload brings the same at the last moment', async () => {
    await drop('at the last moment');
    await nextDay();
    await age(8);
    const store = m.server.app.get(BlobStore);
    const real = store.stamp.bind(store);
    // After the look at the disk, and before anything is deleted
    const spy = vi.spyOn(store, 'stamp').mockImplementationOnce(async (hash) => {
      const stamp = await real(hash);
      await put(tom, 'moment.txt', 'at the last moment');
      return stamp;
    });
    await nextDay();
    spy.mockRestore();
    expect(await there('at the last moment')).toBe(true);
    await nextDay();
    expect(await noted()).toEqual([]);
  });

  it('stays while an upload that was interrupted at the end can go on', async () => {
    const data = Buffer.from('power failure at the end');
    const { id } = (await call(tom, 'post', '/uploads', { parentId: null, name: 'end.txt', size: data.length }).expect(201)).body;
    await tom.agent.put(`/api/v1/uploads/${id}?offset=0`).set('X-CSRF-Token', tom.csrf).set('Content-Type', 'application/octet-stream').send(data).expect(200);
    const store = m.server.app.get(BlobStore);
    const adopt = store.adopt.bind(store);
    vi.spyOn(store, 'adopt').mockImplementationOnce(async (...args) => {
      await adopt(...args);
      throw new Error('power failure');
    });
    await call(tom, 'post', `/uploads/${id}/complete`, { sha256: sha(data) }).expect(500);
    await nextDay();
    expect(await noted()).toEqual([]);
    const done = (await call(tom, 'post', `/uploads/${id}/complete`, { sha256: sha(data) }).expect(200)).body;
    expect(await text(tom, done.id)).toBe(data.toString());
  });

  it('stays while a backup is running, and while a restored copy needs it', async () => {
    await drop('during a backup');
    await nextDay();
    await age(8);
    const backup = new Client({ connectionString: m.server.storage.databaseUrl });
    await backup.connect();
    await backup.query('SELECT pg_advisory_lock($1)', [BACKUP_LOCK]);
    await nextDay();
    await backup.end();
    expect(await there('during a backup')).toBe(true);
    await nextDay();
    expect(await there('during a backup')).toBe(false);

    const only = await put(tom, 'only.txt', 'only in the copy');
    await m.job(m.admin, 'post', '/admin/backups');
    await call(tom, 'delete', `/files/${only.id}`).expect(204);
    await call(tom, 'delete', `/trash/${only.id}`).expect(200);
    expect(await there('only in the copy')).toBe(false);
    expect((await m.job(m.admin, 'post', '/admin/restores', { name: await newest(m) })).state).toBe('done');
    expect(await there('only in the copy')).toBe(true);
    await nextDay();
    expect(await noted()).toEqual([]);
    // Also if it was noted before the copy was made
    await sql('INSERT INTO leftovers (hash, stamp, seen_at, looks) VALUES ($1, $2, NOW() - INTERVAL \'8 days\', 8)', [sha(Buffer.from('only in the copy')), await m.server.app.get(BlobStore).stamp(sha(Buffer.from('only in the copy')))]);
    await nextDay();
    expect(await there('only in the copy')).toBe(true);
  });

  it('has its week only while the server runs, one look a day', async () => {
    await drop('seen on seven days');
    const row = async () => (await sql(`SELECT looks, seen_at > NOW() - INTERVAL '1 hour' AS new FROM leftovers`)).rows[0];
    const later = (hours: number) => sql(`UPDATE leftovers SET seen_at = seen_at - make_interval(hours => $1), counted_at = counted_at - make_interval(hours => $1), looked_at = looked_at - make_interval(hours => $1)`, [hours]);
    await nextDay();
    await nextDay(); // Started again: the same day
    expect(await row()).toEqual({ looks: 1, new: true });
    await later(24);
    await nextDay();
    expect(await row()).toEqual({ looks: 2, new: false });
    await later(24 * 8); // Off for a week
    await nextDay();
    expect(await row()).toEqual({ looks: 1, new: true });
    await later(-24 * 30); // The clock was ahead
    await nextDay();
    expect(await row()).toEqual({ looks: 1, new: true });
    for (let day = 2; day <= 8; day += 1) {
      await later(24);
      expect(await there('seen on seven days'), `day ${day}`).toBe(true);
      await nextDay();
    }
    expect(await there('seen on seven days')).toBe(false);
    // Older than a week, but found on a few days only
    await drop('seen on some days');
    await nextDay();
    await sql(`UPDATE leftovers SET seen_at = NOW() - INTERVAL '20 days', looks = 5`);
    await nextDay();
    expect(await there('seen on some days')).toBe(true);
    await fs.rm(blobFile(m, 'seen on some days'));
    await nextDay();
  });

  it('is not deleted without an administrator if there is much of it', async () => {
    const many = Array.from({ length: 21 }, (_, i) => `newer than the database ${i}`);
    for (const content of many) await drop(content);
    expect(await nextDay()).toBe(21);
    expect((await call(m.admin, 'get', '/admin/backups').expect(200)).body.unknownFiles).toBe(21);
    await age(8);
    expect(await nextDay()).toBe(0); // Told once
    for (const content of many) expect(await there(content)).toBe(true);
    expect((await unknownFiles(m.server.storage.pool, false)).count).toBe(21);
    await nextDay();
    expect(await there(many[0]!)).toBe(true);
    await unknownFiles(m.server.storage.pool, true);
    await drop('found after the decision');
    await nextDay();
    for (const content of many) expect(await there(content)).toBe(false);
    expect(await there('found after the decision')).toBe(true);
    expect((await call(m.admin, 'get', '/admin/backups').expect(200)).body.unknownFiles).toBe(0);
    await fs.rm(blobFile(m, 'found after the decision'));
    await nextDay();
    expect(await noted()).toEqual([]);
  });

  it('does not stop the other work when a folder cannot be read', async () => {
    const dir = path.dirname(path.dirname(blobFile(m, 'behind a locked door')));
    await drop('behind a locked door');
    const spy = vi.spyOn(m.server.app.get(BackupsService), 'warn');
    await fs.chmod(dir, 0o000);
    try {
      (files as unknown as { lookedForLeftovers: number }).lookedForLeftovers = 0;
      await m.server.app.get(Lifecycle).tidy();
      await m.server.app.get(Lifecycle).tidy();
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
      await fs.chmod(dir, 0o700);
      await fs.rm(blobFile(m, 'behind a locked door'));
    }
  });

  it('stays while a restore onto this server is not finished', async () => {
    await drop('from a restore');
    const mark = path.join(m.server.storage.dataDir, 'restore-in-progress');
    await fs.writeFile(mark, '{}');
    await nextDay();
    expect(await noted()).toEqual([]);
    await fs.rm(mark);
    await nextDay();
    expect(await noted()).toEqual([sha(Buffer.from('from a restore'))]);
  });
});

describe('A data folder on another machine', () => {
  it('is refused before anything is written', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dainas-net-'));
    const real = await fs.realpath(dir);
    const mounts = path.join(dir, 'mounts');
    const store = (dataDir: string) => Object.assign(new BlobStore({ dataDir } as never), { mounts });
    try {
      await fs.writeFile(mounts, `22 1 8:2 / / rw - ext4 /dev/sda2 rw\n40 22 0:50 / ${real} rw - nfs4 nas:/files rw\n`);
      await expect(store(path.join(dir, 'data')).start(null, async () => undefined)).rejects.toThrow(/lies on a network folder \(nfs4\)/);
      expect(await fs.readdir(dir)).toEqual(['mounts']);
      await fs.writeFile(mounts, `22 1 8:2 / / rw - ext4 /dev/sda2 rw\n`);
      await store(path.join(dir, 'data')).start(null, async () => undefined);
      expect(await fs.readdir(path.join(dir, 'data'))).toContain('instance-id');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('is refused before the database is changed, and before a restore copies anything', async () => {
    const storage = await createStorage();
    const mounts = path.join(storage.dataDir, '..', `${path.basename(storage.dataDir)}-mounts`);
    await fs.writeFile(mounts, `40 22 0:50 / ${await fs.realpath(storage.dataDir)} rw - cifs //nas/files rw\n`);
    try {
      const app = await createConfiguredApp({ nodeEnv: 'test', databaseUrl: storage.databaseUrl, dataDir: storage.dataDir, rateLimitEnabled: false, apiDocsEnabled: false });
      app.get(BlobStore).mounts = mounts;
      await expect(app.init()).rejects.toThrow(/network folder \(cifs\)/);
      expect((await storage.pool.query(`SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'`)).rowCount).toBe(0);
      const backup = new Backup(storage.pool, storage.dataDir, '/nowhere');
      backup.mounts = mounts;
      await expect(backup.restore('any', 'any')).rejects.toThrow(/network folder \(cifs\)/);
      expect(await fs.readdir(storage.dataDir)).toEqual([]);
    } finally {
      await fs.rm(mounts);
      await storage.remove();
    }
  });
});
