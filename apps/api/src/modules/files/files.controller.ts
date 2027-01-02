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
import type { Response } from 'express';
import type { ActivityList, Archive, BatchResult, FileItem, FileLock, FileVersion, FolderListing, ItemDetails, NoteItem, RecentItem, SearchHit, SearchResults, SyncChanges, SyncScope, Tag, TagRef, Timeline, TrashItem, TwoVersions, UnfinishedUpload, UploadState } from '@dainas/shared-types';
import { fail } from '../../common/errors';
import { IdPipe } from '../../common/id.pipe';
import { RateLimit } from '../../common/rate-limit.guard';
import { type AuthenticatedRequest, SessionGuard } from '../auth/session.guard';
import { AuditService } from '../system/audit.service';
import { ArchiveService } from './archive.service';
import { BatchService } from './batch.service';
import { sendContent } from './content';
import { FavouritesService } from './favourites.service';
import { FilesService } from './files.service';
import { LocksService } from './locks.service';
import { PreviewsService } from './previews.service';
import { SearchService } from './search.service';
import { SyncService } from './sync.service';
import { TagsService } from './tags.service';

/** Thousands of small files at once are normal, and each one needs three requests. */
const MANY = { max: 6000, windowSeconds: 60 };

function wholeNumber(value: unknown, name: string): number {
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) {
    fail(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', `${name} must be a whole number.`);
  }
  return Number(value);
}

const optional = (value: unknown) => (value === undefined || value === '' ? null : String(value).toLowerCase());

@ApiTags('Files')
@UseGuards(SessionGuard)
@Controller('api/v1/files')
export class FilesController {
  constructor(
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(BatchService) private readonly batches: BatchService,
    @Inject(ArchiveService) private readonly archives: ArchiveService,
    @Inject(PreviewsService) private readonly previews: PreviewsService,
    @Inject(FavouritesService) private readonly favourites: FavouritesService,
    @Inject(SearchService) private readonly finder: SearchService,
    @Inject(LocksService) private readonly locks: LocksService
  ) {}

  @Get()
  list(
    @Req() req: AuthenticatedRequest,
    @Query('folder') folder?: string,
    @Query('space') space?: string
  ): Promise<FolderListing> {
    return this.files.list(req.auth!.userId, optional(space), optional(folder));
  }

