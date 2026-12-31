import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CodeOnlySchema,
  type AccountSecurity,
  type AppPassword,
  type NewAppPassword,
  type NewRecoveryCodes,
  type Passkey,
  type PasskeyRequest,
  type SecondFactorSetup
} from '@dainas/shared-types';
import { IdPipe } from '../../common/id.pipe';
import { RateLimit } from '../../common/rate-limit.guard';
import { AccountService } from './account.service';
import { AppPasswordsService } from './app-passwords.service';
import { SecurityService } from './security.service';
import { type AuthenticatedRequest, RecentSignInGuard, SessionGuard } from './session.guard';

/** Everything here that changes something needs a recent sign-in. */
@ApiTags('Account security')
@UseGuards(SessionGuard)
@Controller('api/v1/account')
export class SecurityController {
  constructor(
    @Inject(SecurityService) private readonly security: SecurityService,
    @Inject(AccountService) private readonly account: AccountService,
    @Inject(AppPasswordsService) private readonly appPasswords: AppPasswordsService
  ) {}

  @Get('security')
  overview(@Req() req: AuthenticatedRequest): Promise<AccountSecurity> {
    return this.security.overview(req.auth!.userId);
  }

  @Post('second-factor')
  @UseGuards(RecentSignInGuard)
  startSecondFactor(@Req() req: AuthenticatedRequest): Promise<SecondFactorSetup> {
    return this.security.startSecondFactor(req.auth!);
  }

  @Post('second-factor/finish')
  @HttpCode(204)
  @UseGuards(RecentSignInGuard)
  async finishSecondFactor(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<void> {
    await this.security.finishSecondFactor(req.auth!, body);
  }

  @Delete('second-factor')
  @HttpCode(204)
  @UseGuards(RecentSignInGuard)
  async stopSecondFactor(@Req() req: AuthenticatedRequest): Promise<void> {
    await this.security.stopSecondFactor(req.auth!);
  }

  @Post('recovery-codes')
  @UseGuards(RecentSignInGuard)
  recoveryCodes(@Req() req: AuthenticatedRequest): Promise<NewRecoveryCodes> {
    return this.security.startRecoveryCodes(req.auth!);
  }

  @Post('recovery-codes/finish')
  @HttpCode(204)
  @UseGuards(RecentSignInGuard)
  async finishRecoveryCodes(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<void> {
    await this.security.finishRecoveryCodes(req.auth!, body);
  }

  @Get('passkeys')
  async passkeys(@Req() req: AuthenticatedRequest): Promise<{ items: Passkey[] }> {
    return { items: await this.security.listPasskeys(req.auth!.userId) };
  }

  @Post('passkeys/start')
  @HttpCode(200)
  @UseGuards(RecentSignInGuard)
  startPasskey(@Req() req: AuthenticatedRequest): Promise<PasskeyRequest> {
    return this.security.startPasskey(req.auth!);
  }

  @Post('passkeys')
  @HttpCode(204)
  @UseGuards(RecentSignInGuard)
  async addPasskey(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<void> {
    await this.security.addPasskey(req.auth!, body);
  }

  @Delete('passkeys/:id')
  @HttpCode(204)
  @UseGuards(RecentSignInGuard)
  async removePasskey(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<void> {
    await this.security.removePasskey(req.auth!, id);
  }

  @Get('app-passwords')
  async appPasswordList(@Req() req: AuthenticatedRequest): Promise<{ items: AppPassword[] }> {
    return { items: await this.appPasswords.list(req.auth!.userId) };
  }

  @Post('app-passwords')
  @UseGuards(RecentSignInGuard)
  addAppPassword(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<NewAppPassword> {
    return this.appPasswords.create(req.auth!, body);
  }

  /** Without another password: somebody who has lost a device should not be held up. */
  @Delete('app-passwords/:id')
  @HttpCode(204)
  async removeAppPassword(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<void> {
    await this.appPasswords.remove(req.auth!, id);
  }

  @Post('email')
  @HttpCode(202)
  @UseGuards(RecentSignInGuard)
  @RateLimit({ max: 10, windowSeconds: 3600 })
  async changeEmail(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<void> {
    await this.account.changeEmail(req.auth!, body);
  }

  @Post('email/confirm')
  @HttpCode(204)
  @UseGuards(RecentSignInGuard)
  @RateLimit({ max: 10, windowSeconds: 300 })
  async confirmEmail(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<void> {
    await this.account.confirmEmail(req.auth!, CodeOnlySchema.parse(body).code);
  }
}
