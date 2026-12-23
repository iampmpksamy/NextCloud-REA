import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { ROADMAP } from '@dainas/cloud-sdk';
import type { RoadmapItem } from '@dainas/shared-types';
import { APP_VERSION } from '../../config';
import { Database } from '../../database/database.service';
import { BlobStore } from '../files/blob-store';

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
    const storage = await works(this.blobs.freeBytes());
    if (!database || !storage) res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return { status: database && storage ? 'ok' : 'degraded', version: APP_VERSION, database, storage };
  }

  @Get('roadmap')
  roadmap(): { items: readonly RoadmapItem[] } {
    return { items: ROADMAP };
  }
}
