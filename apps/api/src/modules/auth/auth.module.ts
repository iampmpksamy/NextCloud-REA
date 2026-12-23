import crypto from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  NotFoundException,
  Get,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  Post,
  Req,
  Res
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ProviderNetworkError } from '@dainas/nextcloud-provider';
import {
  CredentialsAuthRequestSchema,
  LoginFlowPollRequestSchema,
  DeviceLoginStartRequestSchema,
  LoginFlowStartRequestSchema,
  type AccountSummary,
  type DeviceKind,
  type DeviceLoginPollResponse,
  type DeviceSummary,
  type LoginFlowPollResponse,
  type LoginFlowStartRequest,
  type LoginFlowStartResponse,
  type RevocationResult,
  type SessionStatusResponse,
  type SessionSummary
} from '@dainas/shared-types';
import { csrfTokenFor, decryptSecret, deriveKey, encryptSecret } from '../../common/crypto.util';
import { BeforeSignIn } from '../../common/csrf.guard';
import { describeBrowser } from '../../common/device-name';
import { RateLimit } from '../../common/rate-limit.guard';
import { readCookie, readSessionCredential } from '../../common/session-credential';
import {
  DEVICE_LIFETIME_MS,
  hashSessionToken,
  MetadataStoreService,
  type PendingRevocation,
  type StoredSessionRecord
} from '../../database/metadata-store.service';
import {
  API_RUNTIME_CONFIG,
  CLOUD_STORAGE_PROVIDER,
  toProviderPolicy,
  type ApiRuntimeConfig,
  type CloudProviderInstance
} from '../../providers/runtime-config';

function toSessionSummary(rec: StoredSessionRecord): SessionSummary {
  return {
    serverUrl: rec.serverUrl,
    serverProductName: rec.serverProductName,
    serverVersion: rec.serverVersion,
    userId: rec.userId,
    loginName: rec.loginName,
    displayName: rec.displayName,
    email: rec.email,
    quotaUsedBytes: rec.quotaUsedBytes,
    quotaTotalBytes: rec.quotaTotalBytes,
    authMethod: rec.authMethod,
    allowPrivateLan: rec.allowPrivateLan,
    capabilities: rec.capabilities,
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt
  };
}

