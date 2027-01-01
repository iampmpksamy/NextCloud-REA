import fs from 'node:fs/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ServerKey, SERVER_KEY_SETTING } from '../../common/server-key';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database } from '../../database/database.service';
import { AuditService } from '../system/audit.service';
import { Backup, BackupError, InterruptedError, LIST_LOST, markInterrupted } from './backup';
import { ALIVE_SETTING, BackupsService, isComplete, toSummary } from './backups.service';
import { Copies } from './copies';
import { BackupDiskError, DamagedBackupError, WrongKeyError } from './format';
import { JobsService } from './jobs.service';
import type { Place } from './place';
import { inWords, placeFromEnv } from './place-from-env';
import { listBackups } from './repository';
import type { Side } from './sides';
import { CHECK_EVERY, DAY, isDue, isPast, type Kept, MANY_INTERRUPTIONS, passedAt, type RestoreTest, type Schedule, SCHEDULE_SETTING, TEST_EVERY, TESTED_SETTING, toRemove } from './schedule';

type Row = Record<string, unknown>;
const WORKER_LOCK = 620_114_006;
/** Longer than the slowest piece of 1 MiB can take. */
const STUCK = 10 * 60_000;
/** Somebody pressed the button and waits. Later it would come as a surprise. */
/** Tolerates a clock that is a little off. */
const SOON = (now: Date) => new Date(now.getTime() + 5 * 60_000);
const REPLACE_WITHIN = 2 * 60_000;

const known = (err: unknown) => err instanceof BackupError || err instanceof BackupDiskError || err instanceof DamagedBackupError || err instanceof WrongKeyError;

