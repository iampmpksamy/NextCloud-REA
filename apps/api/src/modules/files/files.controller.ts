import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { pipeline } from 'node:stream/promises';
import type { FileItem, FileVersion, FolderListing, SyncChanges, TrashItem, UploadState } from '@dainas/shared-types';
import { fail } from '../../common/errors';
import { IdPipe } from '../../common/id.pipe';
import { type AuthenticatedRequest, SessionGuard } from '../auth/session.guard';
import { AuditService } from '../system/audit.service';
import { type Content, FilesService } from './files.service';

function wholeNumber(value: unknown, name: string): number {
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) {
    fail(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', `${name} must be a whole number.`);
  }
  return Number(value);
}

const optional = (value: unknown) => (value === undefined || value === '' ? null : String(value).toLowerCase());

/** First byte and last byte, both included. Null: send everything. */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | 'invalid' {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header ?? '');
  if (!m || (!m[1] && !m[2])) return null; // Unknown or several ranges may be ignored
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start > end || start >= size ? 'invalid' : { start, end };
}

/** Also parts of a file, and nothing if the reader has it already. */
export async function sendContent(req: Request, res: Response, { item, read }: Content): Promise<void> {
  const etag = `"${item.sha256!}"`;
  const ifRange = req.headers['if-range'];
  const range = ifRange && ifRange !== etag ? null : parseRange(req.headers.range, item.size);
  if (range === 'invalid') {
    res.setHeader('Content-Range', `bytes */${item.size}`);
    fail(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE, 'INVALID_RANGE', 'This part of the file does not exist.');
  }
  const { start, end } = range ?? { start: 0, end: item.size - 1 };
  const unchanged = req.headers['if-none-match'] === etag;
  // Opened before any header is set: an error must not look like the file.
  const source = unchanged || req.method === 'HEAD' || item.size === 0 ? null : await read(start, end);

  res.setHeader('ETag', etag);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, no-cache');
  if (unchanged) {
    res.status(HttpStatus.NOT_MODIFIED).end();
    return;
  }
  // Always a download, never a page: an uploaded HTML file must not run on this address.
  res.setHeader('Content-Type', item.mimeType ?? 'application/octet-stream');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename*=UTF-8''${encodeURIComponent(item.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`
  );
  if (range) {
    res.status(HttpStatus.PARTIAL_CONTENT);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${item.size}`);
  }
  res.setHeader('Content-Length', String(Math.max(0, end - start + 1)));
  if (!source) {
    res.end();
    return;
  }
  await pipeline(source, res).catch(() => res.destroy()); // The reader left, or the disk failed
}

@ApiTags('Files')
@UseGuards(SessionGuard)
@Controller('api/v1/files')
export class FilesController {
  constructor(@Inject(FilesService) private readonly files: FilesService) {}

  @Get()
  list(
    @Req() req: AuthenticatedRequest,
    @Query('folder') folder?: string,
    @Query('space') space?: string
  ): Promise<FolderListing> {
    return this.files.list(req.auth!.userId, optional(space), optional(folder));
  }

  @Post('folders')
  createFolder(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<FileItem> {
    return this.files.createFolder(req.auth!.userId, body);
  }

  @Get(':id')
  get(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<FileItem> {
    return this.files.get(req.auth!.userId, id);
  }

  @Get(':id/content')
  async content(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Res() res: Response): Promise<void> {
    await sendContent(req, res, await this.files.openContent(req.auth!.userId, id));
  }

  @Get(':id/versions')
  async versions(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<{ items: FileVersion[] }> {
    return { items: await this.files.listVersions(req.auth!.userId, id) };
  }

  @Get(':id/versions/:version/content')
  async versionContent(
    @Req() req: AuthenticatedRequest,
    @Param('id', IdPipe) id: string,
    @Param('version', IdPipe) version: string,
    @Res() res: Response
  ): Promise<void> {
    await sendContent(req, res, await this.files.openVersion(req.auth!.userId, id, version));
  }

  @Post(':id/versions/:version/restore')
  @HttpCode(200)
  restoreVersion(
    @Req() req: AuthenticatedRequest,
    @Param('id', IdPipe) id: string,
    @Param('version', IdPipe) version: string
  ): Promise<FileItem> {
    return this.files.restoreVersion(req.auth!.userId, id, version);
  }

  @Patch(':id')
  update(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<FileItem> {
    return this.files.update(req.auth!.userId, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  trash(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<void> {
    return this.files.trash(req.auth!.userId, id);
  }
}

@ApiTags('Uploads')
@UseGuards(SessionGuard)
@Controller('api/v1/uploads')
export class UploadsController {
  constructor(@Inject(FilesService) private readonly files: FilesService) {}

  @Post()
  start(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<UploadState> {
    return this.files.startUpload(req.auth!.userId, body);
  }

  @Get(':id')
  state(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<UploadState> {
    return this.files.uploadState(req.auth!.userId, id);
  }

  /** Body: raw bytes, Content-Type application/octet-stream. */
  @Put(':id')
  append(
    @Req() req: AuthenticatedRequest,
    @Param('id', IdPipe) id: string,
    @Query('offset') offset: string
  ): Promise<UploadState> {
    if (!req.is('application/octet-stream')) {
      fail(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'WRONG_TYPE', 'Send the bytes as application/octet-stream.');
    }
    return this.files.appendToUpload(req.auth!.userId, id, wholeNumber(offset, 'offset'), req);
  }

  @Post(':id/complete')
  @HttpCode(200)
  complete(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<FileItem> {
    return this.files.completeUpload(req.auth!.userId, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  cancel(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<void> {
    return this.files.cancelUpload(req.auth!.userId, id);
  }
}

@ApiTags('Trash')
@UseGuards(SessionGuard)
@Controller('api/v1/trash')
export class TrashController {
  constructor(
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  @Get()
  async list(@Req() req: AuthenticatedRequest, @Query('space') space?: string): Promise<{ items: TrashItem[] }> {
    return { items: await this.files.listTrash(req.auth!.userId, optional(space)) };
  }

  @Post(':id/restore')
  @HttpCode(200)
  restore(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<FileItem> {
    return this.files.restore(req.auth!.userId, id);
  }

  @Delete(':id')
  async purge(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<{ deleted: number }> {
    return this.run(req, { id });
  }

  @Delete()
  async empty(@Req() req: AuthenticatedRequest, @Query('space') space?: string): Promise<{ deleted: number }> {
    return this.run(req, { space: optional(space) });
  }

  private async run(
    req: AuthenticatedRequest,
    target: { id: string } | { space: string | null }
  ): Promise<{ deleted: number }> {
    const { deleted, space } = await this.files.purge(req.auth!.userId, target);
    const where = space.kind === 'personal' ? 'the trash' : `the trash of ${space.name}`;
    if (deleted) await this.audit.record(req.auth!.userId, 'files.deleted_for_good', `${deleted} from ${where}`);
    return { deleted };
  }
}

@ApiTags('Sync')
@UseGuards(SessionGuard)
@Controller('api/v1/sync')
export class SyncController {
  constructor(@Inject(FilesService) private readonly files: FilesService) {}

  /** Start with since=0, then pass the cursor of the last answer. */
  @Get('changes')
  changes(
    @Req() req: AuthenticatedRequest,
    @Query('since') since = '0',
    @Query('space') space?: string
  ): Promise<SyncChanges> {
    return this.files.changesSince(req.auth!.userId, optional(space), wholeNumber(since, 'since'));
  }
}
