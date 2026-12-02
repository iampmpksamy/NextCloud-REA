import crypto from 'node:crypto';
import { Body, Controller, Get, Inject, Injectable, Post, Req, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ProviderNetworkError } from '@dainas/nextcloud-provider';
import {
  CredentialsAuthRequestSchema,
  LoginFlowPollRequestSchema,
  LoginFlowStartRequestSchema,
  type LoginFlowPollResponse,
  type LoginFlowStartResponse,
  type SessionStatusResponse,
  type SessionSummary
} from '@dainas/shared-types';
import { decryptSecret, deriveKey, encryptSecret } from '../../common/crypto.util';
import {
  MetadataStoreService,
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
    sessionId: rec.sessionId,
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
    capabilities: rec.capabilities,
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt
  };
}

export function buildUserScopeKey(session: Pick<StoredSessionRecord, 'serverUrl' | 'userId'>): string {
  return `${session.serverUrl}::${session.userId}`;
}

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

  async startLoginFlow(rawBody: unknown): Promise<LoginFlowStartResponse> {
    const parsed = LoginFlowStartRequestSchema.parse(rawBody);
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
      pollToken: started.pollToken,
      allowPrivateLan: policy.allowPrivateLan,
      expiresAt
    });

    return {
      flowId,
      loginUrl: started.loginUrl,
      normalizedServerUrl: discovery.normalizedUrl,
      expiresAt
    };
  }

  async pollLoginFlow(rawBody: unknown, res: Response): Promise<LoginFlowPollResponse> {
    const parsed = LoginFlowPollRequestSchema.parse(rawBody);
    const flow = await this.store.getPendingLoginFlow(parsed.flowId);
    if (!flow || new Date(flow.expiresAt).getTime() <= Date.now()) {
      await this.store.deletePendingLoginFlow(parsed.flowId);
      return { status: 'expired' };
    }

    const policy = toProviderPolicy(this.config, flow.allowPrivateLan);
    const poll = await this.provider.pollLoginFlow(flow.pollEndpoint, flow.pollToken, policy);
    if (!poll.completed || !poll.loginName || !poll.appPassword) {
      return { status: 'pending' };
    }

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

    const sessionRecord = this.buildSessionRecord(
      discovery.normalizedUrl,
      discovery.status.productName,
      discovery.status.versionString,
      verified,
      poll.appPassword,
      policy.allowPrivateLan
    );
    await this.store.saveSession(sessionRecord);
    this.setSessionCookie(res, sessionRecord.sessionId);

    await this.store.recordDiagnostic(buildUserScopeKey(sessionRecord), {
      id: `diag_${crypto.randomUUID().slice(0, 12)}`,
      eventType: 'auth_login_flow_v2',
      targetOrigin: discovery.normalizedUrl,
      statusCode: 200,
      latencyMs: discovery.latencyMs,
      ok: true,
      summary: 'Authenticated session established via Nextcloud Login Flow v2',
      createdAt: new Date().toISOString()
    });

    const preferences = await this.store.getPreferences(buildUserScopeKey(sessionRecord));
    return {
      status: 'authenticated',
      session: toSessionSummary(sessionRecord),
      preferences
    };
  }

  async signInWithCredentials(rawBody: unknown, res: Response): Promise<SessionStatusResponse> {
    const parsed = CredentialsAuthRequestSchema.parse(rawBody);
    const policy = toProviderPolicy(this.config, parsed.allowPrivateLan);
    const discovery = await this.provider.discoverServer(parsed.serverUrl, policy);
    const authMethod = parsed.isAppPassword ? 'app_password' : 'basic';
    const verified = await this.provider.verifyCredentials(
      discovery.normalizedUrl,
      parsed.username,
      parsed.secret,
      authMethod,
      policy
    );

    const sessionRecord = this.buildSessionRecord(
      discovery.normalizedUrl,
      discovery.status.productName,
      discovery.status.versionString,
      verified,
      parsed.secret,
      policy.allowPrivateLan
    );
    await this.store.saveSession(sessionRecord);
    this.setSessionCookie(res, sessionRecord.sessionId);

    await this.store.recordDiagnostic(buildUserScopeKey(sessionRecord), {
      id: `diag_${crypto.randomUUID().slice(0, 12)}`,
      eventType: 'auth_credentials',
      targetOrigin: discovery.normalizedUrl,
      statusCode: 200,
      latencyMs: discovery.latencyMs,
      ok: true,
      summary: `Authenticated session established via ${authMethod}`,
      createdAt: new Date().toISOString()
    });

    const preferences = await this.store.getPreferences(buildUserScopeKey(sessionRecord));
    return {
      authenticated: true,
      session: toSessionSummary(sessionRecord),
      preferences
    };
  }

  async getSessionStatus(req: Request): Promise<SessionStatusResponse> {
    const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
    const sid = cookies[this.config.sessionCookieName];
    if (!sid) {
      return { authenticated: false };
    }
    const session = await this.store.getSession(sid);
    if (!session) {
      return { authenticated: false };
    }
    const preferences = await this.store.getPreferences(buildUserScopeKey(session));
    return {
      authenticated: true,
      session: toSessionSummary(session),
      preferences
    };
  }

  async logout(req: Request, res: Response): Promise<{ loggedOut: boolean; revokedUpstream: boolean; message: string }> {
    const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
    const sid = cookies[this.config.sessionCookieName];
    let revokedUpstream = false;
    let message = 'Session terminated.';

    if (sid) {
      const session = await this.store.getSession(sid);
      if (session) {
        const policy = toProviderPolicy(this.config, session.allowPrivateLan);
        const secret = this.decryptSessionSecret(session);
        const result = await this.provider.revokeSessionSecret(
          {
            serverUrl: session.serverUrl,
            userId: session.userId,
            loginName: session.loginName,
            secret,
            authMethod: session.authMethod
          },
          policy
        );
        revokedUpstream = result.revokedUpstream;
        if (result.reason) {
          message = result.reason;
        } else if (revokedUpstream) {
          message = 'Session terminated and upstream Nextcloud App Password revoked.';
        }
        await this.store.revokeSession(sid);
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

  private buildSessionRecord(
    serverUrl: string,
    serverProductName: string,
    serverVersion: string,
    verified: Awaited<ReturnType<CloudProviderInstance['verifyCredentials']>>,
    rawSecret: string,
    allowPrivateLan: boolean
  ): StoredSessionRecord {
    const now = Date.now();
    return {
      sessionId: `sid_${crypto.randomBytes(24).toString('hex')}`,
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
  }

  private setSessionCookie(res: Response, sessionId: string): void {
    res.cookie(this.config.sessionCookieName, sessionId, {
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.sessionCookieSecure,
      path: '/',
      maxAge: 12 * 60 * 60 * 1000
    });
  }
}

@ApiTags('Authentication')
@Controller('api/v1/auth')
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Post('login-flow/start')
  @ApiOperation({ summary: 'Initialize Nextcloud Login Flow v2' })
  startLoginFlow(@Body() body: unknown): Promise<LoginFlowStartResponse> {
    return this.authService.startLoginFlow(body);
  }

  @Post('login-flow/poll')
  @ApiOperation({ summary: 'Poll Login Flow v2 completion and issue HTTP-only session cookie' })
  pollLoginFlow(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response
  ): Promise<LoginFlowPollResponse> {
    return this.authService.pollLoginFlow(body, res);
  }

  @Post('credentials')
  @ApiOperation({ summary: 'Authenticate via Nextcloud App Password or Basic credential' })
  signInWithCredentials(
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Response
  ): Promise<SessionStatusResponse> {
    return this.authService.signInWithCredentials(body, res);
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
