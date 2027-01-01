import crypto from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import type { Pool, PoolClient } from 'pg';
import { SERVER_KEY_FILE, readServerKey, ServerKey } from '../../common/server-key';
import { networkFolder } from '../../common/network-folder';
import { syncDirectory } from '../../common/sync-directory';
import { APP_VERSION, type AppConfig } from '../../config';
import { MIGRATIONS } from '../../database/migrations';
import { migrateUp } from '../../database/migrator';
import { restoreRows, snapshotLines, tablesInOrder } from '../../database/snapshot';
import { CLOSED_SETTING } from '../auth/sessions.service';
import { BackupDiskError, DamagedBackupError, newRecoveryKey, UnreadableBackupError } from './format';
import { BACKUP_LOCK, BACKUP_RUNNING } from './lock';
import { DiskPlace, type Place, PlaceError } from './place';
import { TESTED_SETTING } from './schedule';
import { BackupFolder, becomeWriter, highestKey, listBackups, newServerId, prepareFolder, readMarker, readWriter, removeBackupFiles, type Report, takeOver } from './repository';

export const KEY_SETTING = 'backup_key';
export const TARGET_SETTING = 'backup_target';
/** The browser that may open a restored server. */
export const RESTORE_BROWSER_SETTING = 'restore_browser';
/** Under which name this server writes on backup disks. A restored server gets a new one. */
export const OWNER_SETTING = 'backup_owner';
/** Its mark on a storage where a folder stays when another server goes on with it. */
export const WRITER_SETTING = 'backup_writer';
/** The server that this one was restored from. */
export const PREVIOUS_OWNER_SETTING = 'backup_previous_owner';
/** Damaged content that could not be set aside. By its size it looks right, so it has to be remembered. */
const STUCK_SETTING = 'backup_stuck';
export const RESTORING = 'restore-in-progress';
const WAIT_FOR_CLEANUP = '10min';
type Say = (text: string) => void;
interface NumberedKey {
  number: number;
  /** Encrypted with the server key, so that backups run without anybody typing. */
  sealed: string;
}
export interface StoredKeys {
  current: NumberedKey | null;
  /** Shown, but the owner has not proved yet that it was saved. The current one counts until then. */
  pending: NumberedKey | null;
  /** Earlier keys, so that old backups can still be checked and tidied up. */
  older: NumberedKey[];
}
interface Target {
  id: string;
  /** The highest key number that this server has a folder for on the disk. Only the worker can see that. */
  highestKey?: number;
}
/** In the data folder while a restore runs, because the database is replaced meanwhile. */
export interface RestoreMark {
  name: string;
  /** Why it stopped. Empty while it runs. */
  failed: string | null;
}

interface Head {
  dainas: 'backup';
  format: 1;
  createdAt: string;
  appVersion: string;
  instanceId: string;
  serverKey: string;
}

/** Instead of the number of damaged files: the list itself is damaged, so nothing can be restored. */
export const LIST_LOST = 2_000_000_000;

export class BackupError extends Error {}
/** The process is asked to stop. Nothing is wrong. */
export class InterruptedError extends BackupError {}

/** Nobody here can open this backup without typing its recovery key. */
class NoKeyError extends BackupError {}

/** Backs up a running server, and brings it back onto an empty machine. */
export class Backup {
  private readonly place: Place;
  /** Where Linux says what is mounted. */
  mounts: string | undefined;
  /** Ends a running backup, check or restore at the next file. */
  stopping = false;
  /** Read anew at the beginning of each job. */
  private stuckNames: Set<string> | null = null;
  /** Called whenever something moves. */
  tick: () => void = () => undefined;

  constructor(
    private readonly pool: Pool,
    private readonly dataDir: string,
    place: Place | string
  ) {
    this.place = typeof place === 'string' ? new DiskPlace(place) : place;
    this.place.tick = () => this.tick();
  }

  private goOn(): void {
    if (this.stopping) throw new InterruptedError('Interrupted because the server stopped.');
  }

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

