import { randomUUID } from 'node:crypto';
import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Injectable, Logger, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  ConfirmSchema,
  DeviceLoginPollSchema,
  DeviceLoginStartSchema,
  LoginRequestSchema,
  NewPasswordSchema,
  SecondFactorSchema,
  SetupRequestSchema,
  type DeviceKind,
  type DeviceLoginPolled,
  type DeviceLoginStarted,
  type DeviceSummary,
  type OtherAccount,
  type PasskeyRequest,
  type SessionStatus,
  type SetupState,
  type SignInOptions
} from '@dainas/shared-types';
import { csrfTokenFor, hashPassword, hashToken, newToken, readableCode, safeEqual, verifyPassword } from '../../common/crypto.util';
import { BeforeSignIn } from '../../common/csrf.guard';
import { describeBrowser } from '../../common/device-name';
import { conflict, fail, notFound } from '../../common/errors';
import { IdPipe } from '../../common/id.pipe';
import { RateLimit } from '../../common/rate-limit.guard';
import { readCookie, readSessionCredential } from '../../common/session-credential';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database, type Queryable } from '../../database/database.service';
import { MailService } from '../mail/mail.service';
import { readRestoreMark } from '../backup/backup';
import { AuditService } from '../system/audit.service';
import { UsersService } from '../users/users.service';
import { AccountService } from './account.service';
import { type AuthenticatedRequest, RecentSignInGuard, SessionGuard } from './session.guard';
import { type CodeCheck, refuseCode, SecurityService } from './security.service';
import { type ActiveSession, CLOSED_SETTING, SessionsService } from './sessions.service';
import { TicketsService } from './tickets.service';

/** Who a request comes from, for the parts of the server that are written in Rust. */
interface SessionCheck {
  userId: string;
  kind: DeviceKind;
  sessionId: string;
  /** For the audit log */
  address: string | null;
}

const DEVICE_LOGIN_LIFETIME = "INTERVAL '10 minutes'";
/** The server decides when a session ends; the cookie only has to outlive it. */
const COOKIE_LIFETIME_MS = 400 * 24 * 60 * 60 * 1000;
const MAX_ACCOUNTS = 5;
const cleanCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

