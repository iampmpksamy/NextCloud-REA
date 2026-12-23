import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type {
  AccountSummary,
  DeviceLoginPollResponse,
  DeviceSummary,
  LoginFlowStartResponse,
  RevocationResult,
  SessionStatusResponse
} from '@dainas/shared-types';
import { BeforeSignIn } from '../../common/csrf.guard';
import { RateLimit } from '../../common/rate-limit.guard';
import { AuthService } from '../auth/auth.module';
import { type AuthenticatedRequest, SessionGuard } from '../auth/session.guard';

@ApiTags('Accounts')
@Controller('api/v1/accounts')
export class AccountsController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Get()
  @ApiOperation({ summary: 'Accounts signed in on this browser' })
  async list(@Req() req: Request): Promise<{ items: AccountSummary[] }> {
    return { items: await this.auth.listAccounts(req) };
  }

  @Post(':id/activate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Switch this browser to another of its accounts' })
  activate(
    @Param('id') id: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ): Promise<SessionStatusResponse> {
    return this.auth.activateAccount(id, req, res);
  }
}

@ApiTags('Devices')
@Controller('api/v1/devices')
export class DevicesController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Post('login-flow/start')
  @BeforeSignIn()
  @RateLimit({ max: 10, windowSeconds: 60 })
  @ApiOperation({ summary: 'Start signing in a desktop or mobile app' })
  start(@Body() body: unknown): Promise<LoginFlowStartResponse> {
    return this.auth.startDeviceLogin(body);
  }

  @Post('login-flow/poll')
  @BeforeSignIn()
  @RateLimit({ max: 60, windowSeconds: 60 })
  @ApiOperation({ summary: 'Finish signing in an app; returns its token once' })
  poll(@Body() body: unknown): Promise<DeviceLoginPollResponse> {
    return this.auth.pollDeviceLogin(body);
  }

  @Get()
  @UseGuards(SessionGuard)
  @ApiOperation({ summary: 'Browsers and devices signed in to this account' })
  async list(@Req() req: AuthenticatedRequest): Promise<{ items: DeviceSummary[] }> {
    return { items: await this.auth.listDevices(req.cloudSession!) };
  }

  @Post('revoke-others')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  @ApiOperation({ summary: 'Sign out everywhere else' })
  revokeOthers(@Req() req: AuthenticatedRequest): Promise<RevocationResult> {
    return this.auth.revokeDevices(req.cloudSession!);
  }

  @Delete(':id')
  @UseGuards(SessionGuard)
  @ApiOperation({ summary: 'Revoke one browser or device of this account' })
  revoke(@Req() req: AuthenticatedRequest, @Param('id') id: string): Promise<RevocationResult> {
    return this.auth.revokeDevices(req.cloudSession!, id);
  }
}
