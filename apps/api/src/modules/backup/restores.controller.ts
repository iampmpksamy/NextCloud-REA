import { Body, Controller, Delete, Get, HttpCode, HttpStatus, Inject, Injectable, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type CopyChange, type CopyDetails, type Job, ReplaceServerSchema, StartCopySchema } from '@dainas/shared-types';
import { conflict, fail, notFound } from '../../common/errors';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database } from '../../database/database.service';
import { AdminGuard, type AuthenticatedRequest, RecentSignInGuard, SessionGuard } from '../auth/session.guard';
import type { ActiveSession } from '../auth/sessions.service';
import { AuditService } from '../system/audit.service';
import { BackupsService, EVERY_JOB } from './backups.service';
import { Copies } from './copies';
import { JobsService } from './jobs.service';
import type { Side } from './sides';

const MOST_CHANGES = 5000;

/** A backup beside the running server. The worker makes it, puts it in place and deletes it. */
@Injectable()
export class RestoresService {
  private readonly copies: Copies;
  private readonly serverName: string;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(Database) private readonly db: Database,
    @Inject(JobsService) private readonly jobs: JobsService,
    @Inject(BackupsService) private readonly backups: BackupsService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {
    this.copies = new Copies(db.connections, config.dataDir);
    this.serverName = new URL(config.webOrigin).host;
  }

  private side(id: string): Side {
    return id === 'copy' || id === 'replaced' ? id : notFound('There is no such copy.');
  }

  async start(admin: ActiveSession, body: unknown): Promise<Job> {
    const { name } = StartCopySchema.parse(body);
    await this.backups.mustBeKnown(name);
    if ((await this.copies.note('copy'))?.state === 'ready') conflict('COPY_EXISTS', 'There is a restored copy already. Delete it first.');
    return this.jobs.add('copy', { name }, admin.userId);
  }

  async details(id: string): Promise<CopyDetails> {
    const found = (await this.copies.details(this.side(id))) ?? notFound('There is no such copy.');
    return { ...found, serverName: this.serverName, running: await this.jobs.active(['copy', 'test_copy', 'delete_copy', 'replace']) };
  }

  /** Names of files of other people. So it is asked for on purpose, and written down. */
  async changes(admin: ActiveSession, id: string): Promise<{ items: CopyChange[]; total: number }> {
    const side = this.side(id);
    if ((await this.copies.note(side))?.state !== 'ready') notFound('There is no checked copy.');
    const { items, total } = await this.copies.changes(side, MOST_CHANGES);
    await this.audit.record(admin.userId, 'restore.changes_listed', `${total}`);
    return { items, total };
  }

  async replace(admin: ActiveSession, id: string, body: unknown): Promise<Job> {
    const side = this.side(id);
    const { confirm } = ReplaceServerSchema.parse(body);
    if (confirm.trim().toLowerCase() !== this.serverName.toLowerCase()) fail(HttpStatus.BAD_REQUEST, 'NOT_CONFIRMED', `Type ${this.serverName} to replace the server.`);
    if ((await this.copies.note(side))?.state !== 'ready') conflict('COPY_NOT_READY', 'There is no checked copy.');
    if (side === 'copy' && (await this.copies.note('replaced'))) conflict('REPLACED_EXISTS', 'The server that was replaced last time is still kept. Delete it first.');
    // It must happen now or not at all, never by surprise after hours
    if (await this.jobs.active(EVERY_JOB)) conflict('ALREADY_RUNNING', 'Something else is running. Try again when it is finished.');
    return this.jobs.add('replace', { side }, admin.userId);
  }

  async remove(admin: ActiveSession, id: string): Promise<Job> {
    const side = this.side(id);
    if (!(await this.copies.note(side))) notFound('There is no such copy.');
    if (await this.jobs.active(['copy', 'test_copy', 'replace'])) conflict('ALREADY_RUNNING', 'Something else is running. Try again when it is finished.');
    return this.jobs.add('delete_copy', { side }, admin.userId);
  }
}

@ApiTags('Administration')
@UseGuards(SessionGuard, AdminGuard)
@Controller('api/v1/admin/restores')
export class RestoresController {
  constructor(@Inject(RestoresService) private readonly restores: RestoresService) {}

  @Post()
  @HttpCode(202)
  @UseGuards(RecentSignInGuard)
  start(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<Job> {
    return this.restores.start(req.auth!, body);
  }

  @Get(':id')
  details(@Param('id') id: string): Promise<CopyDetails> {
    return this.restores.details(id);
  }

  @Get(':id/changes')
  @UseGuards(RecentSignInGuard)
  changes(@Req() req: AuthenticatedRequest, @Param('id') id: string): Promise<{ items: CopyChange[]; total: number }> {
    return this.restores.changes(req.auth!, id);
  }

  @Post(':id/promote')
  @HttpCode(202)
  @UseGuards(RecentSignInGuard)
  replace(@Req() req: AuthenticatedRequest, @Param('id') id: string, @Body() body: unknown): Promise<Job> {
    return this.restores.replace(req.auth!, id, body);
  }

  @Delete(':id')
  @HttpCode(202)
  @UseGuards(RecentSignInGuard)
  remove(@Req() req: AuthenticatedRequest, @Param('id') id: string): Promise<Job> {
    return this.restores.remove(req.auth!, id);
  }
}
