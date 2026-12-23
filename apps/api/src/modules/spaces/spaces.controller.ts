import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AdminWorkspace, Space, SyncScope, Workspace } from '@dainas/shared-types';
import { RateLimit } from '../../common/rate-limit.guard';
import { IdPipe } from '../../common/id.pipe';
import { AdminGuard, type AuthenticatedRequest, RecentSignInGuard, SessionGuard } from '../auth/session.guard';
import { SpacesService } from './spaces.service';

@ApiTags('Workspaces')
@UseGuards(SessionGuard)
@Controller('api/v1')
export class SpacesController {
  constructor(@Inject(SpacesService) private readonly spaces: SpacesService) {}

  /** The personal space and every workspace of this person. */
  @Get('spaces')
  async list(@Req() req: AuthenticatedRequest): Promise<{ items: Space[] }> {
    return { items: await this.spaces.list(req.auth!.userId) };
  }

  /** What a device may keep in step, each with the number of its last change. */
  @Get('sync/scopes')
  async scopes(@Req() req: AuthenticatedRequest): Promise<{ items: SyncScope[] }> {
    return { items: await this.spaces.scopes(req.auth!.userId) };
  }

  @Post('workspaces')
  create(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<Workspace> {
    return this.spaces.create(req.auth!.userId, req.auth!.role, body);
  }

  @Get('workspaces/:id')
  get(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<Workspace> {
    return this.spaces.get(req.auth!.userId, id);
  }

  @Patch('workspaces/:id')
  rename(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<Workspace> {
    return this.spaces.rename(req.auth!.userId, id, body);
  }

  @Delete('workspaces/:id')
  @HttpCode(204)
  remove(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<void> {
    return this.spaces.remove(req.auth!.userId, id);
  }

  /** Limited, because the answer tells whether a username exists. */
  @Post('workspaces/:id/members')
  @UseGuards(RecentSignInGuard)
  @RateLimit({ max: 30, windowSeconds: 60 })
  addMember(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<Workspace> {
    return this.spaces.addMember(req.auth!.userId, id, body);
  }

  @Put('workspaces/:id/members/:userId')
  @UseGuards(RecentSignInGuard)
  changeMember(
    @Req() req: AuthenticatedRequest,
    @Param('id', IdPipe) id: string,
    @Param('userId', IdPipe) userId: string,
    @Body() body: unknown
  ): Promise<Workspace> {
    return this.spaces.changeMember(req.auth!.userId, id, userId, body);
  }

  @Delete('workspaces/:id/members/:userId')
  @HttpCode(204)
  removeMember(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Param('userId', IdPipe) userId: string): Promise<void> {
    return this.spaces.removeMember(req.auth!.userId, id, userId);
  }
}

@ApiTags('Administration')
@UseGuards(SessionGuard, AdminGuard)
@Controller('api/v1/admin/workspaces')
export class AdminSpacesController {
  constructor(@Inject(SpacesService) private readonly spaces: SpacesService) {}

  @Get()
  async list(): Promise<{ items: AdminWorkspace[] }> {
    return { items: await this.spaces.listAll() };
  }

  /** Naming an owner opens the files to that person. */
  @Patch(':id')
  @HttpCode(204)
  @UseGuards(RecentSignInGuard)
  update(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<void> {
    return this.spaces.adminUpdate(req.auth!, id, body);
  }
}
