import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { CreatedShare, Share, Sharee, SharePolicy } from '@dainas/shared-types';
import { IdPipe } from '../../common/id.pipe';
import { RateLimit } from '../../common/rate-limit.guard';
import { AdminGuard, type AuthenticatedRequest, RecentSignInGuard, SessionGuard } from '../auth/session.guard';
import { SharesService } from './shares.service';

@ApiTags('Sharing')
@UseGuards(SessionGuard)
@Controller('api/v1')
export class SharesController {
  constructor(@Inject(SharesService) private readonly shares: SharesService) {}

  /** ?item=… for one item, or ?view=with-me, by-me, links. */
  @Get('shares')
  async list(@Req() req: AuthenticatedRequest, @Query('item') item?: string, @Query('view') view = 'with-me'): Promise<{ items: Share[] }> {
    const me = req.auth!.userId;
    return { items: item ? await this.shares.forItem(me, String(item).toLowerCase()) : await this.shares.list(me, String(view)) };
  }

  @Get('shares/policy')
  policy(): Promise<SharePolicy> {
    return this.shares.policy();
  }

  @Post('shares')
  create(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<CreatedShare> {
    return this.shares.create(req.auth!.userId, body);
  }

  @Patch('shares/:id')
  update(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<Share> {
    return this.shares.update(req.auth!.userId, id, body);
  }

  @Delete('shares/:id')
  @HttpCode(204)
  end(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<void> {
    return this.shares.end(req.auth!.userId, id);
  }

  @Get('sharees')
  @RateLimit({ max: 240, windowSeconds: 60 })
  async sharees(@Req() req: AuthenticatedRequest, @Query('q') words = ''): Promise<{ items: Sharee[] }> {
    return { items: await this.shares.sharees(req.auth!.userId, String(words).slice(0, 100)) };
  }

  @Put('admin/sharing')
  @UseGuards(AdminGuard, RecentSignInGuard)
  savePolicy(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<SharePolicy> {
    return this.shares.savePolicy(req.auth!, body);
  }
}
