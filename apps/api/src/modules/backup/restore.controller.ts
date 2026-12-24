import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Injectable, Post, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  ContinueRestoreSchema,
  LookForBackupsSchema,
  OpenServerSchema,
  StartRestoreSchema,
  type FoundBackup,
  type RestoredAccess,
  type RestoreProgress
} from '@dainas/shared-types';
import { hashPassword, hashToken, newToken, safeEqual } from '../../common/crypto.util';
import { BeforeSignIn } from '../../common/csrf.guard';
import { conflict, fail } from '../../common/errors';
import { RateLimit } from '../../common/rate-limit.guard';
import { ServerKey } from '../../common/server-key';
import { readCookie } from '../../common/session-credential';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database } from '../../database/database.service';
import { closedServer, openRestored, RescueError } from '../../maintenance/rescue';
import { AuthService } from '../auth/auth.controller';
import { CLOSED_SETTING } from '../auth/sessions.service';
import { KEY_SETTING, readRestoreMark, RESTORE_BROWSER_SETTING, type StoredKeys } from './backup';
import { readRecoveryKey } from './format';
import { JobsService } from './jobs.service';

const COOKIE = 'dainas_restore';

/**
 * A new, empty server takes over a backup. Whoever does it needs the setup code from the log and the
 * recovery key. Only that browser can then look at who has access and open the server.
 */
@Injectable()
export class RestoreService {
  /** Set by the application: loads database, folder and key again after they were replaced. */
  reload: () => Promise<void> = () => Promise.resolve();
  private browser: string | null = null;
  private jobId: string | null = null;
  private reloading: Promise<void> | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Database) private readonly db: Database,
    @Inject(ServerKey) private readonly key: ServerKey,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(AuthService) private readonly auth: AuthService
  ) {}

  private setCookie(res: Response): string {
    const token = newToken('rst');
    res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: this.config.sessionCookieSecure, path: '/', maxAge: 24 * 60 * 60_000 });
    return hashToken(token);
  }

  private async isClosed(): Promise<boolean> {
    // While the tables are being replaced there may be none.
    return this.db.query('SELECT 1 FROM settings WHERE key = $1', [CLOSED_SETTING]).then((r) => r.length > 0, () => false);
  }

  /** Asked every few seconds while this server is new: the page that started it may be closed. */
  async notice(): Promise<void> {
    if (this.auth.waitsForOpening || !(await this.isClosed()) || (await readRestoreMark(this.config.dataDir))) return;
    this.reloading ??= this.reload().finally(() => (this.reloading = null));
    await this.reloading;
  }

  private async mustBeNew(code: string): Promise<void> {
    if (!this.auth.setupNeeded) conflict('ALREADY_SET_UP', 'This server is already set up.');
    this.auth.checkSetupCode(code);
    if (await this.jobs.active(['restore'])) conflict('ALREADY_RUNNING', 'A restore is running already.');
  }

  async look(body: unknown): Promise<{ items: FoundBackup[] }> {
    await this.mustBeNew(LookForBackupsSchema.parse(body).code);
    const job = await this.jobs.add('list');
    for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
      const now = await this.jobs.get(job.id);
      if (now?.state === 'done') return { items: now.result!['backups'] as FoundBackup[] };
      if (now?.state === 'failed') conflict('BACKUP_NOT_READY', now.error ?? 'The backup disk could not be read.');
    }
    fail(HttpStatus.SERVICE_UNAVAILABLE, 'NO_WORKER', 'The worker does not answer. Look at: docker compose logs worker');
  }

  async start(body: unknown, res: Response): Promise<void> {
    const input = StartRestoreSchema.parse(body);
    await this.mustBeNew(input.code);
    const recoveryKey = this.typedKey(input.recoveryKey);
    const browser = this.setCookie(res);
    const job = await this.jobs.add('restore', { name: input.name, key: this.key.seal('restore-job', recoveryKey), browser });
    this.browser = browser;
    this.jobId = job.id;
  }

  private typedKey(typed: string): string {
    try {
      return readRecoveryKey(typed);
    } catch (err) {
      return fail(HttpStatus.BAD_REQUEST, 'WRONG_RECOVERY_KEY', (err as Error).message);
    }
  }

  private async mustBeThisBrowser(req: Request): Promise<void> {
    const token = readCookie(req, COOKIE);
    const [saved] = await this.db.query('SELECT value FROM settings WHERE key = $1', [RESTORE_BROWSER_SETTING]).catch(() => []);
    const wanted = saved ? String(saved['value']) : this.browser;
    if (!token || !wanted || !safeEqual(hashToken(token), wanted)) {
      fail(HttpStatus.UNAUTHORIZED, 'OTHER_BROWSER', 'Only the browser that entered setup code and recovery key can do this.');
    }
  }

  async progress(req: Request): Promise<RestoreProgress> {
    await this.mustBeThisBrowser(req);
    await this.notice();
    if (this.auth.waitsForOpening) return { state: 'restored', text: null };
    const job = this.jobId ? await this.jobs.get(this.jobId).catch(() => null) : null;
    if (job?.state === 'failed') return { state: 'failed', text: job.error };
    if (job) return { state: 'running', text: job.progress };
    // Its row went with the old tables. The mark in the data folder says how it ended.
    const mark = await readRestoreMark(this.config.dataDir);
    if (mark && !mark.failed) return { state: 'running', text: null };
    if (!mark) await this.notice();
    if (this.auth.waitsForOpening) return { state: 'restored', text: null };
    // Were the tables removed? Then make this a new, empty server again. It gets a new setup code.
    const whole = await this.db.query(`SELECT 1 FROM settings WHERE key = 'instance_id'`).then((x) => x.length > 0, () => false);
    if (!whole) await this.reload();
    return { state: 'failed', text: mark?.failed ?? 'The restore was interrupted. Start it again; what was copied is kept.' };
  }

  /** The first browser is lost: a new code from the log and the key let another one go on, and end the first. */
  async continue(body: unknown, res: Response): Promise<void> {
    const input = ContinueRestoreSchema.parse(body);
    await this.notice();
    if (!this.auth.waitsForOpening) conflict('ALREADY_SET_UP', 'This server is not waiting to be opened.');
    this.auth.checkSetupCode(input.code);
    const [r] = await this.db.query('SELECT value FROM settings WHERE key = $1', [KEY_SETTING]);
    const stored = r ? (JSON.parse(String(r['value'])) as StoredKeys).current : null;
    const right = stored ? this.key.open(`backup-key:${stored.number}`, stored.sealed) : '';
    if (!safeEqual(this.typedKey(input.recoveryKey), right)) fail(HttpStatus.FORBIDDEN, 'WRONG_RECOVERY_KEY', `This is not recovery key number ${stored?.number}.`);
    await this.db.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [
      RESTORE_BROWSER_SETTING,
      this.setCookie(res)
    ]);
  }

  async access(req: Request): Promise<RestoredAccess> {
    await this.mustBeThisBrowser(req);
    const closed = await this.db.tx((tx) => closedServer(tx));
    if (!closed) conflict('ALREADY_SET_UP', 'This server is open already.');
    const shares = await this.db.query(
      `SELECT n.name AS item, b.display_name AS by, COALESCE(u.display_name, w.name) AS "to", h.rights FROM shares h JOIN nodes n ON n.id = h.node_id JOIN users b ON b.id = h.created_by
         LEFT JOIN users u ON u.id = h.user_id LEFT JOIN spaces w ON w.id = h.space_id WHERE h.expires_at IS NULL OR h.expires_at > NOW() ORDER BY LOWER(b.display_name), LOWER(n.name) LIMIT 1000`
    );
    return { backupFrom: closed.backupFrom, shares: shares as unknown as RestoredAccess['shares'], people: closed.people.map(({ id: _id, role, ...p }) => ({ ...p, role: role as 'admin' | 'member' })) };
  }

  async open(req: Request, res: Response, body: unknown): Promise<void> {
    const input = OpenServerSchema.parse(body);
    await this.mustBeThisBrowser(req);
    const hash = await hashPassword(input.password);
    await this.db
      .tx((tx) => openRestored(tx, { administrator: input.administrator, hash, given: false, disable: input.disable, askEverybody: input.askEverybody }))
      .catch((err: unknown) => {
        if (err instanceof RescueError) conflict('NOT_POSSIBLE', err.message);
        throw err;
      });
    this.auth.opened();
    this.browser = null;
    res.clearCookie(COOKIE, { path: '/' });
  }
}

