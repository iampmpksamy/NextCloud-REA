import { Controller, Get, Inject, Injectable, Query, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { CloudFileItem, FileListingResponse } from '@dainas/shared-types';
import {
  API_RUNTIME_CONFIG,
  CLOUD_STORAGE_PROVIDER,
  toProviderPolicy,
  type ApiRuntimeConfig,
  type CloudProviderInstance
} from '../../providers/runtime-config';
import { AuthService } from '../auth/auth.module';
import { type AuthenticatedRequest, SessionGuard } from '../auth/session.guard';

const PathQuerySchema = z.string().max(2048).default('/');

@Injectable()
export class FilesService {
  constructor(
    @Inject(CLOUD_STORAGE_PROVIDER) private readonly provider: CloudProviderInstance,
    @Inject(API_RUNTIME_CONFIG) private readonly config: ApiRuntimeConfig,
    @Inject(AuthService) private readonly authService: AuthService
  ) {}

  async listDirectory(req: AuthenticatedRequest, folderPath: string): Promise<FileListingResponse> {
    const session = req.cloudSession!;
    const secret = this.authService.decryptSessionSecret(session);
    const policy = toProviderPolicy(this.config, session.allowPrivateLan);
    return this.provider.listDirectory(
      {
        serverUrl: session.serverUrl,
        userId: session.userId,
        loginName: session.loginName,
        secret,
        webdavRoot: session.capabilities?.webdavRoot,
        authMethod: session.authMethod
      },
      folderPath || '/',
      policy
    );
  }

  async getFileDetails(req: AuthenticatedRequest, itemPath: string): Promise<{ item: CloudFileItem }> {
    const session = req.cloudSession!;
    const secret = this.authService.decryptSessionSecret(session);
    const policy = toProviderPolicy(this.config, session.allowPrivateLan);
    const item = await this.provider.getItemDetails(
      {
        serverUrl: session.serverUrl,
        userId: session.userId,
        loginName: session.loginName,
        secret,
        webdavRoot: session.capabilities?.webdavRoot,
        authMethod: session.authMethod
      },
      itemPath,
      policy
    );
    return { item };
  }
}

@ApiTags('Files (Read-Only WebDAV)')
@UseGuards(SessionGuard)
@Controller('api/v1/files')
export class FilesController {
  constructor(@Inject(FilesService) private readonly filesService: FilesService) {}

  @Get()
  @ApiOperation({ summary: 'List real directory contents via WebDAV PROPFIND (M01 read-only)' })
  list(@Req() req: AuthenticatedRequest, @Query('path') rawPath: unknown): Promise<FileListingResponse> {
    const folderPath = PathQuerySchema.parse(rawPath === undefined ? '/' : rawPath);
    return this.filesService.listDirectory(req, folderPath);
  }

  @Get('details')
  @ApiOperation({ summary: 'Inspect WebDAV metadata for a single file or folder' })
  details(
    @Req() req: AuthenticatedRequest,
    @Query('path') rawPath: unknown
  ): Promise<{ item: CloudFileItem }> {
    const itemPath = PathQuerySchema.parse(rawPath === undefined ? '/' : rawPath);
    return this.filesService.getFileDetails(req, itemPath);
  }
}