  private async keys(): Promise<StoredKeys> {
    const text = await this.setting(KEY_SETTING);
    return text ? (JSON.parse(text) as StoredKeys) : { current: null, pending: null, older: [] };
  }

  /** Made when it is needed first. */
  async owner(): Promise<string> {
    await this.pool.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT DO NOTHING', [OWNER_SETTING, newServerId()]);
    return (await this.setting(OWNER_SETTING))!;
  }

  private async open(server: string, keyNumber: number, key: string, create: boolean): Promise<BackupFolder> {
    const repo = await BackupFolder.open(this.place, server, keyNumber, key, create);
    repo.tick = () => this.tick();
    return repo;
  }

  private async diskIsThere(): Promise<boolean> {
    const wanted = (await this.target())?.id;
    const there = await readMarker(this.place).catch((err: unknown) => {
      if (err instanceof BackupDiskError) throw err; // It knows more than that nothing is there
      return null;
    });
    return Boolean(wanted) && there === wanted;
  }

  // ── Before the first backup ──

  /** Shown once. It counts only after the owner has proved that it was saved. */
  async newKey(): Promise<{ number: number; key: string }> {
    if (!(await this.target())) throw new BackupError('Choose the backup disk first.');
    const keys = await this.keys();
    const number = Math.max(0, (await this.target())?.highestKey ?? 0, keys.current?.number ?? 0, ...keys.older.map((k) => k.number)) + 1;
    const key = newRecoveryKey();
    const sealed = (await this.serverKey()).seal(`backup-key:${number}`, key);
    await this.save(KEY_SETTING, JSON.stringify({ ...keys, pending: { number, sealed } } satisfies StoredKeys));
    return { number, key };
  }

  async confirmKey(lastGroup: string): Promise<void> {
    const { current, pending, older } = await this.keys();
    if (!pending) throw new BackupError('Make a recovery key first.');
    const key = (await this.serverKey()).open(`backup-key:${pending.number}`, pending.sealed);
    if (lastGroup.toUpperCase().trim() !== key.slice(-4)) throw new BackupError('This is not the last group of the recovery key.');
    await this.save(KEY_SETTING, JSON.stringify({ current: pending, pending: null, older: current ? [...older, current] : older } satisfies StoredKeys));
  }

  private async target(): Promise<Target | null> {
    const text = await this.setting(TARGET_SETTING);
    return text ? (JSON.parse(text) as Target) : null;
  }

  /** Remembers this disk. Later backups go only there. */
  async useTarget(allowSameDisk: boolean, continueOld = false): Promise<void> {
    const client = await this.pool.connect();
    client.on('error', () => undefined);
    try {
      await this.claim(client); // Nobody else may write there meanwhile
      await this.choose(allowSameDisk, continueOld);
    } finally {
      client.release(true);
    }
  }

