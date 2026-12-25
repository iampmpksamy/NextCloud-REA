import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ROADMAP } from '@dainas/cloud-sdk';
import type { RoadmapItem, ServerInfo } from '@dainas/shared-types';
import { serverGeneration } from '../../common/generation';
import { APP_VERSION } from '../../config';
import { Database } from '../../database/database.service';
import { BlobStore } from '../files/blob-store';

/** What this version can do. Apps hide the rest. */
const MODULES = ['files', 'workspaces', 'sharing', 'versions', 'search', 'sync', 'backup'];

@ApiTags('System')
@Controller('api/v1')
export class SystemController {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(BlobStore) private readonly blobs: BlobStore
  ) {}

  @Get('health')
  async health(@Res({ passthrough: true }) res: Response) {
    const works = (check: Promise<unknown>) => check.then(() => true, () => false);
    const database = await works(this.db.query('SELECT 1'));
    const storage = await this.blobs.isHealthy();
    if (!database || !storage) res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return { status: database && storage ? 'ok' : 'degraded', version: APP_VERSION, database, storage };
  }

  /** For devices, before they sign in: whether this is still the server they knew. */
  @Get('server-info')
  async info(): Promise<ServerInfo> {
    return { product: '6DAiNAS Cloud', version: APP_VERSION, generation: await serverGeneration(this.db), modules: MODULES };
  }

  @Get('roadmap')
  roadmap(): { items: readonly RoadmapItem[] } {
    return { items: ROADMAP };
  }
}