@ApiTags('Setup')
@Controller('api/v1/setup/restore')
export class RestoreController {
  constructor(@Inject(RestoreService) private readonly restore: RestoreService) {}

  @Post('look')
  @HttpCode(200)
  @BeforeSignIn()
  @RateLimit({ max: 10, windowSeconds: 60 })
  look(@Body() body: unknown): Promise<{ items: FoundBackup[] }> {
    return this.restore.look(body);
  }

  @Post()
  @HttpCode(202)
  @BeforeSignIn()
  @RateLimit({ max: 10, windowSeconds: 60 })
  async start(@Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.restore.start(body, res);
  }

  @Get()
  progress(@Req() req: Request): Promise<RestoreProgress> {
    return this.restore.progress(req);
  }

  @Post('continue')
  @HttpCode(204)
  @BeforeSignIn()
  @RateLimit({ max: 10, windowSeconds: 300 })
  async continue(@Body() body: unknown, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.restore.continue(body, res);
  }

  @Get('access')
  access(@Req() req: Request): Promise<RestoredAccess> {
    return this.restore.access(req);
  }

  @Post('open')
  @HttpCode(204)
  @BeforeSignIn()
  @RateLimit({ max: 10, windowSeconds: 60 })
  async open(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Body() body: unknown): Promise<void> {
    await this.restore.open(req, res, body);
  }
}