  private async choose(allowSameDisk: boolean, continueOld: boolean): Promise<void> {
    await this.place.check(this.dataDir, allowSameDisk).catch((err: unknown) => {
      throw err instanceof PlaceError ? new BackupError(err.message) : err;
    });
    const id = await prepareFolder(this.place).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'EACCES' || err.code === 'EROFS') throw new BackupError(`The server may not write into ${this.place.label}.`);
      throw err;
    });
    const previous = await this.setting(PREVIOUS_OWNER_SETTING);
    if (continueOld && previous) {
      const own = await this.owner();
      if (await highestKey(this.place, own)) {
        throw new BackupError('This server has already made backups of its own on this disk, so it cannot go on with those of the old machine. They stay where they are, and their recovery key still opens them. Choose the disk without this option.');
      }
      if (this.place.renameFolders) await takeOver(this.place, previous, own);
      else await this.write(previous, true);
      await this.pool.query('DELETE FROM settings WHERE key = $1', [PREVIOUS_OWNER_SETTING]);
    } else if (!this.place.renameFolders) {
      await this.write(await this.owner(), false);
    }
    // What was restored from another disk proves nothing about this one
    if ((await this.target())?.id !== id) await this.pool.query('DELETE FROM settings WHERE key = $1', [TESTED_SETTING]);
    await this.save(TARGET_SETTING, JSON.stringify({ id, highestKey: await highestKey(this.place, await this.owner()) } satisfies Target));
  }

  /** From now on this server writes into this folder. If another one goes on with it, this one begins a new folder. */
  private async write(server: string, takeIt: boolean): Promise<void> {
    const [there, mine] = [await readWriter(this.place, server), await this.setting(WRITER_SETTING)];
    if (there && there === mine) return;
    const owner = there && !takeIt ? newServerId() : server;
    const mark = crypto.randomUUID();
    await becomeWriter(this.place, owner, mark);
    await this.pool.query('INSERT INTO settings (key, value) VALUES ($1, $2), ($3, $4) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [OWNER_SETTING, owner, WRITER_SETTING, mark]);
  }

  /** Before anything is written or deleted, and before it counts. */
  private async mustBeWriter(): Promise<void> {
    if (this.place.renameFolders) return;
    const [there, mine] = [await readWriter(this.place, await this.owner()), await this.setting(WRITER_SETTING)];
    if (!mine || there !== mine) throw new BackupError('Another server goes on with the backups of this one. Choose the backup disk again, then this server begins new ones of its own.');
  }

  // ── Backup ──

  async create(say: Say = () => undefined): Promise<{ name: string; report: Report }> {
    this.stuckNames = null;
    const { current } = await this.keys();
    if (!current) throw new BackupError('Make a recovery key and confirm that you have saved it.');
    if (!(await this.target())) throw new BackupError('Choose the backup disk first.');
    if (!(await this.diskIsThere())) {
      throw new BackupError(`The backup disk is not there. ${this.place.label} is empty or another disk.`);
    }
    const key = await this.knownKey(current.number);
    if (!key) throw new BackupError('The recovery key cannot be read any more, because the server key was replaced. Make a new recovery key.');
    await this.mustBeWriter();
    const repo = await this.open(await this.owner(), current.number, key, true);
    const secret = (await readServerKey(this.dataDir))!;

    const started = Date.now();
    const name = BackupFolder.newName();
    const client = await this.pool.connect();
    let broken: Error | undefined;
    const onError = (err: Error) => (broken = err);
    client.on('error', onError);
    try {
      await this.claim(client);
      // Clean-ups hold this one for moments only. Wait for them instead of giving up.
      await client.query(`SET lock_timeout = '${WAIT_FOR_CLEANUP}'`);
      await client.query('SELECT pg_advisory_lock($1)', [BACKUP_LOCK]).catch(() => {
        throw new BackupError('The clean-up of deleted files did not end. Try again later.');
      });

      // One moment in time. Everything it names stays on the disk, because deleting waits for the lock.
      const instanceId = (await this.setting('instance_id'))!;
      const report: Report = { createdAt: new Date().toISOString(), appVersion: APP_VERSION, people: 0, files: 0, bytes: 0, copied: 0, seconds: 0, unreadable: [] };
      const head: Head = { dainas: 'backup', format: 1, createdAt: report.createdAt, appVersion: APP_VERSION, instanceId, serverKey: secret.toString('hex') };
      const tables = await tablesInOrder(client);
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      // Before the first look, so that no update of the server can change a table under this backup
      await client.query(`LOCK TABLE schema_migrations, ${tables.map((t) => `"${t}"`).join(', ')} IN ACCESS SHARE MODE`);
      const contents: Array<{ hash: string; size: number }> = [];
      try {
        const { rows: version } = await client.query<{ v: number }>('SELECT MAX(id) AS v FROM schema_migrations');
        if (Number(version[0]!.v) !== MIGRATIONS.length) throw new InterruptedError('Interrupted because the server is being updated.');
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
        this.goOn();
        this.tick();
        if (broken) throw new BackupError('The database went away. The backup was not finished.');
        report.files += 1;
        report.bytes += c.size;
        const stuck = (await this.stuck()).has(stuckName(repo, c.hash));
        if (stuck || !(await repo.hasContent(c.hash, c.size))) {
          const source = path.join(this.dataDir, 'blobs', c.hash.slice(0, 2), c.hash.slice(2, 4), c.hash);
          try {
            await repo.writeContent(c.hash, createReadStream(source), c.size);
            report.copied += 1;
            if (stuck) await this.noteStuck(repo, c.hash, false);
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
      await this.mustBeWriter();
      report.seconds = Math.round((Date.now() - started) / 1000);
      await repo.finishBackup(name, report);
      return { name, report };
    } catch (err) {
      await repo.dropUnfinished(name).catch(() => undefined);
      if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw new BackupError('The backup disk is full. The older backups are still there.');
      throw err;
    } finally {
      client.removeListener('error', onError);
      client.on('error', () => undefined);
      client.release(broken ?? true); // Ends the connection, and with it both locks
    }
  }

  private async claim(client: PoolClient): Promise<void> {
    const { rows } = await client.query<{ free: boolean }>('SELECT pg_try_advisory_lock($1) AS free', [BACKUP_RUNNING]);
    if (!rows[0]!.free) throw new BackupError('Another backup is running.');
  }

  /** Reads the finished list back from the disk and looks for every content that it names. */
  private async checkEverythingIsThere(repo: BackupFolder, name: string, report: Report): Promise<void> {
    repo.lookAgain();
    const { contents, rest } = await openBackup(repo, name, true);
    for (const c of contents) {
      this.goOn();
      this.tick();
      if (!report.unreadable.includes(c.hash) && !(await repo.hasContent(c.hash, c.size))) {
        throw new BackupError('The backup disk lost something that was just written. Check the disk.');
      }
    }
    for (let line = await rest.next(); !line.done; line = await rest.next()) if (line.value.startsWith('{"end":')) return;
    throw new BackupError('The backup could not be read back. Check the disk.');
  }

  /**
   * Reads every file of a backup again and compares it. What is damaged is set aside, so that the next
   * backup copies it again. If the list itself is damaged, this backup is worth nothing.
   */
  async check(name: string, recoveryKey?: string): Promise<{ files: number; damaged: string[]; listDamaged: boolean }> {
    const repo = await this.openFor(name, recoveryKey);
    this.stuckNames = null;
    let contents: Array<{ hash: string; size: number }> | null = null;
    for (let attempt = 1; !contents; attempt += 1) {
      try {
        contents = await readWhole(repo, name);
      } catch (err) {
        if (!(await this.stillThere())) throw new BackupError('The backup disk went away during the check.');
        if (err instanceof BackupError || err instanceof BackupDiskError) throw err;
        if (!(err instanceof UnreadableBackupError)) return { files: 0, damaged: [], listDamaged: true };
        // That says something about the disk today, nothing about the backup
        if (attempt >= 3) throw new BackupDiskError('The backup disk could not read the list of this backup. It may be failing. No backup was removed.');
        await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
      }
    }
    const damaged: string[] = [];
    for (const { hash } of contents) {
      this.goOn();
      if (!(await this.readsWell(repo, hash))) damaged.push(hash);
    }
    return { files: contents.length, damaged, listDamaged: false };
  }

  /** Reads one file of the backup to its end. A damaged one is set aside. */
  async readsWell(repo: BackupFolder, hash: string): Promise<boolean> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        for await (const piece of repo.readContent(hash)) void piece;
        await this.noteStuck(repo, hash, false);
        return true;
      } catch (err) {
        if (!(err instanceof DamagedBackupError)) throw err;
        // A cable or a sleeping disk can fail once
        if (err instanceof UnreadableBackupError && attempt < 3) {
          await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
          continue;
        }
        if (!(await this.stillThere())) throw new BackupError('The backup disk went away during the check.');
        await this.noteStuck(repo, hash, !(await repo.setAside(hash)));
        return false;
      }
    }
  }

  private async stuck(): Promise<Set<string>> {
    if (!this.stuckNames) this.stuckNames = new Set(JSON.parse((await this.setting(STUCK_SETTING)) ?? '[]') as string[]);
    return this.stuckNames;
  }

  private async noteStuck(repo: BackupFolder, hash: string, is: boolean): Promise<void> {
    const name = stuckName(repo, hash);
    if ((await this.stuck()).has(name) === is) return;
    this.stuckNames = null; // A check on the command line is another process
    const names = await this.stuck();
    if (is) names.add(name);
    else names.delete(name);
    await this.save(STUCK_SETTING, JSON.stringify([...names]));
  }

  /** Everything of one backup, after its list was read to the end. */
  async source(name: string): Promise<{ repo: BackupFolder; contents: Array<{ hash: string; size: number }>; head: Omit<Head, 'serverKey'>; rest: AsyncIterator<string> }> {
    const repo = await this.openFor(name);
    const contents = await readWhole(repo, name);
    const { head, rest } = await openBackup(repo, name);
    const { serverKey: _secret, ...about } = head;
    return { repo, contents, head: about, rest };
  }

  /** Any backup disk, also on a server that has not chosen one. */
  async stillThere(): Promise<boolean> {
    return (await readMarker(this.place).catch(() => null)) !== null;
  }

  /**
   * How many files each backup misses. Content is stored once, so damage in one file concerns every
   * backup that names it, and copying it again heals all of them. If the list itself is damaged, all
   * of its files count. Backups that nobody here can open are left out.
   */
  async holes(names: string[]): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    const there = new Map<string, boolean>();
    const opened = new Map<string, BackupFolder>();
    this.stuckNames = null;
    const stuck = await this.stuck();
    for (const name of names) {
      this.goOn();
      this.tick();
      try {
        const repo = await this.openFor(name, undefined, opened);
        // Those were never in it, and are counted there
        const never = new Set((await repo.readReport(name).catch((err: unknown) => {
          if (err instanceof BackupDiskError) throw err;
          return null;
        }))?.unreadable);
        let missing = 0;
        for (const c of await readWhole(repo, name)) {
          this.goOn();
          this.tick();
          const key = `${repo.keyNumber}:${c.hash}`;
          if (!there.has(key)) there.set(key, !stuck.has(stuckName(repo, c.hash)) && (await repo.hasContent(c.hash, c.size)));
          if (!there.get(key) && !never.has(c.hash)) missing += 1;
        }
        result.set(name, missing);
      } catch (err) {
        if (err instanceof NoKeyError) continue;
        if (!(err instanceof DamagedBackupError)) throw err;
        // A disk that cannot be read today may be read tomorrow. Only a list that is really damaged is lost.
        result.set(name, err instanceof UnreadableBackupError ? 1 : LIST_LOST);
      }
    }
    return result;
  }

  private async openFor(name: string, recoveryKey?: string, opened?: Map<string, BackupFolder>): Promise<BackupFolder> {
    const entry = (await listBackups(this.place)).find((b) => b.name === name);
    if (!entry) throw new BackupError(`There is no backup "${name}".`);
    const mine = [await this.setting(OWNER_SETTING).catch(() => null), await this.setting(PREVIOUS_OWNER_SETTING).catch(() => null)].includes(entry.server);
    const key = recoveryKey ?? (mine ? await this.knownKey(entry.keyNumber) : null);
    if (!key) throw new NoKeyError(`This backup needs recovery key number ${entry.keyNumber}${mine ? '' : ' of the server that made it'}.`);
    const id = `${entry.server} ${entry.keyNumber}`;
    const repo = opened?.get(id) ?? (await this.open(entry.server, entry.keyNumber, key, false));
    opened?.set(id, repo);
    return repo;
  }

  /** Null also for a key that was sealed with a server key which is lost. */
  async knownKey(number: number): Promise<string | null> {
    const { current, older } = await this.keys();
    const found = [...(current ? [current] : []), ...older].find((k) => k.number === number);
    if (!found) return null;
    const serverKey = await this.serverKey();
    try {
      return serverKey.open(`backup-key:${number}`, found.sealed);
    } catch {
      return null;
    }
  }

  async readReport(name: string): Promise<Report | null> {
    try {
      return await (await this.openFor(name)).readReport(name);
    } catch {
      return null; // Key not known here, or damaged
    }
  }

  /**
   * Removes backups of this server, then the content that no other of its backups names. If the list
   * of one that stays cannot be read, content is not touched: better a full disk than a backup with
   * holes. Without names it only clears away what interrupted runs left.
   */
  async remove(names: string[]): Promise<void> {
    if (!(await this.diskIsThere())) throw new BackupError('The backup disk is not there.');
    await this.mustBeWriter();
    const owner = await this.owner();
    const client = await this.pool.connect();
    client.on('error', () => undefined);
    try {
      await this.claim(client);
      const before = (await listBackups(this.place)).filter((b) => b.server === owner);
      const going = before.filter((b) => names.includes(b.name));
      if (names.length && going.length < names.length) throw new BackupError('Only backups of this server can be removed.');
      if (going.length && going.length === before.length) throw new BackupError('The last backup is not removed.');
      for (const b of going) await removeBackupFiles(this.place, b);
      const { current } = await this.keys();
      for (const number of new Set([...going.map((b) => b.keyNumber), ...(current ? [current.number] : [])])) {
        const key = await this.knownKey(number);
        if (!key || number > (await highestKey(this.place, owner))) continue;
        const repo = await this.open(owner, number, key, false);
        const needed = new Set<string>();
        try {
          for (const b of before) {
            if (b.keyNumber !== number || names.includes(b.name)) continue;
            for (const c of await readWhole(repo, b.name)) needed.add(c.hash);
          }
        } catch {
          continue;
        }
        await this.mustBeWriter();
        await repo.sweep(needed, () => this.goOn());
      }
    } finally {
      client.release(true);
    }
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
    options: { withoutDamaged?: boolean; browser?: string } = {}
  ): Promise<{ files: number; rows: number; missing: string[]; head: Omit<Head, 'serverKey'> }> {
    const network = await networkFolder(this.dataDir, this.mounts);
    if (network) throw new BackupError(`The data folder of this server lies on a network folder (${network}). Use a disk of this machine. Nothing was changed.`);
    const repo = await this.openFor(name, recoveryKey);
    // First to the end, before anything is touched: is the list whole, and can this version read it?
    const contents = await readWhole(repo, name);
    const { head } = await openBackup(repo, name);
    const blobs = path.join(this.dataDir, 'blobs');
    const marker = path.join(this.dataDir, RESTORING);
    const begun = await readRestoreMark(this.dataDir);
    const used = (await fs.readdir(blobs).catch(() => [] as string[])).length > 0 || (await fs.stat(path.join(this.dataDir, 'instance-id')).then(() => true, () => false));
    // A new server that was started but never set up counts as empty
    const unused = !begun && used && (await this.neverSetUp(blobs));
    if (!begun && used && !unused) throw new BackupError('This server already has files. Restore onto an empty one.');
    await this.assertEmptyDatabase(begun !== null || unused, false);
    // Another backup was begun here, and nobody has ever used what it brought
    if (begun && begun.name !== name) await fs.rm(blobs, { recursive: true, force: true });

    // Said before anything starts
    const need = contents.reduce((sum, c) => sum + c.size, 0);
    const disk = await fs.statfs(this.dataDir);
    if (begun?.name !== name && disk.bavail * disk.bsize < need * 1.05) {
      throw new BackupError(`Not enough space: ${(need / 1e9).toFixed(1)} GB are needed, ${((disk.bavail * disk.bsize) / 1e9).toFixed(1)} GB are free.`);
    }
    await writeWhole(marker, JSON.stringify({ name, failed: null } satisfies RestoreMark));
    try {
      return await this.restoreAll(repo, name, head, contents, blobs, say, options);
    } catch (err) {
      const text = err instanceof BackupError || err instanceof BackupDiskError || err instanceof DamagedBackupError ? err.message : 'Something unexpected went wrong. The log of the worker says more.';
      await writeWhole(marker, JSON.stringify({ name, failed: text } satisfies RestoreMark)).catch(() => undefined);
      throw err;
    }
  }

  private async restoreAll(
    repo: BackupFolder,
    name: string,
    head: Head,
    contents: Array<{ hash: string; size: number }>,
    blobs: string,
    say: Say,
    options: { withoutDamaged?: boolean; browser?: string }
  ): Promise<{ files: number; rows: number; missing: string[]; head: Omit<Head, 'serverKey'> }> {
    const damaged: string[] = [];
    let last = Date.now();
    for (const [i, { hash, size }] of contents.entries()) {
      this.goOn();
      this.tick();
      const dir = path.join(blobs, hash.slice(0, 2), hash.slice(2, 4));
      const file = path.join(dir, hash);
      if (await fs.stat(file).then((s) => s.size === size, () => false)) continue; // From before an interruption, compared then
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      try {
        await pipeline(repo.readContent(hash), createWriteStream(`${file}.part`, { mode: 0o600, flush: true }));
        await fs.rename(`${file}.part`, file);
        await syncDirectory(dir);
        await syncDirectory(path.dirname(dir));
      } catch (err) {
        await fs.rm(`${file}.part`, { force: true });
        if (!(err instanceof DamagedBackupError)) throw err; // Trouble with the disk of this server
        damaged.push(hash);
      }
      if (Date.now() - last > 5000) {
        last = Date.now();
        say(`${i + 1} of ${contents.length} files`);
      }
    }
    if (damaged.length && !(await this.stillThere())) throw new BackupError('The backup disk went away. Connect it and start again; what was copied is kept.');
    if (damaged.length && !options.withoutDamaged) {
      throw new BackupError(`${damaged.length} of ${contents.length} files of this backup are damaged or missing. Nothing else was changed. Try an older backup, or repeat with --without-damaged:\n${damaged.join('\n')}`);
    }
    if (contents.length) await syncDirectory(blobs);

    /*
     * From here on it takes seconds. After a crash at any point the server starts again:
     *  - before the rows are in: as a new one, with the mark of this restore, which can be repeated
     *  - after that: as the restored one, because ID and key are already in place
     */
    await this.assertEmptyDatabase(true, true);
    await writeWhole(path.join(this.dataDir, SERVER_KEY_FILE), `${head.serverKey}\n`);
    await writeWhole(path.join(this.dataDir, 'instance-id'), `${head.instanceId}\n`);
    const { rest } = await openBackup(repo, name);
    const rows = await restoreRows(
      this.pool,
      rest,
      MIGRATIONS,
      async (client) => {
        await client.query('DELETE FROM uploads'); // Their bytes are not part of a backup
        // The backup may be months old. Its trash and older versions get their full time again, or the first clean-up would delete them.
        await client.query('UPDATE nodes SET trashed_at = NOW() WHERE trashed_at IS NOT NULL AND purged_at IS NULL');
        const { rowCount } = await client.query(`SELECT 1 FROM pg_attribute WHERE attrelid = 'versions'::regclass AND attname = 'replaced_at'`);
        // Nobody has looked yet at who still may see what
        const shares = await client.query(`SELECT to_regclass('shares') IS NOT NULL AS there`);
        if ((shares.rows[0] as { there: boolean }).there) await client.query(`DELETE FROM shares WHERE kind = 'link'`);
        if (rowCount) await client.query('UPDATE versions SET replaced_at = NOW() WHERE replaced_at IS NOT NULL');
        await client.query(`DELETE FROM settings WHERE key = ANY($1::text[])`, [[TARGET_SETTING, OWNER_SETTING, WRITER_SETTING]]);
        for (const [key, value] of [
          [CLOSED_SETTING, head.createdAt],
          ['generation', crypto.randomUUID()],
          // This server writes under its own name from now on. The original may still be alive.
          [PREVIOUS_OWNER_SETTING, repo.server],
          ...(options.browser ? [[RESTORE_BROWSER_SETTING, options.browser]] : [])
        ]) {
          await client.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
        }
      },
      true
    );
    await migrateUp(this.pool); // The backup may come from an older version
    await this.pool.query('DELETE FROM jobs');
    await this.pool.query('DELETE FROM backups');
    await fs.rm(path.join(this.dataDir, RESTORING), { force: true });
    await syncDirectory(this.dataDir);
    const { serverKey: _secret, ...about } = head;
    return { files: contents.length - damaged.length, rows, missing: damaged, head: about };
  }

  private async neverSetUp(blobs: string): Promise<boolean> {
    if ((await fs.readdir(blobs).catch(() => [] as string[])).length) return false;
    return this.pool.query('SELECT 1 FROM users LIMIT 1').then((r) => r.rows.length === 0, () => false);
  }

  private async assertEmptyDatabase(tablesMayExist: boolean, clear: boolean): Promise<void> {
    const { rows } = await this.pool.query(`SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' LIMIT 1`);
    if (!rows.length) return;
    const people = await this.pool.query('SELECT 1 FROM users LIMIT 1').then((r) => r.rows.length, () => 0);
    if (!tablesMayExist || people) throw new BackupError('This database is not empty. Restore onto an empty server.');
    if (!clear) return;
    // Tables without a single person: from an interruption, or from a new server that nobody has set up
    await this.pool.query('DROP SCHEMA public CASCADE');
    await this.pool.query('CREATE SCHEMA public');
  }
}

