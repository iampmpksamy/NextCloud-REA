import fs from 'node:fs/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ServerKey, SERVER_KEY_SETTING } from '../../common/server-key';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database } from '../../database/database.service';
import { MailService } from '../mail/mail.service';
import { AuditService } from '../system/audit.service';
import { Backup, BackupError, InterruptedError } from './backup';
import { BackupsService, isComplete, SCHEDULE_SETTING, toSummary } from './backups.service';
import { DamagedBackupError, WrongKeyError } from './format';
import { JobsService } from './jobs.service';
import { listBackups } from './repository';
import { CHECK_EVERY, DAY, isDue, type Schedule, toRemove } from './schedule';

type Row = Record<string, unknown>;
const WORKER_LOCK = 620_114_006;
const WARNED_SETTING = 'backup_warned_at';

/** Does the slow work, one job after the other. The only part that reaches the backup disk. */
@Injectable()
export class WorkerService {
  private readonly logger = new Logger('Worker');
  private readonly backup: Backup;
  private readonly folder = process.env['BACKUP_FOLDER']?.trim() || '/backup';
  private stopping = false;
  private keyId: string | null = null;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(Database) private readonly db: Database,
    @Inject(ServerKey) private readonly key: ServerKey,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(BackupsService) private readonly backups: BackupsService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {
    this.backup = new Backup(this.db.connections, config.dataDir, this.folder);
  }

