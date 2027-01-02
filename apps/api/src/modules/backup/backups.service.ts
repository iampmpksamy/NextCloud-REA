import { Inject, Injectable } from '@nestjs/common';
import { BackupSettingsSchema, CodeOnlySchema, UseDiskSchema, type BackupOverview, type BackupSummary, type Job, type JobKind } from '@dainas/shared-types';
import { conflict, notFound } from '../../common/errors';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database } from '../../database/database.service';
import { type ActiveSession, CLOSED_SETTING, SessionsService } from '../auth/sessions.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditService } from '../system/audit.service';
import { Backup, BackupError, KEY_SETTING, PREVIOUS_OWNER_SETTING, type StoredKeys, TARGET_SETTING } from './backup';
import { type SideNote, SIDE_SETTING } from './copies';
import { JobsService } from './jobs.service';
import { FEW_LEFTOVERS } from './leftovers';
import { backupWorks } from './limit';
import { inWords } from './place-from-env';
import { DAY, isPast, nextSlot, type RestoreTest, type Schedule, SCHEDULE_SETTING, TEST_LATE, TESTED_SETTING, WARN_AFTER } from './schedule';

/** When the worker last did something. */
export const ALIVE_SETTING = 'worker_alive';
export const EVERY_JOB: JobKind[] = ['use_disk', 'list', 'create', 'check', 'restore', 'copy', 'test_copy', 'delete_copy', 'replace'];
/** Where the worker puts backups. Only it knows. */
const PLACE_SETTING = 'backup_place';
const WARNED_SETTING = 'backup_warned';
/** Nothing heals it if the file is gone from the server too, and it may stay for months. So it is said last, and rarely. */
const OLD_DAMAGE = 'An older backup is damaged';
const WORKER_QUIET = 15 * 60_000;
type Row = Record<string, unknown>;
const number = (v: unknown) => (v === null || v === undefined ? null : Number(v));

export function toSummary(r: Row): BackupSummary {
  return {
    name: String(r['name']),
    keyNumber: Number(r['key_number']),
    createdAt: (r['created_at'] as Date).toISOString(),
    files: number(r['files']),
    bytes: number(r['bytes']),
    seconds: number(r['seconds']),
    unreadable: number(r['unreadable']),
    checkedAt: r['checked_at'] ? (r['checked_at'] as Date).toISOString() : null,
    // A lost list concerns all of its files
    damaged: r['damaged'] === null ? null : Math.min(Number(r['damaged']), Math.max(1, Number(r['files'] ?? 1)))
  };
}
export const isComplete = (b: BackupSummary) => b.files !== null && !b.unreadable && !b.damaged;

