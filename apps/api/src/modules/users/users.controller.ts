import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  AuditFilterSchema,
  UserPreferencesSchema,
  type AdminUser,
  type AuditEvent,
  type ServerStatus,
  type UserPreferences,
  type UserSummary
} from '@dainas/shared-types';
import { RateLimit } from '../../common/rate-limit.guard';
import { APP_CONFIG, APP_VERSION, type AppConfig } from '../../config';
import { Database } from '../../database/database.service';
import { IdPipe } from '../../common/id.pipe';
import { AdminGuard, type AuthenticatedRequest, RecentSignInGuard, SessionGuard } from '../auth/session.guard';
import { backupWorks } from '../backup/limit';
import { BlobStore } from '../files/blob-store';
import { AuditService } from '../system/audit.service';
import { UsersService } from './users.service';

@ApiTags('Account')
@UseGuards(SessionGuard)
@Controller('api/v1/account')
export class AccountController {
  constructor(@Inject(UsersService) private readonly users: UsersService) {}

  @Get()
  me(@Req() req: AuthenticatedRequest): Promise<UserSummary> {
    return this.users.summary(req.auth!.userId);
  }

  @Patch()
  rename(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<UserSummary> {
    return this.users.rename(req.auth!.userId, body);
  }

  /** Signs out every other browser and device. */
  @Post('password')
  @HttpCode(204)
  @UseGuards(RecentSignInGuard)
  @RateLimit({ max: 10, windowSeconds: 300, perSession: true })
  async password(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<void> {
    await this.users.changePassword(req.auth!, body);
  }

  @Put('preferences')
  preferences(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<UserPreferences> {
    return this.users.savePreferences(req.auth!.userId, UserPreferencesSchema.parse(body));
  }
}

@ApiTags('Administration')
@UseGuards(SessionGuard, AdminGuard)
@Controller('api/v1/admin')
export class AdminController {
  constructor(
    @Inject(UsersService) private readonly users: UsersService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(BlobStore) private readonly blobs: BlobStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Database) private readonly db: Database
  ) {}

  @Get('users')
  async list(): Promise<{ items: AdminUser[] }> {
    return { items: await this.users.list() };
  }

  @Post('users')
  @UseGuards(RecentSignInGuard)
  create(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<UserSummary> {
    return this.users.create(req.auth!, body);
  }

  @Patch('users/:id')
  @UseGuards(RecentSignInGuard)
  update(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<UserSummary> {
    return this.users.update(req.auth!, id, body);
  }

  @Post('users/:id/recover')
  @HttpCode(204)
  @UseGuards(RecentSignInGuard)
  async recover(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<void> {
    await this.users.recover(req.auth!, id, body);
  }

  @Delete('users/:id')
  @HttpCode(204)
  @UseGuards(RecentSignInGuard)
  async remove(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<void> {
    await this.users.remove(req.auth!, id, body);
  }

  @Get('audit')
  async events(@Query() query: unknown): Promise<{ items: AuditEvent[] }> {
    return { items: await this.audit.list(AuditFilterSchema.parse(query)) };
  }

  @Get('audit/export')
  async exportEvents(@Req() req: AuthenticatedRequest, @Query() query: unknown, @Res() res: Response): Promise<void> {
    const text = await this.audit.export(AuditFilterSchema.parse(query));
    await this.audit.record(req.auth!.userId, 'audit.exported');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="audit-log.csv"');
    res.send(text);
  }

  @Get('status')
  async status(): Promise<ServerStatus> {
    const [r] = await this.db.query(
      'SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COALESCE(SUM(size), 0) FROM blobs) AS stored'
    );
    return {
      version: APP_VERSION,
      users: Number(r!['users']),
      storedBytes: Number(r!['stored']),
      freeBytes: await this.blobs.freeBytes(),
      limitBytes: (await backupWorks(this.db)) ? null : this.config.storageLimitBytes
    };
  }
}
