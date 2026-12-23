import crypto from 'node:crypto';
import { Body, Controller, Get, Inject, Injectable, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import {
  ServerDiscoverRequestSchema,
  type DiagnosticsResponse,
  type ServerDiscoverResponse
} from '@dainas/shared-types';
import { BeforeSignIn } from '../../common/csrf.guard';
import { RateLimit } from '../../common/rate-limit.guard';
import { readSessionCredential } from '../../common/session-credential';
import { MetadataStoreService } from '../../database/metadata-store.service';
import {
  API_RUNTIME_CONFIG,
  CLOUD_STORAGE_PROVIDER,
  toProviderPolicy,
  type ApiRuntimeConfig,
  type CloudProviderInstance
} from '../../providers/runtime-config';
import { buildUserScopeKey } from '../auth/auth.module';

@Injectable()
export class DiscoveryService {
  constructor(
    @Inject(CLOUD_STORAGE_PROVIDER) private readonly provider: CloudProviderInstance,
    @Inject(API_RUNTIME_CONFIG) private readonly config: ApiRuntimeConfig,
    @Inject(MetadataStoreService) private readonly store: MetadataStoreService
  ) {}

  async discover(rawBody: unknown, req?: Request): Promise<ServerDiscoverResponse> {
    const parsed = ServerDiscoverRequestSchema.parse(rawBody);
    const policy = toProviderPolicy(this.config, parsed.allowPrivateLan);
    const started = Date.now();
    const userScopeKey = await this.resolveOptionalScopeKey(req);

    try {
      const result = await this.provider.discoverServer(parsed.serverUrl, policy);
      await this.store.upsertServerConnection(
        result.normalizedUrl,
        result.status.productName,
        result.status.versionString,
        policy.allowPrivateLan
      );

      if (userScopeKey) {
        await this.store.recordDiagnostic(userScopeKey, {
          id: `diag_${crypto.randomUUID().slice(0, 12)}`,
          eventType: 'server_discover',
          targetOrigin: result.normalizedUrl,
          statusCode: 200,
          latencyMs: result.latencyMs,
          ok: true,
          summary: `Connected to ${result.status.productName} ${result.status.versionString} (TLS verified: ${result.tlsVerified})`,
          createdAt: new Date().toISOString()
        });
      }

      return {
        normalizedUrl: result.normalizedUrl,
        reachable: true,
        tlsVerified: result.tlsVerified,
        isPrivateLan: result.isPrivateLan,
        latencyMs: result.latencyMs,
        status: result.status,
        capabilities: result.capabilities,
        checkedAt: new Date().toISOString()
      };
    } catch (err) {
      if (userScopeKey) {
        const summary = err instanceof Error ? err.message : 'Discovery failed';
        await this.store.recordDiagnostic(userScopeKey, {
          id: `diag_${crypto.randomUUID().slice(0, 12)}`,
          eventType: 'server_discover',
          targetOrigin: parsed.serverUrl,
          statusCode: null,
          latencyMs: Math.max(0, Date.now() - started),
          ok: false,
          summary,
          createdAt: new Date().toISOString()
        });
      }
      throw err;
    }
  }

  async getDiagnostics(req: Request): Promise<DiagnosticsResponse> {
    const db = this.store.getDatabaseStatus();
    const userScopeKey = await this.resolveOptionalScopeKey(req);
    const recentEvents = userScopeKey
      ? await this.store.getRecentDiagnostics(userScopeKey, 20)
      : [];
    return {
      apiVersion: '0.1.0',
      databaseMode: db.mode,
      databaseConnected: db.connected,
      ssrfProtectionEnabled: true,
      tlsVerificationEnabled: true,
      allowPrivateLanDefault: this.config.allowPrivateLanServers,
      recentEvents
    };
  }

  private async resolveOptionalScopeKey(req?: Request): Promise<string | null> {
    if (!req) return null;
    const credential = readSessionCredential(req, this.config);
    if (!credential) return null;
    const session = await this.store.getSession(credential.token, credential.source);
    return session ? buildUserScopeKey(session) : null;
  }
}

@ApiTags('Discovery & Diagnostics')
@Controller('api/v1')
export class DiscoveryController {
  constructor(@Inject(DiscoveryService) private readonly discoveryService: DiscoveryService) {}

  @Post('servers/discover')
  @BeforeSignIn()
  @RateLimit({ max: 20, windowSeconds: 60 })
  @ApiOperation({ summary: 'Validate Nextcloud server URL, TLS, status.php, and capabilities' })
  discover(@Body() body: unknown, @Req() req: Request): Promise<ServerDiscoverResponse> {
    return this.discoveryService.discover(body, req);
  }

  @Get('diagnostics')
  @ApiOperation({
    summary: 'Get security posture flags and caller-scoped redacted connection diagnostics'
  })
  diagnostics(@Req() req: Request): Promise<DiagnosticsResponse> {
    return this.discoveryService.getDiagnostics(req);
  }
}
