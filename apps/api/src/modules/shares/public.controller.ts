import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Injectable, Param, Post, Query, Req, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { type FileItem, type PublicItem, type PublicLink, type PublicListing, UnlockLinkSchema } from '@dainas/shared-types';
import { hashToken, safeEqual, verifyPassword } from '../../common/crypto.util';
import { BeforeSignIn } from '../../common/csrf.guard';
import { fail, notFound } from '../../common/errors';
import { IdPipe } from '../../common/id.pipe';
import { RateLimit } from '../../common/rate-limit.guard';
import { ServerKey } from '../../common/server-key';
import { readCookie } from '../../common/session-credential';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database } from '../../database/database.service';
import { ArchiveService } from '../files/archive.service';
import { sendContent } from '../files/content';
import { type Content, FilesService } from '../files/files.service';
import { SharesService } from './shares.service';

type Row = Record<string, unknown>;
const OPEN_FOR = 60 * 60_000;
/** The same answer for every reason, so that nobody learns whether there ever was something. */
const GONE = 'This link does not work. It may have ended, or it was typed wrongly. Ask the person who sent it.';

const forGuests = (i: FileItem): PublicItem => ({ id: i.id, name: i.name, kind: i.kind, size: i.size, modifiedAt: i.modifiedAt });
/** "Tom Okafor" becomes "Tom O." */
export const shortName = (name: string) => {
  const parts = name.trim().split(/\s+/);
  return parts.length < 2 ? parts[0]! : `${parts[0]} ${[...parts.at(-1)!][0]!.toUpperCase()}.`;
};

/** For everybody who has a link. No account, and nothing but the shared item. */
@Injectable()
export class PublicService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(SharesService) private readonly shares: SharesService,
    @Inject(ArchiveService) private readonly archives: ArchiveService,
    @Inject(ServerKey) private readonly key: ServerKey,
    @Inject(APP_CONFIG) private readonly config: AppConfig
  ) {}

  private async find(token: string): Promise<Row> {
    const [r] = /^[\w-]{32}$/.test(token)
      ? await this.db.query(
          `SELECT h.*, u.display_name FROM shares h JOIN users u ON u.id = h.created_by AND u.disabled_at IS NULL
           WHERE h.token_hash = $1 AND h.kind = 'link' AND (h.expires_at IS NULL OR h.expires_at > NOW())`,
          [hashToken(token)]
        )
      : [];
    if (!r || !(await this.shares.policy()).links) notFound(GONE);
    return r;
  }

  private cookieName = (share: Row) => `dainas_link_${String(share['id']).slice(0, 8)}`;
  /** Ends when the password is changed, because its hash is part of it. */
  private proof = (share: Row, until: number) => `${until}.${this.key.mac('link', `${String(share['id'])} ${String(share['password_hash'])} ${until}`)}`;

  private isOpen(req: Request, share: Row): boolean {
    if (share['password_hash'] === null) return true;
    const sent = readCookie(req, this.cookieName(share)) ?? '';
    const until = Number(sent.split('.')[0]);
    return until > Date.now() && safeEqual(sent, this.proof(share, until));
  }

  private async open(req: Request, token: string): Promise<Row> {
    const share = await this.find(token);
    if (!this.isOpen(req, share)) fail(HttpStatus.UNAUTHORIZED, 'LINK_LOCKED', 'Enter the password of this link.');
    return share;
  }

  private gone = (): never => notFound(GONE);

  async look(req: Request, token: string): Promise<PublicLink> {
    const share = await this.find(token);
    const item = await this.files.publicItem(String(share['node_id']), String(share['node_id'])).catch(this.gone);
    if (!this.isOpen(req, share)) return { locked: true };
    const expiresAt = share['expires_at'] as Date | null;
    return { locked: false, item: forGuests(item), by: shortName(String(share['display_name'])), expiresAt: expiresAt && expiresAt.toISOString() };
  }

  async unlock(res: Response, token: string, body: unknown): Promise<void> {
    const { password } = UnlockLinkSchema.parse(body);
    const share = await this.find(token);
    if (share['password_hash'] === null) return;
    if (!(await verifyPassword(password, String(share['password_hash'])))) fail(HttpStatus.FORBIDDEN, 'WRONG_PASSWORD', 'This password is not right.');
    const cookie = { httpOnly: true, sameSite: 'strict', secure: this.config.sessionCookieSecure, path: '/api/v1/public', maxAge: OPEN_FOR } as const;
    res.cookie(this.cookieName(share), this.proof(share, Date.now() + OPEN_FOR), cookie);
  }

  async folder(req: Request, token: string, folder: string | null): Promise<PublicListing> {
    const root = String((await this.open(req, token))['node_id']);
    const { path, items } = await this.files.publicFolder(root, folder ?? root).catch((err: { status?: number }) => {
      throw err.status === 404 && !folder ? this.gone() : err;
    });
    return { path: path.map(({ id, name }) => ({ id, name })), items: items.map(forGuests) };
  }

  async content(req: Request, token: string, id: string): Promise<Content> {
    return this.files.publicContent(String((await this.open(req, token))['node_id']), id);
  }

  async archive(req: Request, res: Response, token: string, id: string): Promise<void> {
    await this.archives.sendPublic(req, res, String((await this.open(req, token))['node_id']), id);
  }
}

const READ = { max: 600, windowSeconds: 60 };

@ApiTags('Public links')
@Controller('api/v1/public/:token')
export class PublicController {
  constructor(@Inject(PublicService) private readonly links: PublicService) {}

  @Get()
  @RateLimit(READ)
  look(@Req() req: Request, @Res({ passthrough: true }) res: Response, @Param('token') token: string): Promise<PublicLink> {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    return this.links.look(req, token);
  }

  /** The password travels in the body, never in an address. */
  @Post('unlock')
  @HttpCode(204)
  @BeforeSignIn()
  /** For each link and address. The limit for all addresses together is high, so that nobody can lock out the others. */
  @RateLimit({ max: 20, windowSeconds: 60, apart: ['token'], sharedBy: { params: ['token'], fields: [], max: 1000 } })
  async unlock(@Res({ passthrough: true }) res: Response, @Param('token') token: string, @Body() body: unknown): Promise<void> {
    await this.links.unlock(res, token, body);
  }

  @Get('files')
  @RateLimit(READ)
  folder(@Req() req: Request, @Param('token') token: string, @Query('folder') folder?: string): Promise<PublicListing> {
    return this.links.folder(req, token, folder ? String(folder).toLowerCase() : null);
  }

  @Get('files/:id/content')
  @RateLimit(READ)
  async content(@Req() req: Request, @Res() res: Response, @Param('token') token: string, @Param('id', IdPipe) id: string): Promise<void> {
    const content = await this.links.content(req, token, id);
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    await sendContent(req, res, content);
  }

  @Get('files/:id/pdf')
  @RateLimit(READ)
  async pdf(@Req() req: Request, @Res() res: Response, @Param('token') token: string, @Param('id', IdPipe) id: string): Promise<void> {
    const content = await this.links.content(req, token, id);
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    await sendContent(req, res, content, true);
  }

  /** The item with everything inside, as a ZIP file. */
  @Get('files/:id/archive')
  @RateLimit({ max: 30, windowSeconds: 60 })
  async archive(@Req() req: Request, @Res() res: Response, @Param('token') token: string, @Param('id', IdPipe) id: string): Promise<void> {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    await this.links.archive(req, res, token, id);
  }
}
