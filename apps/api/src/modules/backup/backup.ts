import crypto from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import type { Pool } from 'pg';
import { SERVER_KEY_FILE, readServerKey, ServerKey } from '../../common/server-key';
import { syncDirectory } from '../../common/sync-directory';
import { APP_VERSION, type AppConfig } from '../../config';
import { MIGRATIONS } from '../../database/migrations';
import { restoreRows, snapshotLines } from '../../database/snapshot';
import { CLOSED_SETTING } from '../auth/sessions.service';
import { DamagedBackupError, newRecoveryKey } from './format';
import { BACKUP_LOCK } from './lock';
import { BackupFolder, listBackups, prepareFolder, readMarker, type Report } from './repository';

const KEY_SETTING = 'backup_key';
const TARGET_SETTING = 'backup_target';
const RESTORING = 'restore-in-progress';
type Say = (text: string) => void;
interface StoredKey {
  number: number;
  /** Encrypted with the server key, so that backups run without anybody typing. */
  sealed: string;
  confirmed: boolean;
}
interface Head {
  dainas: 'backup';
  format: 1;
  createdAt: string;
  appVersion: string;
  instanceId: string;
  serverKey: string;
}

export class BackupError extends Error {}

/** Backs up a running server, and brings it back onto an empty machine. */
export class Backup {
  constructor(
    private readonly pool: Pool,
    private readonly dataDir: string,
    private readonly folder: string
  ) {}

  private async setting(key: string): Promise<string | null> {
    const { rows } = await this.pool.query<{ value: string }>('SELECT value FROM settings WHERE key = $1', [key]);
    return rows[0]?.value ?? null;
  }

  private async save(key: string, value: string): Promise<void> {
    await this.pool.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
  }

  private async serverKey(): Promise<ServerKey> {
    const key = new ServerKey({ dataDir: this.dataDir } as AppConfig);
    const id = await this.setting('server_key_id');
    if (!id) throw new BackupError('Start the server once before the first backup.');
    await key.start(id, () => Promise.resolve());
    return key;
  }

  private async storedKey(): Promise<StoredKey | null> {
    const text = await this.setting(KEY_SETTING);
    return text ? (JSON.parse(text) as StoredKey) : null;
  }

  // ── Before the first backup ──

  /** Shown once. Backups do not start before the owner has proved that it was saved. */
  async newKey(): Promise<{ number: number; key: string }> {
    const old = await this.storedKey();
    // Never below what lies on the disk: a server set up again must not reuse a number.
    const used = (await listBackups(this.folder).catch(() => [])).map((b) => b.keyNumber);
    const number = Math.max(old?.number ?? 0, ...used) + 1;
    const key = newRecoveryKey();
    const sealed = (await this.serverKey()).seal(`backup-key:${number}`, key);
    await this.save(KEY_SETTING, JSON.stringify({ number, sealed, confirmed: false } satisfies StoredKey));
    return { number, key };
  }

  async confirmKey(lastGroup: string): Promise<void> {
    const stored = await this.storedKey();
    if (!stored) throw new BackupError('Make a recovery key first.');
    const key = (await this.serverKey()).open(`backup-key:${stored.number}`, stored.sealed);
    if (lastGroup.toUpperCase().trim() !== key.slice(-4)) throw new BackupError('This is not the last group of the recovery key.');
    await this.save(KEY_SETTING, JSON.stringify({ ...stored, confirmed: true }));
  }

