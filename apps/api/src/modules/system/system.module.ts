import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { DAINAS_ROADMAP_ITEMS } from '@dainas/cloud-sdk';
import type { AiCapabilityStatus, RoadmapMilestoneItem } from '@dainas/shared-types';
import { MetadataStoreService } from '../../database/metadata-store.service';
import { API_RUNTIME_CONFIG, type ApiRuntimeConfig } from '../../providers/runtime-config';

@ApiTags('System & Roadmap')
@Controller('api/v1')
export class SystemController {
  constructor(
    @Inject(MetadataStoreService) private readonly store: MetadataStoreService,
    @Inject(API_RUNTIME_CONFIG) private readonly config: ApiRuntimeConfig
  ) {}

  @Get('health')
  @ApiOperation({ summary: 'Service liveness and metadata database readiness probe' })
  async health(@Res({ passthrough: true }) res: Response) {
    const db = await this.store.checkDatabaseHealth();
    if (!db.connected) {
      res.status(HttpStatus.SERVICE_UNAVAILABLE);
    }
    return {
      status: db.connected ? 'ok' : 'degraded',
      service: 'dainas-api',
      version: '0.1.0',
      timestamp: new Date().toISOString(),
      database: db,
      nextcloudProvider: 'ready'
    };
  }

  @Get('config/public')
  @ApiOperation({ summary: 'Non-sensitive UI startup configuration and optional reference suggestion' })
  publicConfig() {
    return {
      productName: '6DAiNAS Cloud',
      tagline: 'Your Data. Your AI. Your Cloud.',
      milestone: 'M01',
      version: '0.1.0',
      suggestedReferenceServerUrl: this.config.suggestedReferenceServerUrl,
      allowPrivateLanDefault: this.config.allowPrivateLanServers
    };
  }

  @Get('roadmap')
  @ApiOperation({ summary: 'Milestone 01-12 product roadmap metadata (future modules clearly marked)' })
  roadmap(): { items: readonly RoadmapMilestoneItem[] } {
    return { items: DAINAS_ROADMAP_ITEMS };
  }

  @Get('ai/capabilities')
  @ApiOperation({ summary: 'Architectural contract for Milestone 08 AI assistant (disabled in M01)' })
  aiCapabilities(): AiCapabilityStatus {
    return {
      milestone: 'M08',
      enabled: false,
      localFirstDefault: 'ollama',
      supportedProviders: ['ollama', 'openai', 'anthropic', 'gemini'],
      permissionAwareRagRequired: true,
      approvalRequiredForWrites: true
    };
  }
}