@Injectable()
export class AuthService {
  private readonly logger = new Logger('Setup');
  /** Proves that whoever sets up the server can read its log. Gone once an administrator exists. */
  private setupCode: string | null = null;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Database) private readonly db: Database,
    @Inject(UsersService) private readonly users: UsersService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(TicketsService) private readonly tickets: TicketsService,
    @Inject(SecurityService) private readonly security: SecurityService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  /** A restored server that nobody has opened yet. */
  private closed = false;

  async start(): Promise<string | null> {
    const [closed] = await this.db.query('SELECT 1 FROM settings WHERE key = $1', [CLOSED_SETTING]);
    this.closed = Boolean(closed);
    this.setupCode = null;
    if (!this.closed && (await this.users.exists())) return null;
    this.setupCode = readableCode(3);
    this.logger.log(
      this.closed
        ? `This server was restored from a backup and is not open yet. Open ${this.config.webOrigin}/setup/restore`
        : `This server has no administrator yet. Open ${this.config.webOrigin}/setup`
    );
    this.logger.log(`Setup code: ${this.setupCode}`);
    return this.setupCode;
  }

  get setupNeeded(): boolean {
    return this.setupCode !== null && !this.closed;
  }

  get waitsForOpening(): boolean {
    return this.closed;
  }

  /** The command on the server machine may have opened it meanwhile. */
  async refresh(): Promise<void> {
    if (!this.closed) return;
    const [still] = await this.db.query('SELECT 1 FROM settings WHERE key = $1', [CLOSED_SETTING]);
    if (!still) this.opened();
  }

  opened(): void {
    this.closed = false;
    this.setupCode = null;
  }

  checkSetupCode(typed: string): void {
    if (!this.setupCode || !safeEqual(hashToken(cleanCode(typed)), hashToken(cleanCode(this.setupCode)))) {
      fail(HttpStatus.FORBIDDEN, 'WRONG_SETUP_CODE', 'This is not the code from the server log.');
    }
  }

  async setup(body: unknown, req: Request, res: Response): Promise<SessionStatus> {
    const input = SetupRequestSchema.parse(body);
    if (!this.setupNeeded) conflict('ALREADY_SET_UP', 'This server is already set up.');
    this.checkSetupCode(input.code);
    const passwordHash = await hashPassword(input.password);
    const userId = await this.db.tx(async (tx) => {
      await tx.query('LOCK TABLE users IN EXCLUSIVE MODE');
      if (await this.users.exists(tx)) conflict('ALREADY_SET_UP', 'This server is already set up.');
      // The row of the job disappears for a moment while the tables are replaced; the mark in the data folder stays.
      if ((await readRestoreMark(this.config.dataDir))?.failed === null) conflict('ALREADY_RUNNING', 'A backup is being restored onto this server.');
      const restoring = await tx.query(`SELECT 1 FROM jobs WHERE kind = 'restore' AND state IN ('queued', 'running')`);
      if (restoring.rowCount) conflict('ALREADY_RUNNING', 'A backup is being restored onto this server.');
      return this.users.insert(tx, { ...input, passwordHash, role: 'admin', quotaBytes: null });
    });
    this.setupCode = null;
    await this.audit.record(userId, 'server.set_up');
    return this.openBrowserSession(userId, req, res, async () => null);
  }

  async login(body: unknown, req: Request, res: Response): Promise<SessionStatus> {
    const { username, password } = LoginRequestSchema.parse(body);
    const person = await this.users.checkPassword(username, password);
    if (!person) {
      // Only the name of an existing account: people sometimes type their password there.
      await this.audit.record(null, 'sign_in.failed', await this.users.knownName(username));
      fail(HttpStatus.UNAUTHORIZED, 'WRONG_CREDENTIALS', 'Username or password is not right.');
    }
    return this.openBrowserSession(person.id, req, res, async (tx) => {
      if (!(await this.sessions.isEnabled(tx, person.id, person.passwordHash))) this.wrongCredentials();
      if (!(await this.security.hasSecondFactor(tx, person.id))) return this.askForOwnPassword(tx, person.id);
      // Bound to this password: after a change, the first step has to be done again.
      return { authenticated: false, secondFactor: { ticket: await this.tickets.issue(tx, 'second_factor', person.id, person.passwordHash) } };
    });
  }

  private wrongCredentials(): never {
    fail(HttpStatus.UNAUTHORIZED, 'WRONG_CREDENTIALS', 'Username or password is not right.');
  }

  /** The second step after a right password: a code from the app, or a recovery code. */
  async secondFactor(body: unknown, req: Request, res: Response): Promise<SessionStatus> {
    const { ticket, code } = SecondFactorSchema.parse(body);
    const again = () => fail(HttpStatus.UNAUTHORIZED, 'SIGN_IN_AGAIN', 'This took too long. Enter your password again.');
    const first = await this.db.tx((tx) => this.tickets.peek(tx, 'second_factor', ticket));
    if (!first?.userId) return again();
    const userId = first.userId;
    let check: CodeCheck = 'ok';
    const status = await this.openBrowserSession(userId, req, res, async (tx) => {
      if (!(await this.sessions.isEnabled(tx, userId, first.data))) return again();
      check = await this.security.useCode(tx, userId, code);
      // Not an exception: that would undo the counting of the failure.
      if (check !== 'ok') return { authenticated: false };
      if (!(await this.tickets.take(tx, 'second_factor', ticket))) return again();
      return this.askForOwnPassword(tx, userId);
    });
    if ((check as CodeCheck) !== 'ok') refuseCode(check as Exclude<CodeCheck, 'ok'>);
    return status;
  }

  /** Somebody else knows a given password, so it opens no session. It only allows to choose an own one. */
  private async askForOwnPassword(tx: Queryable, userId: string): Promise<SessionStatus | null> {
    const { rows } = await tx.query('SELECT password_hash FROM users WHERE id = $1 AND password_given', [userId]);
    if (!rows[0]) return null;
    const ticket = await this.tickets.issue(tx, 'first_password', userId, String(rows[0]['password_hash']));
    return { authenticated: false, firstPassword: { ticket } };
  }

  async firstPassword(body: unknown, req: Request, res: Response): Promise<SessionStatus> {
    const { token, password } = NewPasswordSchema.parse(body);
    const again = () => fail(HttpStatus.UNAUTHORIZED, 'SIGN_IN_AGAIN', 'This took too long. Enter your password again.');
    const ticket = await this.db.tx((tx) => this.tickets.peek(tx, 'first_password', token));
    if (!ticket?.userId) return again();
    const userId = ticket.userId;
    if (await verifyPassword(password, ticket.data)) {
      fail(HttpStatus.BAD_REQUEST, 'SAME_PASSWORD', 'Choose another password than the one you were given.');
    }
    const hash = await hashPassword(password);
    return this.openBrowserSession(userId, req, res, async (tx) => ((await this.users.replaceGiven(tx, userId, ticket.data, hash)) ? null : again()));
  }

  async passkeySignIn(body: unknown, req: Request, res: Response): Promise<SessionStatus> {
    const passkey = await this.security.checkPasskey(body);
    return this.openBrowserSession(passkey.userId, req, res, async (tx) => {
      const ok = (await this.sessions.isEnabled(tx, passkey.userId)) && (await this.security.usePasskey(tx, passkey));
      if (!ok) fail(HttpStatus.FORBIDDEN, 'PASSKEY_REFUSED', 'This passkey does not open an account here.');
      return null;
    });
  }

  /** "Confirm it is you" before a risky action. Counts for ten minutes. */
  async confirm(session: ActiveSession, body: unknown): Promise<void> {
    const input = ConfirmSchema.parse(body);
    let check: CodeCheck = 'ok';
    let allowed: (tx: Queryable) => Promise<boolean>;
    if ('password' in input) {
      const person = await this.users.checkPassword(session.username, input.password);
      const wrong = () => fail(HttpStatus.FORBIDDEN, 'WRONG_PASSWORD', 'The password is not right.');
      if (!person || person.id !== session.userId) {
        await this.audit.record(session.userId, 'sign_in.failed');
        return wrong();
      }
      allowed = async (tx) => {
        if (!(await this.sessions.isEnabled(tx, session.userId, person.passwordHash))) return wrong();
        if (!(await this.security.hasSecondFactor(tx, session.userId))) return true;
        if (!input.code) fail(HttpStatus.FORBIDDEN, 'CODE_NEEDED', 'Enter the code from your authenticator app too.');
        check = await this.security.useCode(tx, session.userId, input.code);
        return check === 'ok';
      };
    } else {
      const passkey = await this.security.checkPasskey(input);
      allowed = async (tx) => {
        const ok =
          passkey.userId === session.userId &&
          (await this.sessions.isEnabled(tx, session.userId)) &&
          (await this.security.usePasskey(tx, passkey));
        return ok || fail(HttpStatus.FORBIDDEN, 'PASSKEY_REFUSED', 'This passkey does not belong to your account.');
      };
    }
    await this.db.tx(async (tx) => {
      if (await allowed(tx)) await tx.query('UPDATE sessions SET confirmed_at = NOW() WHERE id = $1', [session.sessionId]);
    });
    if (check !== 'ok') refuseCode(check);
  }

  private async openBrowserSession(
    userId: string,
    req: Request,
    res: Response,
    /** Runs in the same transaction. Returns what is answered instead of a session, or null to open one. */
    check: (tx: Queryable) => Promise<SessionStatus | null>
  ): Promise<SessionStatus> {
    const browser = describeBrowser(req.headers['user-agent']);
    const token = await this.db.tx(async (tx) => {
      const instead = await check(tx);
      if (instead) return instead;
      const browserId = await this.joinBrowser(tx, userId, req);
      await this.audit.record(userId, 'sign_in', browser, tx);
      return this.sessions.create(tx, userId, 'web', browser, browserId);
    });
    if (typeof token !== 'string') return token;
    res.cookie(this.config.sessionCookieName, token, { ...this.cookieOptions, maxAge: COOKIE_LIFETIME_MS });
    return this.describe(userId, token);
  }

  // ── Several accounts in one browser ──

  /**
   * "Add account" parks the person who is signed in now. Any other sign-in ends all accounts of the
   * browser: it could be a different person at a shared computer.
   */
  private async joinBrowser(tx: Queryable, userId: string, req: Request): Promise<string> {
    const previous = readCookie(req, this.config.sessionCookieName);
    const browser = previous ? await this.sessions.holdBrowser(tx, previous) : null;
    if (!browser) return randomUUID();
    const adding = req.headers['x-add-account'] === '1' && browser.sessions.some((s) => s.front && s.alive);
    // Signing in again replaces the older session of the same person.
    const ending = browser.sessions.filter((s) => !adding || !s.alive || s.userId === userId);
    await this.sessions.drop(tx, ending.map((s) => s.id));
    for (const s of ending) if (s.userId !== userId) await this.audit.record(s.userId, 'sign_out', undefined, tx);
    if (!adding) return randomUUID();
    if (browser.sessions.length - ending.length >= MAX_ACCOUNTS) {
      conflict('TOO_MANY_ACCOUNTS', `At most ${MAX_ACCOUNTS} accounts fit in one browser.`);
    }
    await tx.query('UPDATE sessions SET parked = TRUE WHERE browser_id = $1', [browser.browserId]);
    return browser.browserId;
  }

  async otherAccounts(req: Request): Promise<OtherAccount[]> {
    const token = readCookie(req, this.config.sessionCookieName);
    const browser = token ? await this.db.tx((tx) => this.sessions.holdBrowser(tx, token)) : null;
    return (browser?.sessions ?? [])
      .filter((s) => !s.front && s.alive)
      .map(({ userId, username, displayName }) => ({ id: userId, username, displayName }));
  }

  /** The chosen account comes to the front with a new token; the current one is parked. */
  async activate(id: string, req: Request, res: Response): Promise<SessionStatus> {
    const token = newToken('sid');
    await this.db.tx(async (tx) => {
      const browser = await this.sessions.holdBrowser(tx, readCookie(req, this.config.sessionCookieName) ?? '');
      const current = browser?.sessions.find((s) => s.front && s.alive);
      if (!browser || !current) fail(HttpStatus.UNAUTHORIZED, 'SESSION_REQUIRED', 'Sign in to continue.');
      const chosen = browser.sessions.find((s) => s.userId === id && !s.front && s.alive);
      if (!chosen) conflict('SIGN_IN_AGAIN', 'This account is not signed in any more. Add it again.');
      await tx.query('UPDATE sessions SET parked = TRUE WHERE id = $1', [current.id]);
      await tx.query('UPDATE sessions SET parked = FALSE, token_hash = $2 WHERE id = $1', [chosen.id, hashToken(token)]);
      await this.audit.record(id, 'account.switched', undefined, tx);
    });
    res.cookie(this.config.sessionCookieName, token, { ...this.cookieOptions, maxAge: COOKIE_LIFETIME_MS });
    return this.describe(id, token);
  }

  private get cookieOptions() {
    return { httpOnly: true, sameSite: 'lax' as const, secure: this.config.sessionCookieSecure, path: '/' };
  }

  private async describe(userId: string, cookieToken?: string): Promise<SessionStatus> {
    return {
      authenticated: true,
      user: await this.users.summary(userId),
      preferences: await this.users.preferences(userId),
      ...(cookieToken ? { csrfToken: csrfTokenFor(cookieToken) } : {})
    };
  }

  async status(req: Request): Promise<SessionStatus> {
    const credential = readSessionCredential(req, this.config);
    if (!credential) return { authenticated: false };
    const cookieToken = credential.source === 'cookie' ? credential.token : undefined;
    const session = await this.sessions.find(credential.token, credential.source);
    if (session) return this.describe(session.userId, cookieToken);
    return { authenticated: false, ...(cookieToken ? { csrfToken: csrfTokenFor(cookieToken) } : {}) };
  }

  /** Ends all accounts of this browser. Otherwise the next person at this computer could open the others. */
  async logout(req: Request, res: Response): Promise<void> {
    const credential = readSessionCredential(req, this.config);
    if (credential?.source === 'bearer') {
      const session = await this.sessions.find(credential.token, 'bearer');
      if (!session) return;
      await this.sessions.end(session.userId, session.sessionId);
      return this.audit.record(session.userId, 'sign_out');
    }
    if (credential) {
      await this.db.tx(async (tx) => {
        const browser = await this.sessions.holdBrowser(tx, credential.token);
        if (!browser) return;
        await this.sessions.drop(tx, browser.sessions.map((s) => s.id));
        for (const s of browser.sessions) await this.audit.record(s.userId, 'sign_out', undefined, tx);
      });
    }
    res.clearCookie(this.config.sessionCookieName, this.cookieOptions);
  }

  // ── Devices: the app shows a code, the person approves it in a signed-in browser ──

  async startDeviceLogin(body: unknown): Promise<DeviceLoginStarted> {
    const { kind, name } = DeviceLoginStartSchema.parse(body);
    const pollToken = newToken('poll');
    const userCode = readableCode(2);
    const [r] = await this.db.query(
      `INSERT INTO device_logins (poll_hash, user_code, kind, name, expires_at)
       VALUES ($1, $2, $3, $4, NOW() + ${DEVICE_LOGIN_LIFETIME}) RETURNING expires_at`,
      [hashToken(pollToken), cleanCode(userCode), kind, name]
    );
    return {
      pollToken,
      userCode,
      approveUrl: `${this.config.webOrigin}/link?code=${userCode}`,
      expiresAt: (r!['expires_at'] as Date).toISOString(),
      pollIntervalSeconds: 3
    };
  }

  async pollDeviceLogin(body: unknown): Promise<DeviceLoginPolled> {
    const hash = hashToken(DeviceLoginPollSchema.parse(body).pollToken);
    const result = await this.db.tx(async (tx) => {
      // A code disappears with the browser that approved it, so revoking an intruder's session also stops its codes.
      const found = await tx.query('SELECT approved_by, refused FROM device_logins WHERE poll_hash = $1 AND expires_at > NOW()', [hash]);
      if (!found.rows[0]) return 'expired' as const;
      if (found.rows[0]['refused']) {
        await tx.query('DELETE FROM device_logins WHERE poll_hash = $1', [hash]);
        return 'refused' as const;
      }
      if (!found.rows[0]['approved_by']) return 'pending' as const;
      const userId = String(found.rows[0]['approved_by']);
      const enabled = await this.sessions.isEnabled(tx, userId);
      const { rows } = await tx.query('DELETE FROM device_logins WHERE poll_hash = $1 RETURNING kind, name', [hash]);
      const login = rows[0]; // Gone if another poll or a password change was faster
      if (!login || !enabled) return 'expired' as const;
      const name = String(login['name']);
      return { userId, name, token: await this.sessions.create(tx, userId, login['kind'] as DeviceKind, name) };
    });
    if (typeof result === 'string') return { status: result };
    await this.audit.record(result.userId, 'device.connected', result.name);
    return { status: 'approved', deviceToken: result.token, user: await this.users.summary(result.userId) };
  }

  async describeDeviceLogin(code: string): Promise<{ kind: DeviceKind; name: string }> {
    const [r] = await this.db.query(
      'SELECT kind, name FROM device_logins WHERE user_code = $1 AND approved_by IS NULL AND NOT refused AND expires_at > NOW()',
      [cleanCode(code)]
    );
    return (r as { kind: DeviceKind; name: string } | undefined) ?? notFound('This code is not valid or has expired.');
  }

  async approveDeviceLogin(session: ActiveSession, code: string): Promise<void> {
    await this.db.tx(async (tx) => {
      await this.sessions.isEnabled(tx, session.userId);
      const alive = await tx.query('SELECT 1 FROM sessions WHERE id = $1 FOR KEY SHARE', [session.sessionId]);
      if (!alive.rowCount) fail(HttpStatus.UNAUTHORIZED, 'SESSION_REQUIRED', 'Sign in to continue.');
      const { rowCount } = await tx.query(
        'UPDATE device_logins SET approved_by = $2, approved_in = $3 WHERE user_code = $1 AND approved_by IS NULL AND NOT refused AND expires_at > NOW()',
        [cleanCode(code), session.userId, session.sessionId]
      );
      if (!rowCount) notFound('This code is not valid or has expired.');
    });
  }

  /** "This was not me": the code stops working, and the app is told so. */
  async refuseDeviceLogin(userId: string, code: string): Promise<void> {
    const rows = await this.db.query('UPDATE device_logins SET refused = TRUE WHERE user_code = $1 AND approved_by IS NULL AND NOT refused RETURNING name', [
      cleanCode(code)
    ]);
    if (!rows.length) notFound('This code is not valid or has expired.');
    await this.audit.record(userId, 'device.refused', String(rows[0]!['name']));
  }
}

