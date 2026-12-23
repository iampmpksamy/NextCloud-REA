import { Inject, Injectable } from '@nestjs/common';
import { BackupSettingsSchema, CodeOnlySchema, type BackupOverview, type BackupSummary, type Job } from '@dainas/shared-types';
import { conflict, notFound } from '../../common/errors';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database } from '../../database/database.service';
import { type ActiveSession, SessionsService } from '../auth/sessions.service';
import { AuditService } from '../system/audit.service';
import { Backup, BackupError, KEY_SETTING, TARGET_SETTING } from './backup';
import { JobsService } from './jobs.service';
import { nextSlot, type Schedule, WARN_AFTER } from './schedule';

export const SCHEDULE_SETTING = 'backup_schedule';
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
    damaged: number(r['damaged'])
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
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  private async read<T>(key: string): Promise<T | null> {
    const [r] = await this.db.query('SELECT value FROM settings WHERE key = $1', [key]);
    return r ? (JSON.parse(String(r['value'])) as T) : null;
  }

  private engine(): Backup {
    return new Backup(this.db.connections, this.config.dataDir, '/no-disk-here');
  }

  /** Mistakes of the person, not of the server. */
  private explained<T>(work: Promise<T>): Promise<T> {
    return work.catch((err: unknown) => {
      if (err instanceof BackupError) conflict('BACKUP_NOT_READY', err.message);
      throw err;
    });
  }

  async overview(now = new Date()): Promise<BackupOverview> {
    const [schedule, key, target] = [
      await this.read<Schedule>(SCHEDULE_SETTING),
      await this.read<{ number: number; confirmed: boolean }>(KEY_SETTING),
      await this.read<{ id: string }>(TARGET_SETTING)
    ];
    const backups = (await this.db.query('SELECT * FROM backups ORDER BY created_at DESC')).map(toSummary);
    const good = backups.find(isComplete) ?? null;
    const [failed] = await this.db.query(
      `SELECT error, finished_at FROM jobs WHERE kind = 'create' AND state IN ('done', 'failed') ORDER BY finished_at DESC LIMIT 1`
    );
    const from = Math.max(schedule ? Date.parse(schedule.since) : 0, good ? Date.parse(good.createdAt) : 0);
    return {
      enabled: schedule?.enabled ?? false,
      hour: schedule?.hour ?? 2,
      timeZone: schedule?.timeZone ?? null,
      next: schedule?.enabled ? nextSlot(now, schedule).toISOString() : null,
      disk: target !== null,
      key: key && { number: key.number, confirmed: key.confirmed },
      lastGood: good?.createdAt ?? null,
      lastError: failed?.['error'] ? String(failed['error']) : null,
      late: Boolean(schedule?.enabled) && now.getTime() - from > WARN_AFTER,
      running: await this.jobs.active(['create', 'check', 'use_disk']),
      backups
    };
  }

  async start(admin: ActiveSession): Promise<Job> {
    const { key, disk } = await this.overview();
    if (!disk || !key?.confirmed) conflict('BACKUP_NOT_READY', 'Choose the backup disk and save the recovery key first.');
    return this.jobs.add('create', {}, admin.userId);
  }

  async job(id: string): Promise<Job> {
    return (/^[0-9a-f-]{36}$/.test(id) ? await this.jobs.get(id) : null) ?? notFound('This job does not exist.');
  }

  async check(admin: ActiveSession, name: string): Promise<Job> {
    const [known] = await this.db.query('SELECT 1 FROM backups WHERE name = $1', [name]);
    if (!known) notFound('This backup does not exist.');
    return this.jobs.add('check', { name }, admin.userId);
  }

  useDisk(admin: ActiveSession): Promise<Job> {
    return this.jobs.add('use_disk', {}, admin.userId);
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

  async save(admin: ActiveSession, body: unknown): Promise<BackupOverview> {
    const input = BackupSettingsSchema.parse(body);
    const { key, disk } = await this.overview();
    if (input.enabled && (!disk || !key?.confirmed)) conflict('BACKUP_NOT_READY', 'Choose the backup disk and save the recovery key first.');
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
