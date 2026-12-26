import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { NotificationList, NotificationSettings } from '@dainas/shared-types';
import { type AuthenticatedRequest, SessionGuard } from '../auth/session.guard';
import { NotificationsService } from './notifications.service';

@ApiTags('Notifications')
@UseGuards(SessionGuard)
@Controller('api/v1/notifications')
export class NotificationsController {
  constructor(@Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  @Get()
  list(@Req() req: AuthenticatedRequest): Promise<NotificationList> {
    return this.notifications.list(req.auth!.userId, req.auth!.role);
  }

  @Post('read')
  @HttpCode(204)
  read(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<void> {
    return this.notifications.read(req.auth!.userId, body);
  }

  @Get('settings')
  settings(@Req() req: AuthenticatedRequest): Promise<NotificationSettings> {
    return this.notifications.settings(req.auth!.userId, req.auth!.role);
  }

  /** One kind at a time. */
  @Put('settings')
  save(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<NotificationSettings> {
    return this.notifications.save(req.auth!.userId, req.auth!.role, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Req() req: AuthenticatedRequest, @Param('id') id: string): Promise<void> {
    return this.notifications.remove(req.auth!.userId, id);
  }
}