  /** Moves, copies or deletes several items. Always 200: the answer says for each one what happened. */
  @Post('batch')
  @HttpCode(200)
  async batch(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<{ items: BatchResult[] }> {
    return { items: await this.batches.run(req.auth!.userId, body) };
  }

  @Post('archive')
  @RateLimit({ max: 60, windowSeconds: 60 })
  startArchive(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<Archive> {
    return this.archives.start(req.auth!.userId, body);
  }

  @Get('archive/:token')
  @RateLimit({ max: 60, windowSeconds: 60 })
  archive(@Req() req: AuthenticatedRequest, @Param('token') token: string, @Res() res: Response): Promise<void> {
    return this.archives.send(req, res, req.auth!.userId, token);
  }

  @Post('folders')
  @RateLimit(MANY)
  createFolder(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<FileItem> {
    return this.files.createFolder(req.auth!.userId, body);
  }

  @Get(':id')
  async get(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<FileItem> {
    const item = await this.files.get(req.auth!.userId, id);
    await this.locks.show([item]);
    return item;
  }

  /** Takes the lock or renews one's own. 423 names who has it. */
  @Put(':id/lock')
  lock(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<FileLock> {
    return this.locks.take(req.auth!.userId, id, body);
  }

  @Delete(':id/lock')
  @HttpCode(204)
  unlock(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<void> {
    return this.locks.end(req.auth!.userId, id, body);
  }

  @Get(':id/content')
  async content(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Res() res: Response): Promise<void> {
    await sendContent(req, res, await this.files.openContent(req.auth!.userId, id));
  }

  /** For the viewer in our own pages. Everything else is a download. */
  @Get(':id/pdf')
  async pdf(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Res() res: Response): Promise<void> {
    await sendContent(req, res, await this.files.openContent(req.auth!.userId, id), true);
  }

  /** A small WebP picture. 415 if there is none: then an icon has to do. */
  @Get(':id/details')
  details(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<ItemDetails> {
    return this.finder.details(req.auth!.userId, id);
  }

  @Get(':id/preview')
  @RateLimit(MANY)
  async preview(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Res() res: Response): Promise<void> {
    const { etag, data } = await this.previews.get(req.auth!.userId, id, req.headers['if-none-match'], () => res.destroyed);
    res.setHeader('ETag', etag);
    // Asked for each time, so that it ends together with the access. Mostly the answer is "unchanged".
    res.setHeader('Cache-Control', 'private, no-cache');
    if (!data) {
      res.status(HttpStatus.NOT_MODIFIED).end();
      return;
    }
    res.setHeader('Content-Type', 'image/webp');
    res.end(data);
  }

  @Put(':id/favourite')
  @HttpCode(204)
  addFavourite(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<void> {
    return this.favourites.add(req.auth!.userId, id);
  }

  @Delete(':id/favourite')
  @HttpCode(204)
  removeFavourite(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<void> {
    return this.favourites.remove(req.auth!.userId, id);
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
  trash(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Query('version') version?: string): Promise<void> {
    return this.files.trash(req.auth!.userId, id, optional(version) ?? undefined);
  }
}

@ApiTags('Uploads')
@UseGuards(SessionGuard)
@Controller('api/v1/uploads')
export class UploadsController {
  constructor(@Inject(FilesService) private readonly files: FilesService) {}

  @Post()
  @RateLimit(MANY)
  start(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<UploadState> {
    return this.files.startUpload(req.auth!.userId, body, req.auth!.kind === 'web');
  }

  /** Those that a browser began and did not finish. */
  @Get()
  async list(@Req() req: AuthenticatedRequest): Promise<{ items: UnfinishedUpload[] }> {
    return { items: await this.files.listUploads(req.auth!.userId) };
  }

  @Get(':id')
  state(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<UploadState> {
    return this.files.uploadState(req.auth!.userId, id);
  }

  /** Body: raw bytes, Content-Type application/octet-stream. */
  @Put(':id')
  @RateLimit(MANY)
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
  @RateLimit(MANY)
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
  restore(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<FileItem> {
    return this.files.restore(req.auth!.userId, id, body);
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
  constructor(@Inject(SyncService) private readonly sync: SyncService) {}

  /** What a device may keep in step. A share that ended is missing here. */
  @Get('scopes')
  async scopes(@Req() req: AuthenticatedRequest): Promise<{ items: SyncScope[] }> {
    return { items: await this.sync.scopes(req.auth!.userId) };
  }

  /** Without a cursor: everything that is there. Then pass the cursor of the last answer. */
  @Get('changes')
  changes(
    @Req() req: AuthenticatedRequest,
    @Query('space') space?: string,
    @Query('item') item?: string,
    @Query('cursor') cursor?: string
  ): Promise<SyncChanges> {
    return this.sync.changes(req.auth!.userId, { space: optional(space), item: optional(item) }, cursor ? String(cursor) : null);
  }
}

@ApiTags('Search')
@UseGuards(SessionGuard)
@Controller('api/v1/search')
export class SearchController {
  constructor(@Inject(SearchService) private readonly finder: SearchService) {}

  @Get()
  @RateLimit({ max: 120, windowSeconds: 60 })
  search(@Req() req: AuthenticatedRequest, @Query() query: unknown): Promise<SearchResults> {
    return this.finder.search(req.auth!.userId, query);
  }
}

@ApiTags('Files')
@UseGuards(SessionGuard)
@Controller('api/v1/recent')
export class RecentController {
  constructor(@Inject(SearchService) private readonly finder: SearchService) {}

  @Get()
  async list(@Req() req: AuthenticatedRequest): Promise<{ items: RecentItem[] }> {
    return { items: await this.finder.recent(req.auth!.userId) };
  }
}

@ApiTags('Files')
@UseGuards(SessionGuard)
@Controller('api/v1/conflicts')
export class ConflictsController {
  constructor(
    @Inject(SearchService) private readonly finder: SearchService,
    @Inject(FilesService) private readonly files: FilesService
  ) {}

  @Get()
  list(@Req() req: AuthenticatedRequest): Promise<{ items: TwoVersions[]; total: number }> {
    return this.finder.conflicts(req.auth!.userId);
  }

  @Get(':id')
  get(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<TwoVersions> {
    return this.finder.conflict(req.auth!.userId, id);
  }

  /** Answers with what lies there now: one file, or both. */
  @Post(':id/resolve')
  @HttpCode(200)
  async resolve(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<{ items: FileItem[] }> {
    return { items: await this.files.decideVersions(req.auth!.userId, id, body) };
  }
}

@ApiTags('Favourites')
@UseGuards(SessionGuard)
@Controller('api/v1/favourites')
export class FavouritesController {
  constructor(@Inject(SearchService) private readonly finder: SearchService) {}

  @Get()
  async list(@Req() req: AuthenticatedRequest): Promise<{ items: SearchHit[] }> {
    return { items: await this.finder.favourites(req.auth!.userId) };
  }
}

@ApiTags('Tags')
@UseGuards(SessionGuard)
@Controller('api/v1/tags')
export class TagsController {
  constructor(@Inject(TagsService) private readonly tags: TagsService) {}

  /** Of all spaces of this person, with the number of items. */
  @Get()
  async list(@Req() req: AuthenticatedRequest): Promise<{ items: Tag[] }> {
    return { items: await this.tags.list(req.auth!.userId) };
  }

  @Post()
  create(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<TagRef> {
    return this.tags.create(req.auth!.userId, body);
  }

  @Post('assign')
  @HttpCode(204)
  assign(@Req() req: AuthenticatedRequest, @Body() body: unknown): Promise<void> {
    return this.tags.assign(req.auth!.userId, body);
  }

  @Patch(':id')
  rename(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string, @Body() body: unknown): Promise<TagRef> {
    return this.tags.rename(req.auth!.userId, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Req() req: AuthenticatedRequest, @Param('id', IdPipe) id: string): Promise<void> {
    return this.tags.remove(req.auth!.userId, id);
  }
}

/** Other views of the files. */
@ApiTags('Library')
@UseGuards(SessionGuard)
@Controller('api/v1')
export class LibraryController {
  constructor(@Inject(SearchService) private readonly finder: SearchService) {}

  @Get('notes')
  notes(@Req() req: AuthenticatedRequest): Promise<{ items: NoteItem[]; incomplete: boolean }> {
    return this.finder.notes(req.auth!.userId);
  }
  @Get('photos/timeline')
  timeline(@Req() req: AuthenticatedRequest, @Query() query: unknown): Promise<Timeline> {
    return this.finder.timeline(req.auth!.userId, query);
  }
  @Get('media')
  media(@Req() req: AuthenticatedRequest, @Query() query: unknown): Promise<{ items: SearchHit[]; hasMore: boolean }> {
    return this.finder.media(req.auth!.userId, query);
  }
  @Get('activity')
  @RateLimit({ max: 120, windowSeconds: 60 })
  activity(@Req() req: AuthenticatedRequest, @Query() query: unknown): Promise<ActivityList> {
    return this.finder.activity(req.auth!.userId, query);
  }
}