  /** Until `stop`. Only one worker at a time: a second one waits. */
  async run(alive: () => Promise<void>): Promise<void> {
    const guard = await this.db.connections.connect();
    guard.on('error', () => (this.stopping = true)); // Without its lock it must not go on
    try {
      for (;;) {
        const { rows } = await guard.query<{ mine: boolean }>('SELECT pg_try_advisory_lock($1) AS mine', [WORKER_LOCK]);
        if (rows[0]!.mine || this.stopping) break;
        await alive();
        await this.pause(2000);
      }
      // Whatever was running belonged to a worker that is gone.
      await this.db.query(`UPDATE jobs SET state = 'failed', error = 'Interrupted because the server stopped.', finished_at = NOW() WHERE state = 'running'`);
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
    this.backup.stopping = true;
  }

  private async pause(ms: number): Promise<void> {
    for (const end = Date.now() + ms; !this.stopping && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
  }

  /** One job, if there is one or one is due. */
  async step(now = new Date()): Promise<boolean> {
    await this.loadKey();
    const [job] = await this.db.query(
      `UPDATE jobs SET state = 'running', started_at = NOW() WHERE id = (
         SELECT id FROM jobs WHERE state = 'queued' ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`
    );
    if (job) {
      await this.perform(job);
      return true;
    }
    if (await this.planWork(now)) return true;
    await this.warnIfLate(now);
    return false;
  }

  /** The key changes when a backup is restored onto this server. */
  private async loadKey(): Promise<void> {
    const [r] = await this.db.query('SELECT value FROM settings WHERE key = $1', [SERVER_KEY_SETTING]);
    const id = r ? String(r['value']) : null;
    if (id && id !== this.keyId) {
      await this.key.start(id, () => Promise.resolve());
      this.keyId = id;
    }
  }

  private async planWork(now: Date): Promise<boolean> {
    const [r] = await this.db.query('SELECT value FROM settings WHERE key = $1', [SCHEDULE_SETTING]);
    if (!r) return false;
    const schedule = JSON.parse(String(r['value'])) as Schedule;
    if (!schedule.enabled) return false;
    const [last] = await this.db.query(
      `SELECT started_at, state, error FROM jobs WHERE kind = 'create' AND started_at IS NOT NULL ORDER BY started_at DESC LIMIT 1`
    );
    const before = last && { startedAt: last['started_at'] as Date, ok: last['state'] === 'done', interrupted: String(last['error'] ?? '').startsWith('Interrupted') };
    if (isDue(now, schedule, before ?? null)) {
      await this.jobs.add('create');
      return true;
    }
    // Once a week everything is read again, because a disk can forget
    const known = (await this.db.query('SELECT * FROM backups ORDER BY created_at DESC')).map(toSummary);
    const newest = known.find(isComplete);
    const checked = Math.max(0, ...known.map((b) => (b.checkedAt ? Date.parse(b.checkedAt) : 0)));
    const [tried] = await this.db.query(`SELECT 1 FROM jobs WHERE kind = 'check' AND created_at > $1`, [new Date(now.getTime() - DAY)]);
    if (newest && !tried && now.getTime() - checked > CHECK_EVERY) {
      await this.jobs.add('check', { name: newest.name });
      return true;
    }
    return false;
  }

  private async perform(job: Row): Promise<void> {
    const id = String(job['id']);
    const kind = String(job['kind']);
    const input = job['input'] as Record<string, unknown>;
    const by = (job['created_by'] as string | null) ?? null;
    const say = (text: string) => void this.db.query('UPDATE jobs SET progress = $2 WHERE id = $1', [id, text]).catch(() => undefined);
    try {
      const result = await this.work(kind, input, by, say);
      // After a restore this row is gone together with the old tables.
      await this.db.query(`UPDATE jobs SET state = 'done', result = $2, input = '{}', finished_at = NOW() WHERE id = $1`, [id, result]);
    } catch (err) {
      const known = err instanceof BackupError || err instanceof DamagedBackupError || err instanceof WrongKeyError;
      const text = known ? (err as Error).message : 'Something unexpected went wrong. The log of the worker says more.';
      this.logger.error(`${kind}: ${err instanceof Error ? err.message : 'unknown error'}`);
      await this.db.query(`UPDATE jobs SET state = 'failed', error = $2, input = '{}', finished_at = NOW() WHERE id = $1`, [id, text]).catch(() => undefined);
      if (kind === 'create' && !(err instanceof InterruptedError)) {
        await this.audit.record(by, 'backup.failed', text.slice(0, 300)).catch(() => undefined);
        await this.tellAdministrators('Backup failed', `The backup did not work:\n\n${text}\n\nIt is tried again in an hour if it was planned.`);
      }
    }
    await this.db.query(`DELETE FROM jobs WHERE finished_at < NOW() - INTERVAL '90 days'`).catch(() => undefined);
  }

  private async work(kind: string, input: Record<string, unknown>, by: string | null, say: (text: string) => void): Promise<Record<string, unknown>> {
    switch (kind) {
      case 'use_disk': {
        await this.backup.useTarget(process.env['BACKUP_ON_SAME_DISK'] === 'true');
        await this.audit.record(by, 'backup.disk_chosen');
        await this.readDisk();
        return { backups: (await listBackups(this.folder)).length };
      }
      case 'list':
        return { backups: await listBackups(this.folder).catch(() => []) };
      case 'create': {
        const { name, report } = await this.backup.create(say);
        await this.audit.record(by, 'backup.created', `${name}: ${report.files} files${report.unreadable.length ? `, ${report.unreadable.length} unreadable` : ''}`);
        await this.readDisk();
        if (report.unreadable.length) {
          await this.tellAdministrators('Backup not complete', `${report.unreadable.length} files could not be read on the server. Its disk may be failing. All other files are in the backup.`);
        } else {
          await this.db.query('DELETE FROM settings WHERE key = $1', [WARNED_SETTING]);
        }
        await this.tidy();
        return { name, files: report.files, copied: report.copied, unreadable: report.unreadable.length };
      }
      case 'check': {
        const name = String(input['name']);
        const { files, damaged } = await this.backup.check(name);
        await this.db.query('UPDATE backups SET checked_at = NOW(), damaged = $2 WHERE name = $1', [name, damaged.length]);
        await this.audit.record(by, damaged.length ? 'backup.check.failed' : 'backup.checked', name);
        if (damaged.length) {
          await this.tellAdministrators('Backup damaged', `${damaged.length} of ${files} files of the backup ${name} are damaged. The backup disk may be failing. The next backup copies them again.`);
        }
        return { name, files, damaged: damaged.length };
      }
      case 'restore': {
        const key = this.key.open('restore-job', String(input['key']));
        const { files, rows } = await this.backup.restore(String(input['name']), key, say, { browser: String(input['browser']) });
        return { files, rows };
      }
      default:
        throw new Error(`Unknown job: ${kind}`);
    }
  }

  /** Brings the table in line with the disk, which may have been used by another server before. */
  private async readDisk(): Promise<void> {
    const there = await listBackups(this.folder);
    await this.db.query('DELETE FROM backups WHERE NOT (name = ANY($1::text[]))', [there.map((b) => b.name)]);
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

  private async tidy(): Promise<void> {
    const known = (await this.db.query('SELECT * FROM backups')).map(toSummary);
    // Backups of an unknown key are left alone: nobody here can say what they are worth.
    const old = toRemove(known.filter((b) => b.files !== null).map((b) => ({ name: b.name, createdAt: new Date(b.createdAt), complete: isComplete(b) })), new Date());
    if (!old.length) return;
    try {
      await this.backup.remove(old);
    } catch (err) {
      if (!(err instanceof InterruptedError)) this.logger.warn(`Old backups were not removed: ${err instanceof Error ? err.message : 'unknown error'}`);
    }
    await this.readDisk();
  }

  private async warnIfLate(now: Date): Promise<void> {
    const { late, lastGood } = await this.backups.overview(now);
    if (!late) return;
    const [r] = await this.db.query('SELECT value FROM settings WHERE key = $1', [WARNED_SETTING]);
    if (r && now.getTime() - Date.parse(String(r['value'])) < DAY) return;
    await this.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [WARNED_SETTING, now.toISOString()]);
    this.logger.warn('No complete backup for more than 48 hours.');
    await this.tellAdministrators('No backup for two days', lastGood ? `The last complete backup is from ${lastGood.slice(0, 16).replace('T', ' ')} UTC.` : 'There is no complete backup yet.');
  }

  private async tellAdministrators(subject: string, text: string): Promise<void> {
    const admins = await this.db.query(`SELECT email FROM users WHERE role = 'admin' AND disabled_at IS NULL AND email IS NOT NULL`).catch(() => []);
    for (const a of admins) {
      this.mail.inBackground(async () => {
        if (await this.mail.isReady()) await this.mail.send(String(a['email']), subject, `${text}\n\nMore: Administration, Backup.`);
      });
    }
  }

  /** For the health check of the container. */
  static heartbeat(file: string): () => Promise<void> {
    return () => fs.writeFile(file, String(Date.now()));
  }
}