/** Does the slow work, one job after the other. The only part that reaches the backup disk. */
@Injectable()
export class WorkerService {
  private readonly logger = new Logger('Worker');
  private readonly backup: Backup;
  private readonly copies: Copies;
  private readonly place: Place;
  private stopping = false;
  private keyId: string | null = null;
  /** When something moved last. A job that hangs on a dead disk must not look alive. */
  private moved = Date.now();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Database) private readonly db: Database,
    @Inject(ServerKey) private readonly key: ServerKey,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(BackupsService) private readonly backups: BackupsService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {
    this.place = placeFromEnv(process.env, config.allowedPrivateHosts);
    this.backup = new Backup(this.db.connections, config.dataDir, this.place);
    this.copies = new Copies(this.db.connections, config.dataDir, config.reservedDiskBytes);
    this.backup.tick = this.copies.tick = () => (this.moved = Date.now());
  }

  /** Until `stop`. Only one worker at a time: a second one waits. */
  async run(note: () => Promise<void>): Promise<void> {
    const alive = async () => {
      if (Date.now() - this.moved > STUCK) return;
      await note();
      await this.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [ALIVE_SETTING, new Date().toISOString()]).catch(() => undefined);
    };
    const guard = await this.db.connections.connect();
    guard.on('error', () => this.stop()); // Without its lock it must not go on, also not in the middle of a backup
    try {
      for (;;) {
        const { rows } = await guard.query<{ mine: boolean }>('SELECT pg_try_advisory_lock($1) AS mine', [WORKER_LOCK]);
        if (rows[0]!.mine || this.stopping) break;
        this.moved = Date.now();
        await alive();
        await this.pause(2000);
      }
      // Whatever was running belonged to a worker that is gone.
      await markInterrupted(this.config.dataDir);
      await this.db.query(`UPDATE jobs SET state = 'failed', error = 'Interrupted because the server stopped.', input = '{}', finished_at = NOW() WHERE state = 'running'`);
      if ((await this.interruptions(new Date())) >= MANY_INTERRUPTIONS) {
        await this.backups.tellAdministrators('interrupted', 'Backup is interrupted again and again', 'Something ends every backup before it is finished. Perhaps the memory of the server is too small. Look at: docker compose logs worker');
      }
      // A test that was finished, but not cleared away
      const left = await this.copies.note('copy').catch(() => null);
      if (left?.test && left.state !== 'making') await this.copies.remove('copy').catch((err: unknown) => this.logger.warn(`A test copy was not deleted: ${err instanceof Error ? err.message : 'unknown error'}`));
      const beat = setInterval(() => void alive().catch(() => undefined), 10_000);
      try {
        await alive();
        while (!this.stopping) {
          const busy = await this.step().catch((err: unknown) => {
            this.logger.warn(`Will try again: ${err instanceof Error ? err.message : 'unknown error'}`);
            return false;
          });
          if (!busy) await this.pause(2000);
        }
      } finally {
        clearInterval(beat);
      }
    } finally {
      guard.release(true); // Ends the connection, and the lock with it
    }
  }

  stop(): void {
    this.stopping = true;
    this.backup.stopping = this.copies.stopping = true;
  }

  private async pause(ms: number): Promise<void> {
    for (const end = Date.now() + ms; !this.stopping && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
  }

  /** One job, if there is one or one is due. */
  async step(now = new Date()): Promise<boolean> {
    await this.loadKey();
    this.moved = Date.now();
    const [job] = await this.db.query(
      `UPDATE jobs SET state = 'running', started_at = NOW() WHERE id = (
         SELECT id FROM jobs WHERE state = 'queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`
    );
    if (job) {
      await this.perform(job);
      return true;
    }
    return this.planWork(now);
  }

  /** The key changes when a backup is restored onto this server. */
  private async loadKey(): Promise<void> {
    const [r] = await this.db.query('SELECT value FROM settings WHERE key = $1', [SERVER_KEY_SETTING]);
    const id = r ? String(r['value']) : null;
    if (id && id !== this.keyId) {
      await this.key.start(id, () => Promise.resolve());
      this.keyId = id;
      await this.backups.notePlace({ kind: this.place.kind, label: this.place.kind === 's3' ? this.place.label : '' });
    }
  }

  private async planWork(now: Date): Promise<boolean> {
    const [r] = await this.db.query('SELECT value FROM settings WHERE key = $1', [SCHEDULE_SETTING]);
    if (!r) return false;
    const schedule = JSON.parse(String(r['value'])) as Schedule;
    if (!schedule.enabled) return false;
    const [last] = await this.lastTries(now, 1);
    const before = last && { startedAt: last['started_at'] as Date, ok: last['state'] === 'done', interruptions: await this.interruptions(now) };
    if (isDue(now, schedule, before ?? null)) {
      await this.jobs.add('create');
      return true;
    }
    // Once a week everything is read again, because a disk can forget
    const known = (await this.db.query('SELECT * FROM backups ORDER BY created_at DESC')).map(toSummary);
    const newest = known.find(isComplete);
    const checked = Math.max(0, ...known.map((b) => (b.checkedAt && isPast(new Date(b.checkedAt), now) ? Date.parse(b.checkedAt) : 0)));
    const [tried] = await this.db.query(`SELECT 1 FROM jobs WHERE kind = 'check' AND created_at > $1 AND created_at <= $2`, [new Date(now.getTime() - DAY), SOON(now)]);
    if (newest && !tried && now.getTime() - checked > CHECK_EVERY) {
      await this.jobs.add('check', { name: newest.name });
      return true;
    }
    // Without a single file it would prove nothing
    if (newest?.files && (await this.testIsDue(now))) {
      await this.jobs.add('test_copy', { name: newest.name });
      return true;
    }
    return false;
  }

  private async testIsDue(now: Date): Promise<boolean> {
    const copy = await this.copies.note('copy');
    if (copy && !copy.test) return false; // Somebody is looking at it
    const [r] = await this.db.query('SELECT value FROM settings WHERE key = $1', [TESTED_SETTING]);
    const tested = r ? (JSON.parse(String(r['value'])) as { at: string; ok: boolean }) : null;
    if (tested?.ok && isPast(new Date(tested.at), now) && now.getTime() - Date.parse(tested.at) < TEST_EVERY) return false;
    // It reads everything. After a failure once a week is enough, after an interruption once a day.
    const [tried] = await this.db.query(
      `SELECT 1 FROM jobs WHERE kind IN ('copy', 'test_copy') AND created_at > CASE WHEN COALESCE(error, '') LIKE 'Interrupted%' THEN $1::timestamptz ELSE $2::timestamptz END AND created_at <= $3
         AND created_at > COALESCE((SELECT MAX(finished_at) FROM jobs WHERE kind = 'use_disk' AND state = 'done'), '-infinity')`,
      [new Date(now.getTime() - DAY), new Date(now.getTime() - 7 * DAY), SOON(now)]
    );
    return !tried;
  }

  /** Without those that a wrong clock put into the future. */
  private lastTries(now: Date, count: number): Promise<Row[]> {
    return this.db.query(
      `SELECT started_at, state, error FROM jobs WHERE kind = 'create' AND started_at IS NOT NULL AND started_at <= $1 ORDER BY started_at DESC LIMIT $2`,
      [SOON(now), count]
    );
  }

  private async interruptions(now: Date): Promise<number> {
    const tries = await this.lastTries(now, MANY_INTERRUPTIONS);
    const other = tries.findIndex((t) => !String(t['error'] ?? '').startsWith('Interrupted'));
    return other < 0 ? tries.length : other;
  }

  private async perform(job: Row): Promise<void> {
    const id = String(job['id']);
    const kind = String(job['kind']);
    const input = job['input'] as Record<string, unknown>;
    const by = (job['created_by'] as string | null) ?? null;
    const say = (text: string) => void this.db.query('UPDATE jobs SET progress = $2 WHERE id = $1', [id, text]).catch(() => undefined);
    try {
      const result = await this.work(kind, input, by, say, job);
      // After a restore this row is gone together with the old tables.
      await this.db.query(`UPDATE jobs SET state = 'done', result = $2, input = '{}', finished_at = NOW() WHERE id = $1 AND state = 'running'`, [id, result]);
    } catch (err) {
      const text = known(err) ? inWords(this.place.kind, (err as Error).message) : 'Something unexpected went wrong. The log of the worker says more.';
      this.logger.error(`${kind}: ${err instanceof Error ? err.message : 'unknown error'}`);
      await this.db.query(`UPDATE jobs SET state = 'failed', error = $2, input = '{}', finished_at = NOW() WHERE id = $1 AND state = 'running'`, [id, text]).catch(() => undefined);
      if ((kind === 'create' || kind === 'check' || kind === 'test_copy') && !(err instanceof InterruptedError)) {
        await this.audit.record(by, kind === 'create' ? 'backup.failed' : kind === 'check' ? 'backup.check.not_done' : 'restore.test.failed', text.slice(0, 300)).catch(() => undefined);
        await this.backups
          .tellAdministrators(kind, kind === 'create' ? 'Backup failed' : kind === 'check' ? 'The check of a backup failed' : 'The restore test failed', `${kind === 'create' ? 'The backup' : kind === 'check' ? 'The check of the backup' : 'Restoring the newest backup into a copy'} did not work:\n\n${text}`)
          .catch(() => undefined);
      }
    }
    await this.db.query(`DELETE FROM jobs WHERE finished_at < NOW() - INTERVAL '90 days'`).catch(() => undefined);
  }

  private async work(kind: string, input: Record<string, unknown>, by: string | null, say: (text: string) => void, job: Row): Promise<Record<string, unknown>> {
    switch (kind) {
      case 'use_disk': {
        await this.backup.useTarget(process.env['BACKUP_ON_SAME_DISK'] === 'true', input['continueOld'] === true);
        await this.audit.record(by, 'backup.disk_chosen');
        await this.readDisk();
        await this.countDamage();
        return { backups: (await listBackups(this.place)).length };
      }
      case 'list':
        return {
          backups: await listBackups(this.place).catch((trouble: unknown) => {
            if (known(trouble)) throw trouble;
            const err = trouble as NodeJS.ErrnoException;
            throw new BackupError(err.code === 'ENOENT' ? 'There is no backup disk. Name it in the file .env, see docs/INSTALL.md, Backup.' : `The backup disk cannot be read (${err.code}). Does its folder belong to user 1000?`);
          })
        };
      case 'create': {
        await this.tidy(); // First, so that an almost full disk has room
        const { name, report } = await this.backup.create(say).catch(async (err: unknown) => {
          if (!(err instanceof BackupError) || !err.message.includes('disk is full')) throw err;
          await this.backup.remove([]); // What interrupted runs left behind
          return this.backup.create(say);
        });
        await this.audit.record(by, 'backup.created', `${name}: ${report.files} files${report.unreadable.length ? `, ${report.unreadable.length} unreadable` : ''}`);
        await this.readDisk();
        // What was damaged may have been copied again. If the disk cannot tell, the new backup is there all the same.
        let trouble: string | null = null;
        await this.countDamage().catch((err: unknown) => {
          if (!(err instanceof BackupDiskError)) throw err;
          trouble = err.message;
        });
        if (report.unreadable.length) {
          const names = await this.namesOf(report.unreadable);
          await this.audit.record(by, 'backup.unreadable', names.slice(0, 300));
          await this.backups.tellAdministrators('unreadable', 'Backup not complete', `${report.unreadable.length} files could not be read on the server. Its disk may be failing. All other files are in the backup.\n\n${names}\n\nUploading the same file again repairs it.`);
        } else {
          await this.backups.allWell();
        }
        if (trouble) await this.backups.tellAdministrators('disk', 'Trouble with the backup disk', `The new backup is finished, but older ones could not be looked at:\n\n${trouble}`);
        else await this.tidy();
        return { name, files: report.files, copied: report.copied, unreadable: report.unreadable.length };
      }
      case 'check': {
        const name = String(input['name']);
        const { files, damaged, listDamaged } = await this.backup.check(name);
        await this.db.query('UPDATE backups SET checked_at = NOW(), damaged = $2 WHERE name = $1', [name, listDamaged ? LIST_LOST : damaged.length]);
        await this.countDamage();
        const bad = listDamaged || damaged.length > 0;
        await this.audit.record(by, bad ? 'backup.check.failed' : 'backup.checked', name);
        if (bad) {
          await this.backups.tellAdministrators(
            'damaged',
            'Backup damaged',
            listDamaged
              ? `The backup ${name} cannot be restored: its list is damaged. The backup disk may be failing. Make a new backup, better on another disk.`
              : `${damaged.length} of ${files} files of the backup ${name} are damaged. The backup disk may be failing. The next backup copies them again, if they are still on the server.`
          );
        }
        return { name, files, damaged: damaged.length, listDamaged };
      }
      case 'restore': {
        const key = this.key.open('restore-job', String(input['key']));
        const { files, rows } = await this.backup.restore(String(input['name']), key, say, { browser: String(input['browser']) });
        return { files, rows };
      }
      case 'copy':
      case 'test_copy': {
        const name = String(input['name']);
        await this.tellRepairs(by); // Of a worker that was killed
        const note = await this.copies.make(this.backup, name, kind === 'test_copy', say).catch(async (err: unknown) => {
          await this.tellRepairs(by).catch(() => undefined);
          // That says nothing about the backup. What was copied stays, and tomorrow it goes on
          if (kind === 'test_copy' && err instanceof BackupDiskError) throw new InterruptedError(`Interrupted because of the backup disk. ${err.message}`);
          if (kind === 'test_copy' && !(err instanceof InterruptedError)) await this.copies.remove('copy').catch(() => undefined);
          // A copy made by hand says something about the backup only if that is damaged
          if (err instanceof DamagedBackupError || (kind === 'test_copy' && !(err instanceof InterruptedError))) await this.noteTest(false, known(err) ? (err as Error).message : null);
          throw err;
        });
        await this.countDamage(); // What was damaged on the backup disk was set aside
        await this.tellRepairs(by);
        if (note.files) await this.noteTest(!note.missing.length, note.missing.length ? `${note.missing.length} files are damaged both in the backup and on the server.` : null);
        await this.audit.record(by, kind === 'copy' ? 'restore.copy_made' : 'restore.tested', `${name}: ${note.files} files`);
        if (kind === 'test_copy') {
          await this.copies.remove('copy');
          await this.copies.clearParts();
        }
        return { name, files: note.files, repaired: note.repaired };
      }
      case 'delete_copy': {
        const side = input['side'] as Side;
        const note = await this.copies.note(side);
        if ((note?.madeAt ?? '') !== String(input['madeAt'])) throw new BackupError('Something else is there now. Nothing was deleted.');
        if (side === 'copy') await this.tellRepairs(by);
        await this.copies.remove(side);
        await this.audit.record(by, side === 'copy' ? 'restore.copy_deleted' : 'restore.replaced_deleted');
        return {};
      }
      case 'replace': {
        if (Date.now() - (job['created_at'] as Date).getTime() > REPLACE_WITHIN) throw new BackupError('The worker was busy for too long, so nothing was changed. Try again.');
        await this.copies.replace(input['side'] as Side, String(by), String(input['madeAt']), String(job['id']));
        return {};
      }
      default:
        throw new Error(`Unknown job: ${kind}`);
    }
  }

  /** Which files somebody has to look after, with the person or workspace they belong to. */
  private async namesOf(hashes: string[]): Promise<string> {
    const rows = await this.db.query(
      `SELECT DISTINCT n.name, COALESCE(u.display_name, s.name) AS place FROM versions v JOIN nodes n ON n.id = v.node_id
         JOIN spaces s ON s.id = n.space_id LEFT JOIN users u ON u.id = s.person_id WHERE v.blob_hash = ANY($1::text[]) ORDER BY place, name LIMIT 21`,
      [hashes]
    );
    return rows.slice(0, 20).map((r) => `${String(r['place'])}: ${String(r['name'])}`).join('\n') + (rows.length > 20 ? '\nand more' : '');
  }

  private async tellRepairs(by: string | null): Promise<void> {
    const count = await this.copies.takeUntold();
    if (!count) return;
    await this.audit.record(by, 'files.repaired', `${count} files, from a backup`);
    await this.backups.tellAdministrators('repaired', 'Damaged files were repaired', `${count} files on the server were damaged or missing. They were brought back from the backup. The disk of the server may be failing.`);
  }

  private async noteTest(ok: boolean, text: string | null): Promise<void> {
    const at = new Date().toISOString();
    const [r] = await this.db.query('SELECT value FROM settings WHERE key = $1', [TESTED_SETTING]);
    const before = r ? passedAt(JSON.parse(String(r['value'])) as RestoreTest) : null;
    const note: RestoreTest = { at, ok, text, passedAt: ok ? at : before };
    await this.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [TESTED_SETTING, JSON.stringify(note)]);
  }

  /** Brings the table in line with the disk, which may have been used by another server before. */
  private async readDisk(): Promise<void> {
    const owner = await this.backup.owner();
    const there = (await listBackups(this.place)).filter((b) => b.server === owner);
    await this.db.query('DELETE FROM backups WHERE NOT (name = ANY($1::text[]))', [there.map((b) => b.name)]);
    // Those whose report could not be read then are read again
    await this.db.query('DELETE FROM backups WHERE files IS NULL');
    const known = new Set((await this.db.query('SELECT name FROM backups')).map((r) => String(r['name'])));
    for (const b of there) {
      if (known.has(b.name)) continue;
      const report = await this.backup.readReport(b.name);
      await this.db.query(
        `INSERT INTO backups (name, key_number, created_at, files, bytes, copied, seconds, unreadable) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [b.name, b.keyNumber, b.createdAt, report?.files ?? null, report?.bytes ?? null, report?.copied ?? null, report?.seconds ?? null, report?.unreadable.length ?? null]
      );
    }
  }

  /** Damage in one file concerns every backup that names it. */
  private async countDamage(only?: string[]): Promise<void> {
    const names = only ?? (await this.db.query('SELECT name FROM backups WHERE files IS NOT NULL')).map((r) => String(r['name']));
    for (const [name, missing] of await this.backup.holes(names)) {
      await this.db.query('UPDATE backups SET damaged = $2 WHERE name = $1 AND damaged IS DISTINCT FROM $2 AND NOT (damaged IS NULL AND $2 = 0)', [name, missing]);
    }
  }

  private async tidy(): Promise<void> {
    // A lost list is the one kind of damage that costs a backup its place. So it is looked at again just before.
    const lost = await this.db.query('SELECT name FROM backups WHERE damaged >= $1', [LIST_LOST]);
    try {
      if (lost.length) await this.countDamage(lost.map((r) => String(r['name'])));
    } catch (err) {
      if (err instanceof InterruptedError) throw err;
      return this.logger.warn(`Nothing was tidied up: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
    const known: Kept[] = [];
    for (const row of await this.db.query('SELECT * FROM backups')) {
      const b = toSummary(row);
      // Backups of an unknown key are left alone: nobody here can say what they are worth.
      if (b.files === null || !(await this.backup.knownKey(b.keyNumber))) continue;
      known.push({ name: b.name, createdAt: new Date(b.createdAt), complete: isComplete(b), damaged: !b.unreadable && Number(row['damaged']) < LIST_LOST });
    }
    const old = toRemove(known, new Date());
    if (!old.length) return;
    try {
      await this.backup.remove(old);
    } catch (err) {
      if (!(err instanceof InterruptedError)) this.logger.warn(`Old backups were not removed: ${err instanceof Error ? err.message : 'unknown error'}`);
      return; // The table stays as it is: the disk may only be away
    }
    await this.readDisk();
  }

  /** For the health check of the container. */
  static heartbeat(file: string): () => Promise<void> {
    return () => fs.writeFile(file, String(Date.now()));
  }
}