/** What the pages need. The disk itself is reached only by the worker. */
@Injectable()
export class BackupsService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Database) private readonly db: Database,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService
  ) {}

  private async read<T>(key: string): Promise<T | null> {
    const [r] = await this.db.query('SELECT value FROM settings WHERE key = $1', [key]);
    return r ? (JSON.parse(String(r['value'])) as T) : null;
  }

  async notePlace(place: NonNullable<BackupOverview['place']>): Promise<void> {
    await this.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [PLACE_SETTING, JSON.stringify(place)]);
  }

  private place(): Promise<BackupOverview['place']> {
    return this.read(PLACE_SETTING);
  }

  private engine(): Backup {
    return new Backup(this.db.connections, this.config.dataDir, '/no-disk-here');
  }

  /** Mistakes of the person, not of the server. */
  private explained<T>(work: Promise<T>): Promise<T> {
    return work.catch((err: unknown) => {
      if (err instanceof BackupError) return this.place().then((p) => conflict('BACKUP_NOT_READY', inWords(p?.kind, err.message)));
      throw err;
    });
  }

  async overview(now = new Date()): Promise<BackupOverview> {
    const [previous] = await this.db.query('SELECT value FROM settings WHERE key = $1', [PREVIOUS_OWNER_SETTING]).then((x) => [x[0] ?? null]);
    const [schedule, key, target] = [
      await this.read<Schedule>(SCHEDULE_SETTING),
      await this.read<StoredKeys>(KEY_SETTING),
      await this.read<{ id: string }>(TARGET_SETTING)
    ];
    const backups = (await this.db.query('SELECT * FROM backups ORDER BY created_at DESC')).map(toSummary);
    const good = backups.find((b) => isComplete(b) && isPast(new Date(b.createdAt), now)) ?? null;
    const [failed] = await this.db.query(
      `SELECT error, finished_at FROM jobs WHERE kind = 'create' AND state IN ('done', 'failed') ORDER BY finished_at DESC LIMIT 1`
    );
    const since = schedule && isPast(new Date(schedule.since), now) ? Date.parse(schedule.since) : 0;
    const late = Boolean(schedule?.enabled) && now.getTime() - Math.max(since, good ? Date.parse(good.createdAt) : 0) > WARN_AFTER;
    const [beat] = await this.db.query('SELECT value FROM settings WHERE key = $1', [ALIVE_SETTING]);
    const [waiting] = await this.db.query(`SELECT 1 FROM jobs WHERE state = 'queued' AND created_at < $1`, [new Date(now.getTime() - 10 * 60_000)]);
    const quiet = beat ? now.getTime() - Date.parse(String(beat['value'])) > WORKER_QUIET : Boolean(waiting);
    const workerDown = (Boolean(schedule?.enabled) || Boolean(waiting)) && quiet;
    const lastError = failed?.['error'] ? String(failed['error']) : null;
    const old = backups.find((b) => b.damaged);
    const [copy, replaced, tested] = [
      await this.read<SideNote>(SIDE_SETTING.copy),
      await this.read<SideNote>(SIDE_SETTING.replaced),
      await this.read<RestoreTest>(TESTED_SETTING)
    ];
    const testedAt = tested?.ok && isPast(new Date(tested.at), now) ? Date.parse(tested.at) : 0;
    const untested = Boolean(schedule?.enabled) && now.getTime() - Math.max(since, testedAt) > TEST_LATE;
    const cause =
      schedule?.enabled && lastError
        ? `The last backup did not work. ${lastError}`
        : backups[0]?.damaged
          ? 'A backup is damaged. The backup disk may be failing.'
          : backups[0]?.unreadable
            ? 'Files on the server could not be read, so the last backup is not complete. The audit log names them. The disk of the server may be failing.'
            : tested && !tested.ok
              ? `The last restore test did not work. ${tested.text ?? ''}`.trim()
              : untested
                ? `No restore was tested for more than 40 days.${copy && !copy.test ? ' The test waits until the restored copy is deleted.' : ''}`
                : old
                  ? `${OLD_DAMAGE}: ${old.name}. The newest is not. If you do not need it, remove it: docker compose exec worker node apps/api/dist/backup.js remove ${old.name}`
                  : null;
    const trouble = workerDown
      ? 'The worker does not run, so there are no backups. Is the backup disk connected? Look at: docker compose ps, docker compose logs worker'
      : late
        ? ['There has been no complete backup for more than two days.', cause].filter(Boolean).join(' ')
        : cause;
    const [unknown] = await this.db.query('SELECT COUNT(*) AS n FROM leftovers');
    const [full] = schedule?.enabled && !(await backupWorks(this.db, now))
      ? await this.db.query('SELECT 1 FROM (SELECT SUM(size) AS stored FROM blobs) b WHERE stored >= $1', [this.config.storageLimitBytes * 0.8])
      : [];
    const place = await this.place();
    const problem = full
      ? `${trouble && !trouble.startsWith(OLD_DAMAGE) ? trouble : 'The daily backup is on, but there is no recent one that is complete and was tested.'} Until then the server takes only a few new files, or none. "Back up now" is the fastest way.`
      : trouble;
    return {
      enabled: schedule?.enabled ?? false,
      hour: schedule?.hour ?? 2,
      timeZone: schedule?.timeZone ?? null,
      next: schedule?.enabled ? nextSlot(now, schedule).toISOString() : null,
      disk: target !== null,
      key: key && (key.current ?? key.pending) ? { number: (key.current ?? key.pending)!.number, confirmed: key.current !== null } : null,
      previous: previous !== null,
      unknownFiles: Number(unknown!['n']) > FEW_LEFTOVERS ? Number(unknown!['n']) : 0,
      place,
      problem: problem && inWords(place?.kind, problem),
      lastGood: good?.createdAt ?? null,
      lastError,
      late,
      running: await this.jobs.active(EVERY_JOB),
      backups,
      copy: copy && { state: copy.state, backupFrom: copy.backupFrom },
      replaced: replaced && { state: replaced.state, at: replaced.backupFrom },
      restoreTest: tested && { at: tested.at, ok: tested.ok, text: tested.text }
    };
  }

  async start(admin: ActiveSession): Promise<Job> {
    const { key, disk, place } = await this.overview();
    if (!disk || !key?.confirmed) conflict('BACKUP_NOT_READY', inWords(place?.kind, 'Choose the backup disk and save the recovery key first.'));
    return this.jobs.add('create', {}, admin.userId);
  }

  async job(id: string): Promise<Job> {
    return (/^[0-9a-f-]{36}$/.test(id) ? await this.jobs.get(id) : null) ?? notFound('This job does not exist.');
  }

  async mustBeKnown(name: string): Promise<void> {
    const [known] = await this.db.query('SELECT 1 FROM backups WHERE name = $1', [name]);
    if (!known) notFound('This backup does not exist.');
  }

  async check(admin: ActiveSession, name: string): Promise<Job> {
    await this.mustBeKnown(name);
    return this.jobs.add('check', { name }, admin.userId);
  }

  useDisk(admin: ActiveSession, body: unknown): Promise<Job> {
    return this.jobs.add('use_disk', UseDiskSchema.parse(body ?? {}), admin.userId);
  }

  async newKey(admin: ActiveSession): Promise<{ number: number; key: string }> {
    if (await this.jobs.active(['create', 'check'])) conflict('ALREADY_RUNNING', 'Wait until the running backup is finished.');
    const made = await this.explained(this.engine().newKey());
    await this.audit.record(admin.userId, 'backup.key_made', `number ${made.number}`);
    return made;
  }

  async confirmKey(admin: ActiveSession, body: unknown): Promise<void> {
    await this.explained(this.engine().confirmKey(CodeOnlySchema.parse(body).code));
    await this.audit.record(admin.userId, 'backup.key_confirmed');
  }

  /**
   * Called by the API every few minutes, not by the worker: a worker that does not run cannot say so.
   * One mail a day for the same kind of trouble.
   */
  async warn(now = new Date()): Promise<void> {
    const { problem, enabled } = await this.overview(now);
    if (!problem || !enabled) return;
    if (problem.startsWith(OLD_DAMAGE)) await this.tellAdministrators(OLD_DAMAGE, OLD_DAMAGE, problem, now, 30 * DAY);
    else await this.tellAdministrators('problem', 'Trouble with the backup', problem, now);
  }

  async tellAdministrators(kind: string, subject: string, text: string, now = new Date(), every = DAY): Promise<void> {
    const [closed] = await this.db.query('SELECT 1 FROM settings WHERE key = $1', [CLOSED_SETTING]);
    if (closed) return;
    const told = (await this.read<Record<string, string>>(WARNED_SETTING)) ?? {};
    const before = Date.parse(told[kind] ?? '');
    if (before <= now.getTime() && now.getTime() - before < every) return;
    const place = await this.place();
    await this.notifications.administrators(kind, inWords(place?.kind, subject), inWords(place?.kind, text));
    told[kind] = now.toISOString();
    await this.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [WARNED_SETTING, JSON.stringify(told)]);
  }

  /** After a good backup, new trouble is told at once again. */
  async allWell(): Promise<void> {
    await this.db.query(`UPDATE settings SET value = COALESCE(jsonb_strip_nulls(jsonb_build_object($2::text, value::jsonb->$2)), '{}')::text WHERE key = $1`, [WARNED_SETTING, OLD_DAMAGE]);
  }

  async save(admin: ActiveSession, body: unknown): Promise<BackupOverview> {
    const input = BackupSettingsSchema.parse(body);
    const { key, disk, place } = await this.overview();
    if (input.enabled && (!disk || !key?.confirmed)) conflict('BACKUP_NOT_READY', inWords(place?.kind, 'Choose the backup disk and save the recovery key first.'));
    await this.db.tx(async (tx) => {
      await this.sessions.holdAdmin(tx, admin);
      const { rows } = await tx.query('SELECT value FROM settings WHERE key = $1 FOR UPDATE', [SCHEDULE_SETTING]);
      const old = rows[0] ? (JSON.parse(String(rows[0]['value'])) as Schedule) : null;
      const next: Schedule = { ...input, since: old?.enabled && input.enabled ? old.since : new Date().toISOString() };
      await tx.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [
        SCHEDULE_SETTING,
        JSON.stringify(next)
      ]);
      await this.audit.record(admin.userId, 'backup.settings', input.enabled ? `daily at ${input.hour}:00, ${input.timeZone}` : 'off', tx);
    });
    return this.overview();
  }
}
