import { Body, Controller, Get, HttpCode, Inject, Post, Put, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { CodeOnlySchema, type MailSettings } from '@dainas/shared-types';
import { RateLimit } from '../../common/rate-limit.guard';
import { AdminGuard, type AuthenticatedRequest, RecentSignInGuard, SessionGuard } from '../auth/session.guard';
import { MailService } from './mail.service';

@ApiTags('Administration')
@UseGuards(SessionGuard, AdminGuard)
@Controller('api/v1/admin/mail')
export class MailController {
  constructor(@Inject(MailService) private readonly mail: MailService) {}

  @Get()
  @UseGuards(RecentSignInGuard)
  async settings(): Promise<{ settings: MailSettings | null }> {
    return { settings: await this.mail.settings() };
  }

  @Put()
  @UseGuards(RecentSignInGuard)
  async save(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<{ settings: MailSettings | null }> {
    return { settings: await this.mail.save(req.auth!, body) };
  }

  @Post('test')
  @HttpCode(204)
  @UseGuards(RecentSignInGuard)
  @RateLimit({ max: 10, windowSeconds: 300 })
  async test(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<void> {
    await this.mail.sendTest(req.auth!.userId, body);
  }

  @Post('confirm')
  @HttpCode(200)
  @UseGuards(RecentSignInGuard)
  @RateLimit({ max: 10, windowSeconds: 300 })
  async confirm(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<{ settings: MailSettings | null }> {
    return { settings: await this.mail.confirmTest(req.auth!, CodeOnlySchema.parse(body).code) };
  }
}