  /** Remembers this disk. Later backups go only there. */
  async useTarget(allowSameDisk: boolean): Promise<void> {
    const target = await fs.stat(this.folder).catch(() => null);
    if (!target?.isDirectory()) throw new BackupError(`The folder ${this.folder} does not exist.`);
    if (!allowSameDisk && target.dev === (await fs.stat(this.dataDir)).dev) {
      throw new BackupError('This folder is on the same disk as your files. If that disk fails, both are lost. Is the backup disk connected?');
    }
    const id = await prepareFolder(this.folder).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'EACCES' || err.code === 'EROFS') throw new BackupError(`The server may not write into ${this.folder}.`);
      throw err;
    });
    await this.save(TARGET_SETTING, id);
  }

  // ── Backup ──

  async create(say: Say = () => undefined): Promise<{ name: string; report: Report }> {
    const stored = await this.storedKey();
    if (!stored?.confirmed) throw new BackupError('Make a recovery key and confirm that you have saved it.');
    const wanted = await this.setting(TARGET_SETTING);
    if (!wanted) throw new BackupError('Choose the backup disk first.');
    if ((await readMarker(this.folder).catch(() => null)) !== wanted) {
      throw new BackupError(`The backup disk is not there. ${this.folder} is empty or another disk.`);
    }
    const key = (await this.serverKey()).open(`backup-key:${stored.number}`, stored.sealed);
    const repo = await BackupFolder.open(this.folder, stored.number, key, true);
    const secret = (await readServerKey(this.dataDir))!;

    const started = Date.now();
    const name = BackupFolder.newName();
    const client = await this.pool.connect();
    let broken: Error | undefined;
    const onError = (err: Error) => (broken = err);
    client.on('error', onError);
    try {
      const { rows: lock } = await client.query<{ free: boolean }>('SELECT pg_try_advisory_lock($1) AS free', [BACKUP_LOCK]);
      if (!lock[0]!.free) throw new BackupError('Another backup is running.');

      // One moment in time. Everything it names stays on the disk, because deleting waits for the lock.
      const instanceId = (await this.setting('instance_id'))!;
      const report: Report = { createdAt: new Date().toISOString(), appVersion: APP_VERSION, people: 0, files: 0, bytes: 0, copied: 0, seconds: 0, unreadable: [] };
      const head: Head = { dainas: 'backup', format: 1, createdAt: report.createdAt, appVersion: APP_VERSION, instanceId, serverKey: secret.toString('hex') };
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const contents: Array<{ hash: string; size: number }> = [];
      try {
        const { rows } = await client.query<{ hash: string; size: string }>('SELECT hash, size FROM blobs ORDER BY hash');
        for (const r of rows) contents.push({ hash: r.hash, size: Number(r.size) });
        const { rows: people } = await client.query<{ n: string }>('SELECT COUNT(*) AS n FROM users');
        report.people = Number(people[0]!.n);
        async function* lines(): AsyncGenerator<string> {
          yield `${JSON.stringify(head)}\n`;
          for (const c of contents) yield `${JSON.stringify(c)}\n`;
          yield `${JSON.stringify({ contents: contents.length })}\n`;
          yield* snapshotLines(client, MIGRATIONS.length);
        }
        const zip = createGzip();
        // The error of the source has to reach the reader as well.
        const feeding = pipeline(Readable.from(lines()), zip).catch((err: Error) => void zip.destroy(err));
        await repo.writeBackup(name, zip);
        await feeding;
      } finally {
        await client.query('ROLLBACK');
      }

      let last = Date.now();
      for (const [i, c] of contents.entries()) {
        if (broken) throw new BackupError('The database went away. The backup was not finished.');
        report.files += 1;
        report.bytes += c.size;
        if (!(await repo.hasContent(c.hash, c.size))) {
          const source = path.join(this.dataDir, 'blobs', c.hash.slice(0, 2), c.hash.slice(2, 4), c.hash);
          try {
            await repo.writeContent(c.hash, createReadStream(source));
            report.copied += 1;
          } catch (err) {
            // Trouble with this one file is noted. Trouble with the backup disk ends the backup.
            const { code, path: where, syscall } = err as NodeJS.ErrnoException;
            const ofSource = err instanceof DamagedBackupError || (where === source && Boolean(code)) || (code === 'EIO' && syscall === 'read');
            if (!ofSource) throw err;
            report.unreadable.push(c.hash);
          }
        }
        if (Date.now() - last > 5000) {
          last = Date.now();
          say(`${i + 1} of ${contents.length} files`);
        }
      }
      await this.checkEverythingIsThere(repo, name, report);
      report.seconds = Math.round((Date.now() - started) / 1000);
      await repo.finishBackup(name, report);
      return { name, report };
    } catch (err) {
      await repo.dropUnfinished(name).catch(() => undefined);
      if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw new BackupError('The backup disk is full. The older backups are still there.');
      throw err;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [BACKUP_LOCK]).catch(() => undefined);
      client.removeListener('error', onError);
      client.release(broken);
    }
  }

  /** Reads the finished list back from the disk and looks for every content that it names. */
  private async checkEverythingIsThere(repo: BackupFolder, name: string, report: Report): Promise<void> {
    const { contents, rest } = await openBackup(repo, name, true);
    for (const c of contents) {
      if (!report.unreadable.includes(c.hash) && !(await repo.hasContent(c.hash, c.size))) {
        throw new BackupError('The backup disk lost something that was just written. Check the disk.');
      }
    }
    for (let line = await rest.next(); !line.done; line = await rest.next()) if (line.value.startsWith('{"end":')) return;
    throw new BackupError('The backup could not be read back. Check the disk.');
  }

  /** Reads every file of a backup again and compares it. What is damaged is copied again by the next backup. */
  async check(name: string, recoveryKey?: string): Promise<{ files: number; damaged: string[] }> {
    const repo = await this.openFor(name, recoveryKey);
    const { contents, rest } = await openBackup(repo, name);
    for (let line = await rest.next(); !line.done; line = await rest.next()); // Checked while reading
    const damaged: string[] = [];
    for (const { hash } of contents) {
      try {
        for await (const piece of repo.readContent(hash)) void piece;
      } catch {
        damaged.push(hash);
        await repo.setAside(hash);
      }
    }
    return { files: contents.length, damaged };
  }

  private async openFor(name: string, recoveryKey?: string): Promise<BackupFolder> {
    const entry = (await listBackups(this.folder)).find((b) => b.name === name);
    if (!entry) throw new BackupError(`There is no backup "${name}".`);
    if (recoveryKey) return BackupFolder.open(this.folder, entry.keyNumber, recoveryKey, false);
    const stored = await this.storedKey();
    if (stored?.number !== entry.keyNumber) throw new BackupError(`This backup needs recovery key number ${entry.keyNumber}.`);
    return BackupFolder.open(this.folder, entry.keyNumber, (await this.serverKey()).open(`backup-key:${stored.number}`, stored.sealed), false);
  }

  // ── Restore ──

  /**
   * Onto an empty machine: only the backup and its recovery key are needed. Every file is compared
   * before the database gets a single row, so a server never starts with files that are missing.
   * If it is interrupted, running it again goes on.
   */
  async restore(
    name: string,
    recoveryKey: string,
    say: Say = () => undefined,
    withoutDamaged = false
  ): Promise<{ files: number; rows: number; missing: string[]; head: Omit<Head, 'serverKey'> }> {
    const repo = await this.openFor(name, recoveryKey);
    const { head, contents, rest } = await openBackup(repo, name);
    const blobs = path.join(this.dataDir, 'blobs');
    const marker = path.join(this.dataDir, RESTORING);
    const begun = await fs.readFile(marker, 'utf8').catch(() => null);
    const used = (await fs.readdir(blobs).catch(() => [] as string[])).length > 0 || (await fs.stat(path.join(this.dataDir, 'instance-id')).then(() => true, () => false));
    if (begun ? begun !== name : used) {
      throw new BackupError(begun ? `The restore of ${begun} was interrupted here. Finish that one, or start with an empty data folder.` : 'This server already has files. Restore onto an empty one.');
    }
    await this.assertEmptyDatabase(begun !== null);

    // Said before anything starts
    const need = contents.reduce((sum, c) => sum + c.size, 0);
    const disk = await fs.statfs(this.dataDir);
    if (!begun && disk.bavail * disk.bsize < need * 1.05) {
      throw new BackupError(`Not enough space: ${(need / 1e9).toFixed(1)} GB are needed, ${((disk.bavail * disk.bsize) / 1e9).toFixed(1)} GB are free.`);
    }
    await fs.writeFile(marker, name, { mode: 0o600, flush: true });

    const damaged: string[] = [];
    let last = Date.now();
    for (const [i, { hash, size }] of contents.entries()) {
      const dir = path.join(blobs, hash.slice(0, 2), hash.slice(2, 4));
      const file = path.join(dir, hash);
      if (await fs.stat(file).then((s) => s.size === size, () => false)) continue; // From before an interruption, compared then
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      try {
        await pipeline(repo.readContent(hash), createWriteStream(`${file}.part`, { mode: 0o600, flush: true }));
        await fs.rename(`${file}.part`, file);
        await syncDirectory(dir);
      } catch (err) {
        await fs.rm(`${file}.part`, { force: true });
        if (!(err instanceof DamagedBackupError) && (err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        damaged.push(hash);
      }
      if (Date.now() - last > 5000) {
        last = Date.now();
        say(`${i + 1} of ${contents.length} files`);
      }
    }
    if (damaged.length && !withoutDamaged) {
      throw new BackupError(`${damaged.length} of ${contents.length} files of this backup are damaged or missing. The database was not touched. Try an older backup, or repeat with --without-damaged:\n${damaged.join('\n')}`);
    }
    for (const dir of await fs.readdir(blobs).catch(() => [] as string[])) await syncDirectory(path.join(blobs, dir));

    const secret = path.join(this.dataDir, SERVER_KEY_FILE);
    await fs.writeFile(`${secret}.part`, `${head.serverKey}\n`, { mode: 0o600, flush: true });
    await fs.rename(`${secret}.part`, secret);
    const rows = await restoreRows(this.pool, rest, MIGRATIONS, async (client) => {
      await client.query('DELETE FROM uploads'); // Their bytes are not part of a backup
      for (const [key, value] of [[CLOSED_SETTING, head.createdAt], ['generation', crypto.randomUUID()]]) {
        await client.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
      }
      // This machine may have another disk, or none
      await client.query('DELETE FROM settings WHERE key = $1', [TARGET_SETTING]);
    });
    // Last: without it, the server does not start.
    await fs.writeFile(path.join(this.dataDir, 'instance-id'), `${head.instanceId}\n`, { mode: 0o600, flush: true });
    await fs.rm(marker);
    await syncDirectory(this.dataDir);
    const { serverKey: _secret, ...about } = head;
    return { files: contents.length - damaged.length, rows, missing: damaged, head: about };
  }

  private async assertEmptyDatabase(continuing: boolean): Promise<void> {
    const { rows } = await this.pool.query(`SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' LIMIT 1`);
    if (!rows.length) return;
    const people = await this.pool.query('SELECT 1 FROM users LIMIT 1').then((r) => r.rows.length, () => 0);
    if (!continuing || people) throw new BackupError('This database is not empty. Restore onto an empty server.');
    // Interrupted after the tables were made and before the first row
    await this.pool.query('DROP SCHEMA public CASCADE');
    await this.pool.query('CREATE SCHEMA public');
  }
}

/** The first line, the list of content, and the rows of the database, which are read only when asked for. */
async function openBackup(
  repo: BackupFolder,
  name: string,
  unfinished = false
): Promise<{ head: Head; contents: Array<{ hash: string; size: number }>; rest: AsyncIterator<string> }> {
  const gunzip = createGunzip();
  const source = Readable.from(repo.readBackup(name, unfinished));
  source.on('error', (err) => gunzip.destroy(err));
  async function* read(): AsyncGenerator<string> {
    const decoder = new TextDecoder();
    let open = '';
    for await (const chunk of source.pipe(gunzip)) {
      const parts = (open + decoder.decode(chunk as Buffer, { stream: true })).split('\n');
      open = parts.pop()!;
      yield* parts;
    }
    if (open) yield open;
  }
  const rest = read();
  const damaged = () => new DamagedBackupError('This backup is damaged. Try an older one.');
  const next = async <T>() => {
    const line = await rest.next();
    if (line.done) throw damaged();
    return JSON.parse(line.value) as T;
  };
  const head = await next<Head>();
  if (head.dainas !== 'backup' || head.format !== 1) throw new BackupError('This backup was made by a newer version. Install that version first.');
  const contents: Array<{ hash: string; size: number }> = [];
  for (;;) {
    const line = await next<{ hash?: string; size?: number; contents?: number }>();
    if (line.contents !== undefined) {
      if (line.contents !== contents.length) throw damaged();
      return { head, contents, rest };
    }
    if (!/^[0-9a-f]{64}$/.test(line.hash ?? '') || !Number.isSafeInteger(line.size)) throw damaged();
    contents.push({ hash: line.hash!, size: line.size! });
  }
}