@ApiTags('Sign-in')
@Controller('api/v1')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(SecurityService) private readonly security: SecurityService,
    @Inject(AccountService) private readonly account: AccountService,
    @Inject(MailService) private readonly mail: MailService
  ) {}

  @Get('setup')
  async setupState(): Promise<SetupState> {
    await this.auth.refresh();
    return { needed: this.auth.setupNeeded, restored: this.auth.waitsForOpening };
  }

  @Post('setup')
  @BeforeSignIn()
  @RateLimit({ max: 10, windowSeconds: 60 })
  setup(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SessionStatus> {
    return this.auth.setup(body, req, res);
  }

  @Post('auth/login')
  @HttpCode(200)
  @BeforeSignIn()
  @RateLimit({ max: 10, windowSeconds: 300, sharedBy: { fields: ['username'], max: 20 } })
  login(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SessionStatus> {
    return this.auth.login(body, req, res);
  }

  @Post('auth/second-factor')
  @HttpCode(200)
  @BeforeSignIn()
  @RateLimit({ max: 20, windowSeconds: 300 })
  secondFactor(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SessionStatus> {
    return this.auth.secondFactor(body, req, res);
  }

  @Post('auth/first-password')
  @HttpCode(200)
  @BeforeSignIn()
  @RateLimit({ max: 10, windowSeconds: 300 })
  firstPassword(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SessionStatus> {
    return this.auth.firstPassword(body, req, res);
  }

  @Get('accounts')
  @UseGuards(SessionGuard)
  async accounts(@Req() req: AuthenticatedRequest): Promise<{ items: OtherAccount[] }> {
    return { items: req.auth!.kind === 'web' ? await this.auth.otherAccounts(req) : [] };
  }

  @Post('accounts/:id/activate')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  activate(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Res({ passthrough: true }) res: Response): Promise<SessionStatus> {
    if (req.auth!.kind !== 'web') fail(HttpStatus.FORBIDDEN, 'BROWSER_ONLY', 'Do this in the browser.');
    return this.auth.activate(id, req, res);
  }

  @Get('auth/options')
  async options(): Promise<SignInOptions> {
    return { passkeys: this.security.passkeysAvailable, passwordMail: await this.mail.isReady() };
  }

  /** For signing in and for confirming. */
  @Post('auth/passkey/start')
  @HttpCode(200)
  @BeforeSignIn()
  @RateLimit({ max: 30, windowSeconds: 300 })
  startPasskey(): Promise<PasskeyRequest> {
    return this.security.askForPasskey();
  }

  @Post('auth/passkey/finish')
  @HttpCode(200)
  @BeforeSignIn()
  @RateLimit({ max: 30, windowSeconds: 300 })
  finishPasskey(@Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<SessionStatus> {
    return this.auth.passkeySignIn(body, req, res);
  }

  @Post('auth/confirm')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  @RateLimit({ max: 10, windowSeconds: 300, perSession: true })
  async confirm(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<void> {
    if (req.auth!.kind !== 'web') fail(HttpStatus.FORBIDDEN, 'BROWSER_ONLY', 'Do this in the browser.');
    await this.auth.confirm(req.auth!, body);
  }

  @Post('auth/password-reset')
  @HttpCode(202)
  @BeforeSignIn()
  @RateLimit({ max: 10, windowSeconds: 3600 })
  async forgotten(@Body() body: unknown): Promise<void> {
    await this.account.requestReset(body);
  }

  @Post('auth/password-reset/complete')
  @HttpCode(204)
  @BeforeSignIn()
  @RateLimit({ max: 10, windowSeconds: 300 })
  async newPassword(@Body() body: unknown): Promise<void> {
    await this.account.completeReset(body);
  }

  @Get('auth/session')
  session(@Req() req: Request): Promise<SessionStatus> {
    return this.auth.status(req);
  }

  /**
   * For the parts of the server that are written in Rust (ADR-027): they pass the headers of a request on, and
   * everything that protects a request here protects theirs too. A write is asked about with POST.
   */
  @Get('auth/check')
  @UseGuards(SessionGuard)
  check(@Req() req: AuthenticatedRequest): SessionCheck {
    const { userId, kind, sessionId } = req.auth!;
    return { userId, kind, sessionId, address: req.ip ?? null };
  }

  @Post('auth/check')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  checkWrite(@Req() req: AuthenticatedRequest): SessionCheck {
    return this.check(req);
  }

  @Post('auth/logout')
  @HttpCode(204)
  logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    return this.auth.logout(req, res);
  }
}

@ApiTags('Devices')
@Controller('api/v1/devices')
export class DevicesController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(Database) private readonly db: Database
  ) {}

  @Post('login')
  @BeforeSignIn()
  @RateLimit({ max: 10, windowSeconds: 60 })
  start(@Body() body: unknown): Promise<DeviceLoginStarted> {
    return this.auth.startDeviceLogin(body);
  }

  @Post('login/poll')
  @HttpCode(200)
  @BeforeSignIn()
  @RateLimit({ max: 60, windowSeconds: 60 })
  poll(@Body() body: unknown): Promise<DeviceLoginPolled> {
    return this.auth.pollDeviceLogin(body);
  }

  @Get('login/:code')
  @UseGuards(SessionGuard)
  @RateLimit({ max: 20, windowSeconds: 60 })
  describe(@Param('code') code: string): Promise<{ kind: DeviceKind; name: string }> {
    return this.auth.describeDeviceLogin(code);
  }

  @Post('login/:code/approve')
  @HttpCode(204)
  @UseGuards(SessionGuard, RecentSignInGuard)
  @RateLimit({ max: 20, windowSeconds: 60 })
  async approve(@Req() req: AuthenticatedRequest, @Param('code') code: string): Promise<void> {
    await this.auth.approveDeviceLogin(req.auth!, code);
  }

  @Delete('login/:code')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  @RateLimit({ max: 20, windowSeconds: 60 })
  async refuse(@Req() req: AuthenticatedRequest, @Param('code') code: string): Promise<void> {
    if (req.auth!.kind !== 'web') fail(HttpStatus.FORBIDDEN, 'BROWSER_ONLY', 'Approve devices in the browser.');
    await this.auth.refuseDeviceLogin(req.auth!.userId, code);
  }

  @Get()
  @UseGuards(SessionGuard)
  async list(@Req() req: AuthenticatedRequest): Promise<{ items: DeviceSummary[] }> {
    return { items: await this.sessions.list(req.auth!) };
  }

  @Post('revoke-others')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async revokeOthers(@Req() req: AuthenticatedRequest): Promise<void> {
    await this.db.tx((tx) => this.sessions.endOthers(tx, req.auth!.userId, req.auth!.sessionId));
    await this.audit.record(req.auth!.userId, 'device.revoked', 'all others');
  }

  @Delete(':id')
  @HttpCode(204)
  @UseGuards(SessionGuard)
  async revoke(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<void> {
    const name = await this.sessions.end(req.auth!.userId, id);
    if (name === undefined) notFound('This device is not signed in.');
    await this.audit.record(req.auth!.userId, 'device.revoked', name);
  }
}