const stuckName = (repo: BackupFolder, hash: string) => `${repo.server}:${repo.keyNumber}:${hash}`;

/** Under its name only when it is complete. */
async function writeWhole(file: string, text: string): Promise<void> {
  await fs.writeFile(`${file}.part`, text, { mode: 0o600, flush: true });
  await fs.rename(`${file}.part`, file);
  await syncDirectory(path.dirname(file));
}

/** Whoever was restoring here is gone. */
export async function markInterrupted(dataDir: string): Promise<void> {
  const mark = await readRestoreMark(dataDir);
  if (mark && !mark.failed) {
    await writeWhole(path.join(dataDir, RESTORING), JSON.stringify({ ...mark, failed: 'The restore was interrupted. Start it again; what was copied is kept.' } satisfies RestoreMark));
  }
}

export async function readRestoreMark(dataDir: string): Promise<RestoreMark | null> {
  const text = await fs.readFile(path.join(dataDir, RESTORING), 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  return text === null ? null : (JSON.parse(text) as RestoreMark);
}

/** Reads a backup to its end, which proves every byte of it, and gives back the list of content. */
async function readWhole(repo: BackupFolder, name: string): Promise<Array<{ hash: string; size: number }>> {
  try {
    const { contents, rest } = await openBackup(repo, name);
    const first = await rest.next();
    const { version } = JSON.parse(String(first.value)) as { version?: number };
    if (!version) throw new DamagedBackupError('This backup is damaged. Try an older one.');
    if (version > MIGRATIONS.length) throw new BackupError('This backup was made by a newer version. Install that version first.');
    let end = false;
    for (let line = await rest.next(); !line.done; line = await rest.next()) end = line.value.startsWith('{"end":');
    if (!end) throw new DamagedBackupError('This backup is damaged. Try an older one.');
    return contents;
  } catch (err) {
    if (err instanceof BackupError || err instanceof BackupDiskError) throw err;
    if (err instanceof DamagedBackupError) throw new DamagedBackupError('The list of this backup is damaged. Try an older one.');
    throw new UnreadableBackupError('The list of this backup cannot be read. Try an older one.');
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

