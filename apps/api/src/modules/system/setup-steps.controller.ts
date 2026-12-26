import { Body, Controller, Get, Inject, Param, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  SaveStepSchema,
  SetupStepSchema,
  type Reach,
  type SetupCheck,
  type SetupProgress,
  type SetupStep
} from '@dainas/shared-types';
import { conflict } from '../../common/errors';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database } from '../../database/database.service';
import { SecurityService } from '../auth/security.service';
import { AdminGuard, type AuthenticatedRequest, SessionGuard } from '../auth/session.guard';
import { SessionsService } from '../auth/sessions.service';
import { BlobStore } from '../files/blob-store';
import { backupWorks } from '../backup/limit';
import { AuditService } from './audit.service';

const SETTING = 'setup';
const GB = 1000 ** 3;
interface Saved {
  done: SetupStep[];
  reach: Reach | null;
}

/** Leads the first administrator through what the server needs. Can be stopped and continued. */
@ApiTags('Setup')
@UseGuards(SessionGuard, AdminGuard)
@Controller('api/v1/setup')
export class SetupStepsController {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Database) private readonly db: Database,
    @Inject(BlobStore) private readonly blobs: BlobStore,
    @Inject(SecurityService) private readonly security: SecurityService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  /** `from` is the address in the browser of the administrator. */
  @Get('checks')
  async checks(@Query('from') from?: string, @Query('clock') clock?: string): Promise<SetupProgress> {
    const [row] = await this.db.query('SELECT value FROM settings WHERE key = $1', [SETTING]);
    return this.progress(row ? (JSON.parse(String(row['value'])) as Saved) : { done: [], reach: null }, String(from ?? ''), clock ? Number(clock) : undefined);
  }

  @Put('steps/:step')
  async save(@Req() req: AuthenticatedRequest, @Param('step') name: string, @Body() body: unknown): Promise<SetupProgress> {
    const step = SetupStepSchema.parse(name);
    const { from, reach, clock } = SaveStepSchema.parse(body);
    const problem = (await this.look(from, clock)).find((c) => c.step === step && c.result === 'bad');
    if (problem) conflict('STEP_NOT_READY', problem.detail);
    const saved = await this.db.tx(async (tx) => {
      await this.sessions.holdAdmin(tx, req.auth!);
      await tx.query(`INSERT INTO settings (key, value) VALUES ($1, '{"done":[],"reach":null}') ON CONFLICT DO NOTHING`, [SETTING]);
      const { rows } = await tx.query('SELECT value FROM settings WHERE key = $1 FOR UPDATE', [SETTING]);
      const now = JSON.parse(String(rows[0]!['value'])) as Saved;
      const missing = SetupStepSchema.options.filter((s) => s !== 'finish' && !now.done.includes(s));
      if (step === 'finish' && missing.length) conflict('STEPS_MISSING', 'Finish the other steps first.');
      const next: Saved = { done: [...new Set([...now.done, step])], reach: reach ?? now.reach };
      await tx.query('UPDATE settings SET value = $2 WHERE key = $1', [SETTING, JSON.stringify(next)]);
      if (step === 'finish' && !now.done.includes('finish')) await this.audit.record(req.auth!.userId, 'server.setup_finished', undefined, tx);
      return next;
    });
    return this.progress(saved, from, clock);
  }

  private async progress(saved: Saved, from: string, clock?: number): Promise<SetupProgress> {
    return {
      ...saved,
      finished: saved.done.includes('finish'),
      address: this.config.webOrigin,
      checks: await this.look(from, clock),
      backupWorks: await backupWorks(this.db)
    };
  }

  private async look(from: string, clock?: number): Promise<SetupCheck[]> {
    const free = await this.blobs.freeBytes();
    const gb = (bytes: number) => `${(bytes / GB).toFixed(1)} GB`;
    const own = this.config.webOrigin;
    const local = ['localhost', '127.0.0.1'].includes(new URL(own).hostname);
    // Compared with the browser: server and database usually share one clock.
    const drift = clock && Number.isFinite(clock) ? Math.abs(clock - Date.now()) / 1000 : 0;
    const writable = await this.blobs.canWrite();
    const room = free - this.config.reservedDiskBytes;

    return [
      { step: 'machine', result: 'good', title: 'Database', detail: 'It answers.' },
      {
        step: 'machine',
        result: writable ? 'good' : 'bad',
        title: 'Data folder',
        detail: writable ? 'It belongs to this server and can be written.' : 'The server cannot write into it. Check the disk and its rights.'
      },
      {
        step: 'machine',
        result: drift < 60 ? 'good' : 'warning',
        title: 'Clock',
        detail:
          drift < 60
            ? 'Server and browser agree. Codes from authenticator apps need the right time.'
            : 'The clocks of the server and this browser differ by more than a minute. Codes from authenticator apps may not work.'
      },
      from === own
        ? { step: 'address', result: 'good', title: 'Address', detail: `You opened this page at ${own}. Links and passkeys use the same address.` }
        : {
            step: 'address',
            result: 'bad',
            title: 'Address',
            detail: `This server thinks its address is ${own}, but you opened another one. Set WEB_ORIGIN in the file .env to the address people will type, then run: docker compose up -d`
          },
      own.startsWith('https://')
        ? { step: 'address', result: 'good', title: 'Encryption', detail: 'Your browser accepted the certificate.' }
        : {
            step: 'address',
            result: 'warning',
            title: 'Encryption',
            detail: local
              ? 'Only this computer can reach the server, so HTTPS is not needed yet.'
              : 'Without HTTPS, everybody in the network can read passwords and files on the way.'
          },
      {
        step: 'address',
        result: this.security.passkeysAvailable ? 'good' : 'warning',
        title: 'Passkeys',
        detail: this.security.passkeysAvailable ? 'They work with this address.' : 'They need a server name and HTTPS. Codes from an app work anyway.'
      },
      {
        step: 'storage',
        result: room <= 0 ? 'bad' : room < this.config.storageLimitBytes ? 'warning' : 'good',
        title: 'Free space',
        detail: `${gb(free)} are free. Uploads stop when ${gb(this.config.reservedDiskBytes)} are left.`
      },
      {
        step: 'storage',
        result: 'warning',
        title: 'Disk encryption',
        detail: 'Files lie on the disk as they are. If somebody could take the disk, turn on the disk encryption of your NAS or system.'
      },
      (await backupWorks(this.db))
        ? { step: 'storage', result: 'good', title: 'Backup', detail: 'A daily backup works and was restored once as a test. There is no limit.' }
        : {
        step: 'storage',
        result: 'warning',
        title: 'Backup',
        detail: `At most ${gb(this.config.storageLimitBytes)} in total until a daily backup to another disk works and was restored once as a test.`
      }
    ];
  }
}