export function buildUserScopeKey(session: Pick<StoredSessionRecord, 'serverUrl' | 'userId'>): string {
  return `${session.serverUrl}::${session.userId}`;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const newSessionToken = () => `sid_${crypto.randomBytes(32).toString('hex')}`;

/** About 34 hours with the store's doubling delay. */
const MAX_REVOCATION_ATTEMPTS = 11;
const CLEANUP_INTERVAL_MS = 60_000;

@Injectable()
export class AuthService {
  private readonly encryptionKey: Buffer;

  constructor(
    @Inject(CLOUD_STORAGE_PROVIDER) private readonly provider: CloudProviderInstance,
    @Inject(API_RUNTIME_CONFIG) private readonly config: ApiRuntimeConfig,
    @Inject(MetadataStoreService) private readonly store: MetadataStoreService
  ) {
    this.encryptionKey = deriveKey(config.sessionEncryptionKey);
  }

  decryptSessionSecret(session: StoredSessionRecord): string {
    return decryptSecret(session.encryptedSecret, this.encryptionKey);
  }

  startLoginFlow(rawBody: unknown): Promise<LoginFlowStartResponse> {
    return this.beginFlow(LoginFlowStartRequestSchema.parse(rawBody));
  }

  startDeviceLogin(rawBody: unknown): Promise<LoginFlowStartResponse> {
    const parsed = DeviceLoginStartRequestSchema.parse(rawBody);
    return this.beginFlow(parsed, { deviceKind: parsed.deviceKind, deviceName: parsed.deviceName });
  }

  private async beginFlow(
    parsed: LoginFlowStartRequest,
    device: { deviceKind?: DeviceKind; deviceName?: string } = {}
  ): Promise<LoginFlowStartResponse> {
    const policy = toProviderPolicy(this.config, parsed.allowPrivateLan);
    const discovery = await this.provider.discoverServer(parsed.serverUrl, policy);
    const started = await this.provider.startLoginFlow(discovery.normalizedUrl, policy);

    const flowId = `flow_${crypto.randomUUID()}`;
    const expiresAt = new Date(Date.now() + 15 * 60_000).toISOString();

    await this.store.savePendingLoginFlow({
      flowId,
      serverUrl: discovery.normalizedUrl,
      loginUrl: started.loginUrl,
      pollEndpoint: started.pollEndpoint,
      encryptedPollToken: encryptSecret(started.pollToken, this.encryptionKey),
      allowPrivateLan: policy.allowPrivateLan,
      expiresAt,
      ...device
    });

    return {
      flowId,
      loginUrl: started.loginUrl,
      normalizedServerUrl: discovery.normalizedUrl,
      expiresAt
    };
  }

  /** Null while the person has not approved yet. */
  private async completeFlow(rawBody: unknown, forDevice: boolean) {
    const parsed = LoginFlowPollRequestSchema.parse(rawBody);
    const flow = await this.store.getPendingLoginFlow(parsed.flowId);
    if (!flow || Boolean(flow.deviceKind) !== forDevice) return 'expired' as const;
    if (new Date(flow.expiresAt).getTime() <= Date.now()) {
      await this.store.deletePendingLoginFlow(parsed.flowId);
      return 'expired' as const;
    }

    const policy = toProviderPolicy(this.config, flow.allowPrivateLan);
    const poll = await this.provider.pollLoginFlow(
      flow.pollEndpoint,
      decryptSecret(flow.encryptedPollToken, this.encryptionKey),
      policy
    );
    if (!poll.completed || !poll.loginName || !poll.appPassword) return 'pending' as const;

    await this.store.deletePendingLoginFlow(parsed.flowId);

    // Prevent malicious poll responses from redirecting the newly minted App Password to another origin
    if (poll.serverUrl) {
      const expectedOrigin = new URL(flow.serverUrl).origin;
      let returnedOrigin: string;
      try {
        returnedOrigin = new URL(poll.serverUrl).origin;
      } catch {
        throw new ProviderNetworkError('SSRF_BLOCKED', 'Invalid server URL returned by Login Flow v2.', 403);
      }
      if (returnedOrigin !== expectedOrigin) {
        throw new ProviderNetworkError(
          'SSRF_BLOCKED',
          'Login Flow v2 returned a cross-origin server URL that does not match the initiated server.',
          403
        );
      }
    }

    const discovery = await this.provider.discoverServer(flow.serverUrl, policy);
    const verified = await this.provider.verifyCredentials(
      discovery.normalizedUrl,
      poll.loginName,
      poll.appPassword,
      'login_flow_v2',
      policy
    );

    const built = this.buildSession(
      discovery.normalizedUrl,
      discovery.status.productName,
      discovery.status.versionString,
      verified,
      poll.appPassword,
      policy.allowPrivateLan
    );
    return { ...built, flow, appPassword: poll.appPassword, latencyMs: discovery.latencyMs };
  }

  async pollLoginFlow(rawBody: unknown, req: Request, res: Response): Promise<LoginFlowPollResponse> {
    const done = await this.completeFlow(rawBody, false);
    if (typeof done === 'string') return { status: done };
    const status = await this.openBrowserSession(done, req, res, done.latencyMs);
    return {
      status: 'authenticated',
      session: status.session,
      csrfToken: status.csrfToken,
      preferences: status.preferences
    };
  }

  async pollDeviceLogin(rawBody: unknown): Promise<DeviceLoginPollResponse> {
    const done = await this.completeFlow(rawBody, true);
    if (typeof done === 'string') return { status: done };
    const { sessionRecord, flow } = done;
    const token = `dev_${crypto.randomBytes(32).toString('hex')}`;
    sessionRecord.sessionHash = hashSessionToken(token);
    sessionRecord.deviceKind = flow.deviceKind!;
    sessionRecord.deviceName = flow.deviceName!;
    sessionRecord.expiresAt = new Date(Date.now() + DEVICE_LIFETIME_MS).toISOString();
    await this.store.saveSession(sessionRecord);
    await this.recordSignIn(sessionRecord, `Device signed in: ${sessionRecord.deviceName}`, done.latencyMs);
    const syncsDirectly = ['windows', 'linux', 'macos'].includes(sessionRecord.deviceKind);
    return {
      status: 'authenticated',
      session: toSessionSummary(sessionRecord),
      deviceToken: token,
      ...(syncsDirectly
        ? {
            upstream: {
              serverUrl: sessionRecord.serverUrl,
              loginName: sessionRecord.loginName,
              appPassword: done.appPassword
            }
          }
        : {})
    };
  }

  /** Saves the session, sets the cookies and replaces an older session of the same account in this browser. */
  private async openBrowserSession(
    { token, sessionRecord }: { token: string; sessionRecord: StoredSessionRecord },
    req: Request,
    res: Response,
    latencyMs: number
  ): Promise<SessionStatusResponse> {
    const known = readCookie(req, this.browserCookieName);
    const browserToken = known && /^brw_[0-9a-f]{64}$/.test(known) ? known : `brw_${crypto.randomBytes(32).toString('hex')}`;
    sessionRecord.browserHash = hashSessionToken(browserToken);
    sessionRecord.deviceName = describeBrowser(req.headers['user-agent']);

    const older = (await this.store.listBrowserSessions(sessionRecord.browserHash)).filter(
      ({ session }) => buildUserScopeKey(session) === buildUserScopeKey(sessionRecord)
    );
    await this.store.saveSession(sessionRecord);
    for (const { session, live } of older) {
      await this.store.detachFromBrowser(session.sessionHash);
      if (!live) continue;
      await this.store.endSession(session.sessionHash); // The cleanup job revokes its app password.
    }

    this.setSessionCookie(res, token);
    this.setBrowserCookie(res, browserToken);
    await this.recordSignIn(sessionRecord, `Signed in with ${sessionRecord.deviceName}`, latencyMs);
    return this.describeSession(sessionRecord, token);
  }

  private async describeSession(session: StoredSessionRecord, cookieToken?: string): Promise<SessionStatusResponse> {
    return {
      authenticated: true,
      session: toSessionSummary(session),
      ...(cookieToken ? { csrfToken: csrfTokenFor(cookieToken, this.encryptionKey) } : {}),
      preferences: await this.store.getPreferences(buildUserScopeKey(session))
    };
  }

  private recordSignIn(session: StoredSessionRecord, summary: string, latencyMs: number): Promise<void> {
    return this.store.recordDiagnostic(buildUserScopeKey(session), {
      id: `diag_${crypto.randomUUID().slice(0, 12)}`,
      eventType: session.authMethod === 'login_flow_v2' ? 'auth_login_flow_v2' : 'auth_credentials',
      targetOrigin: session.serverUrl,
      statusCode: 200,
      latencyMs,
      ok: true,
      summary,
      createdAt: new Date().toISOString()
    });
  }

  async signInWithCredentials(rawBody: unknown, req: Request, res: Response): Promise<SessionStatusResponse> {
    const parsed = CredentialsAuthRequestSchema.parse(rawBody);
    const policy = toProviderPolicy(this.config, parsed.allowPrivateLan);
    const discovery = await this.provider.discoverServer(parsed.serverUrl, policy);
    const verified = await this.provider.verifyCredentials(
      discovery.normalizedUrl,
      parsed.username,
      parsed.secret,
      'app_password',
      policy
    );

    const built = this.buildSession(
      discovery.normalizedUrl,
      discovery.status.productName,
      discovery.status.versionString,
      verified,
      parsed.secret,
      policy.allowPrivateLan
    );
    return this.openBrowserSession(built, req, res, discovery.latencyMs);
  }

  async getSessionStatus(req: Request): Promise<SessionStatusResponse> {
    const credential = readSessionCredential(req, this.config);
    if (!credential) return { authenticated: false };
    const cookieToken = credential.source === 'cookie' ? credential.token : undefined;
    const session = await this.store.getSession(credential.token, credential.source);
    if (!session) {
      // The cookie is still sent, so the page still needs its token, for example to switch account.
      return {
        authenticated: false,
        ...(cookieToken ? { csrfToken: csrfTokenFor(cookieToken, this.encryptionKey) } : {})
      };
    }
    return this.describeSession(session, cookieToken);
  }

  private browserHash(req: Request): string | null {
    const token = readCookie(req, this.browserCookieName);
    return token ? hashSessionToken(token) : null;
  }

  async listAccounts(req: Request): Promise<AccountSummary[]> {
    const browserHash = this.browserHash(req);
    if (!browserHash) return [];
    const activeToken = readCookie(req, this.config.sessionCookieName);
    const activeHash = activeToken ? hashSessionToken(activeToken) : null;
    return (await this.store.listBrowserSessions(browserHash))
      .map(({ session, live }): AccountSummary => ({
        id: session.id,
        displayName: session.displayName,
        loginName: session.loginName,
        serverUrl: session.serverUrl,
        current: live && session.sessionHash === activeHash,
        state: live ? 'ready' : 'sign_in_again'
      }))
      .sort((a, b) => a.serverUrl.localeCompare(b.serverUrl) || a.loginName.localeCompare(b.loginName));
  }

  async activateAccount(id: string, req: Request, res: Response): Promise<SessionStatusResponse> {
    const browserHash = this.browserHash(req);
    const token = newSessionToken();
    const session =
      browserHash && UUID.test(id) ? await this.store.rotateSessionToken(id, browserHash, token) : undefined;
    if (!session) {
      throw new NotFoundException({
        code: 'ACCOUNT_NOT_AVAILABLE',
        message: 'This account is not signed in on this browser. Sign in again.'
      });
    }
    this.setSessionCookie(res, token);
    return this.describeSession(session, token);
  }

  async listDevices(current: StoredSessionRecord): Promise<DeviceSummary[]> {
    return (await this.store.listAccountSessions(current))
      .filter(({ live, revocationPending }) => live || revocationPending)
      .map(({ session, live }): DeviceSummary => ({
        id: session.id,
        kind: session.deviceKind,
        name: session.deviceName,
        current: session.id === current.id,
        authMethod: session.authMethod,
        createdAt: session.createdAt,
        lastSeenAt: session.lastSeenAt,
        state: live ? 'active' : 'revoking'
      }));
  }

  /** Ends one device of this account, or every other one. */
  async revokeDevices(current: StoredSessionRecord, id?: string): Promise<RevocationResult> {
    if (id === current.id) {
      throw new BadRequestException({ code: 'CURRENT_DEVICE', message: 'Use Sign out to end this session.' });
    }
    const targets = (await this.store.listAccountSessions(current)).filter(
      ({ session, live }) => live && (id === undefined ? session.id !== current.id : session.id === id)
    );
    if (id !== undefined && targets.length === 0) {
      throw new NotFoundException({ code: 'DEVICE_NOT_FOUND', message: 'This device is not signed in.' });
    }
    // Access ends everywhere first; asking the server can take a while.
    for (const { session } of targets) await this.store.endSession(session.sessionHash);
    const result: RevocationResult = { revoked: 0, pending: 0 };
    await Promise.all(
      targets.map(async ({ session }) => {
        if ((await this.finishUpstream(session)).retryable) result.pending += 1;
        else result.revoked += 1;
      })
    );
    return result;
  }

  /** Revokes the app password of an ended session and erases it, unless the server must be asked again. */
  private async finishUpstream(session: StoredSessionRecord) {
    const result = (await this.isSecretInUse(session))
      ? {
          revokedUpstream: false,
          retryable: false,
          reason: 'Signed out here. The app password stays valid, because another session of yours uses it.'
        }
      : await this.revokeUpstream(session);
    if (!result.retryable) await this.store.eraseSessionSecret(session.sessionHash);
    return result;
  }

  async logout(req: Request, res: Response): Promise<{ loggedOut: boolean; revokedUpstream: boolean; message: string }> {
    const credential = readSessionCredential(req, this.config);
    let revokedUpstream = false;
    let message = 'Session terminated.';

    const session = credential && (await this.store.getSession(credential.token, credential.source));
    if (session) {
      // Local access ends first, so a slow or unreachable server cannot keep the session alive.
      await this.store.endSession(session.sessionHash);
      await this.store.detachFromBrowser(session.sessionHash);
      const result = await this.finishUpstream(session);
      revokedUpstream = result.revokedUpstream;
      if (result.retryable) {
        message =
          'Signed out here. Your server could not be reached to revoke the app password; this will be retried automatically.';
      } else {
        message = revokedUpstream
          ? 'Session terminated and upstream Nextcloud App Password revoked.'
          : (result.reason ?? message);
      }
    }

    res.clearCookie(this.config.sessionCookieName, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.sessionCookieSecure,
      path: '/'
    });

    return { loggedOut: true, revokedUpstream, message };
  }

  /** The same app password may have been typed on two browsers. Revoking it would end both. */
  private async isSecretInUse(ended: StoredSessionRecord): Promise<boolean> {
    const others = (await this.store.listAccountSessions(ended)).filter(
      ({ session, live }) => live && session.id !== ended.id
    );
    try {
      const secret = this.decryptSessionSecret(ended);
      return others.some(({ session }) => this.decryptSessionSecret(session) === secret);
    } catch {
      return false;
    }
  }

  private async revokeUpstream(
    session: StoredSessionRecord
  ): Promise<{ revokedUpstream: boolean; retryable: boolean; reason?: string }> {
    let secret: string;
    try {
      secret = this.decryptSessionSecret(session);
    } catch {
      return {
        revokedUpstream: false,
        retryable: false,
        reason: 'The stored app password could not be read. Remove it in your Nextcloud security settings.'
      };
    }
    try {
      return await this.provider.revokeSessionSecret(
        {
          serverUrl: session.serverUrl,
          userId: session.userId,
          loginName: session.loginName,
          secret,
          authMethod: session.authMethod
        },
        toProviderPolicy(this.config, session.allowPrivateLan)
      );
    } catch {
      return { revokedUpstream: false, retryable: true };
    }
  }

  /** Second and later attempts for sessions that ended or ran out while the server was unreachable. */
  async finishRevocation({ session, attempts }: PendingRevocation): Promise<void> {
    const result = await this.finishUpstream(session);
    if (result.retryable) {
      if (attempts < MAX_REVOCATION_ATTEMPTS) return;
      await this.store.eraseSessionSecret(session.sessionHash);
    }
    await this.store.recordDiagnostic(buildUserScopeKey(session), {
      id: `diag_${crypto.randomUUID().slice(0, 12)}`,
      eventType: 'session_revocation',
      targetOrigin: session.serverUrl,
      statusCode: null,
      latencyMs: 0,
      ok: result.revokedUpstream,
      summary: result.revokedUpstream
        ? 'App password of an ended session revoked upstream'
        : 'App password of an ended session was not revoked upstream; remove it in the Nextcloud security settings',
      createdAt: new Date().toISOString()
    });
  }

  private buildSession(
    serverUrl: string,
    serverProductName: string,
    serverVersion: string,
    verified: Awaited<ReturnType<CloudProviderInstance['verifyCredentials']>>,
    rawSecret: string,
    allowPrivateLan: boolean
  ): { token: string; sessionRecord: StoredSessionRecord } {
    const now = Date.now();
    const token = newSessionToken();
    const sessionRecord: StoredSessionRecord = {
      id: crypto.randomUUID(),
      sessionHash: hashSessionToken(token),
      deviceKind: 'web',
      deviceName: 'Browser',
      browserHash: null,
      lastSeenAt: new Date(now).toISOString(),
      serverUrl,
      serverProductName,
      serverVersion,
      userId: verified.userId,
      loginName: verified.loginName,
      displayName: verified.displayName,
      email: verified.email,
      quotaUsedBytes: verified.quotaUsedBytes,
      quotaTotalBytes: verified.quotaTotalBytes,
      authMethod: verified.authMethod,
      encryptedSecret: encryptSecret(rawSecret, this.encryptionKey),
      capabilities: verified.capabilities,
      allowPrivateLan,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + 12 * 60 * 60_000).toISOString()
    };
    return { token, sessionRecord };
  }

  private get browserCookieName(): string {
    return `${this.config.sessionCookieName}_browser`;
  }

  /** Remembers which accounts belong to this browser, a little longer than the sessions themselves. */
  private setBrowserCookie(res: Response, browserToken: string): void {
    res.cookie(this.browserCookieName, browserToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.sessionCookieSecure,
      path: '/',
      maxAge: 30 * 24 * 60 * 60 * 1000
    });
  }

  private setSessionCookie(res: Response, token: string): void {
    res.cookie(this.config.sessionCookieName, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.sessionCookieSecure,
      path: '/',
      maxAge: 12 * 60 * 60 * 1000
    });
  }
}

