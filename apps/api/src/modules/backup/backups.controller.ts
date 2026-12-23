import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { BackupOverview, Job } from '@dainas/shared-types';
import { IdPipe } from '../../common/id.pipe';
import { RateLimit } from '../../common/rate-limit.guard';
import { AdminGuard, type AuthenticatedRequest, RecentSignInGuard, SessionGuard } from '../auth/session.guard';
import { BackupsService } from './backups.service';

@ApiTags('Administration')
@UseGuards(SessionGuard, AdminGuard)
@Controller('api/v1/admin/backups')
export class BackupsController {
  constructor(@Inject(BackupsService) private readonly backups: BackupsService) {}

  @Get()
  overview(): Promise<BackupOverview> {
    return this.backups.overview();
  }

  @Get('jobs/:id')
  job(@Param('id', IdPipe) id: string): Promise<Job> {
    return this.backups.job(id);
  }

  @Post()
  @HttpCode(202)
  start(@Req() req: AuthenticatedRequest): Promise<Job> {
    return this.backups.start(req.auth!);
  }

  @Put('settings')
  @UseGuards(RecentSignInGuard)
  save(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<BackupOverview> {
    return this.backups.save(req.auth!, body);
  }

  @Post('disk')
  @HttpCode(202)
  @UseGuards(RecentSignInGuard)
  useDisk(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<Job> {
    return this.backups.useDisk(req.auth!, body);
  }

  /** The answer is the only time that the key is shown. */
  @Post('recovery-key')
  @UseGuards(RecentSignInGuard)
  newKey(@Req() req: AuthenticatedRequest): Promise<{ number: number; key: string }> {
    return this.backups.newKey(req.auth!);
  }

  @Post('recovery-key/confirm')
  @HttpCode(204)
  @UseGuards(RecentSignInGuard)
  @RateLimit({ max: 20, windowSeconds: 300 })
  async confirmKey(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<void> {
    await this.backups.confirmKey(req.auth!, body);
  }

  @Post(':name/check')
  @HttpCode(202)
  check(@Req() req: AuthenticatedRequest, @Param('name') name: string): Promise<Job> {
    return this.backups.check(req.auth!, name);
  }
}
