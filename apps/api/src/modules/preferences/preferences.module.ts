import { Body, Controller, Get, Inject, Put, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserPreferencesSchema, type UserPreferences } from '@dainas/shared-types';
import { MetadataStoreService } from '../../database/metadata-store.service';
import { buildUserScopeKey } from '../auth/auth.module';
import { type AuthenticatedRequest, SessionGuard } from '../auth/session.guard';

@ApiTags('Account Preferences')
@UseGuards(SessionGuard)
@Controller('api/v1/preferences')
export class PreferencesController {
  constructor(@Inject(MetadataStoreService) private readonly store: MetadataStoreService) {}

  @Get()
  @ApiOperation({ summary: 'Get authenticated user theme and display preferences' })
  getPreferences(@Req() req: AuthenticatedRequest): Promise<UserPreferences> {
    return this.store.getPreferences(buildUserScopeKey(req.cloudSession!));
  }

  @Put()
  @ApiOperation({ summary: 'Persist user theme and display preferences' })
  updatePreferences(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<UserPreferences> {
    const parsed = UserPreferencesSchema.parse(body);
    return this.store.setPreferences(buildUserScopeKey(req.cloudSession!), parsed);
  }
}