/** Revokes app passwords of ended sessions, erases their secrets and removes expired rows. */
@Injectable()
export class SessionCleanupService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(SessionCleanupService.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(MetadataStoreService) private readonly store: MetadataStoreService
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.run(), CLEANUP_INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const pending of await this.store.claimPendingRevocations()) {
        await this.auth.finishRevocation(pending);
      }
      await this.store.purgeExpired();
    } catch {
      this.logger.warn('Session cleanup skipped: the metadata store is unavailable.');
    } finally {
      this.running = false;
    }
  }
}

@ApiTags('Authentication')
@Controller('api/v1/auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Post('login-flow/start')
  @BeforeSignIn()
  @RateLimit({ max: 10, windowSeconds: 60 })
  @ApiOperation({ summary: 'Initialize Nextcloud Login Flow v2' })
  startLoginFlow(@Body() body: unknown): Promise<LoginFlowStartResponse> {
    return this.authService.startLoginFlow(body);
  }

  @Post('login-flow/poll')
  @BeforeSignIn()
  @RateLimit({ max: 60, windowSeconds: 60 })
  @ApiOperation({ summary: 'Poll Login Flow v2 completion and issue HTTP-only session cookie' })
  pollLoginFlow(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ): Promise<LoginFlowPollResponse> {
    return this.authService.pollLoginFlow(body, req, res);
  }

  @Post('credentials')
  @BeforeSignIn()
  @RateLimit({
    max: 10,
    windowSeconds: 300,
    sharedBy: { fields: ['serverUrl', 'username'], max: 20 }
  })
  @ApiOperation({ summary: 'Authenticate with a Nextcloud app password' })
  signInWithCredentials(
    @Body() body: unknown,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ): Promise<SessionStatusResponse> {
    return this.authService.signInWithCredentials(body, req, res);
  }

  @Get('session')
  @ApiOperation({ summary: 'Inspect active session status from HTTP-only cookie' })
  getSession(@Req() req: Request): Promise<SessionStatusResponse> {
    return this.authService.getSessionStatus(req);
  }

  @Post('logout')
  @ApiOperation({ summary: 'Terminate local session and revoke Nextcloud app password where supported' })
  logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ): Promise<{ loggedOut: boolean; revokedUpstream: boolean; message: string }> {
    return this.authService.logout(req, res);
  }
}
