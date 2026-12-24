import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { type Archive, StartArchiveSchema } from '@dainas/shared-types';
import type { Request, Response } from 'express';
import { notFound } from '../../common/errors';
import { Turns } from '../../common/turns';
import { BlobStore } from './blob-store';
import { attachment } from './content';
import { FilesService, MOST_ITEMS, numberedName, type TreeEntry } from './files.service';
import { Zip } from './zip';

const VALID_FOR = 10 * 60_000;
const MOST_TICKETS = 2000;

/** Several items, or a folder with everything inside, as one download. */
@Injectable()
export class ArchiveService {
  private readonly logger = new Logger(ArchiveService.name);
  private readonly turns = new Turns(1, 2);
  /** In memory: a restart only means that the person clicks again. Access is checked again when it is used. */
  private readonly tickets = new Map<string, { userId: string; ids: string[]; name: string; until: number }>();

  constructor(
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(BlobStore) private readonly blobs: BlobStore
  ) {}

  /** Everything that can go wrong is told here, where the page can show it. A download cannot say much. */
  async start(userId: string, body: unknown): Promise<Archive> {
    const { ids } = StartArchiveSchema.parse(body);
    const entries = await this.collect(userId, ids);
    const only = ids.length === 1 ? entries[0]!.path.replace(/\/$/, '') : 'Files';
    const now = Date.now();
    for (const [token, t] of this.tickets) if (t.until < now || this.tickets.size >= MOST_TICKETS) this.tickets.delete(token);
    const token = crypto.randomBytes(24).toString('base64url');
    const name = `${only}.zip`;
    this.tickets.set(token, { userId, ids, name, until: now + VALID_FOR });
    return { token, name, files: entries.filter((e) => e.hash).length, bytes: entries.reduce((sum, e) => sum + e.size, 0) };
  }

  async send(req: Request, res: Response, userId: string, token: string): Promise<void> {
    const ticket = this.tickets.get(token);
    if (!ticket || ticket.userId !== userId || ticket.until < Date.now()) notFound('This download has expired. Start it again.');
    await this.write(req, res, ticket.name, await this.collect(userId, ticket.ids));
  }

  async sendPublic(req: Request, res: Response, rootId: string, id: string): Promise<void> {
    const entries = await this.turns.run(rootId, () => this.files.publicTree(rootId, id));
    await this.write(req, res, `${entries[0]!.path.split('/')[0]!}.zip`, entries);
  }

  private collect(userId: string, ids: string[]): Promise<TreeEntry[]> {
    return this.turns.run(userId, () => this.collectNow(userId, ids));
  }

  private async collectNow(userId: string, ids: string[]): Promise<TreeEntry[]> {
    const all: TreeEntry[] = [];
    const taken = new Set<string>();
    for (const id of ids) {
      const tree = await this.files.tree(userId, id);
      if (all.length + tree.length > MOST_ITEMS) this.files.tooMany();
      // Chosen from different folders, two can have the same name
      const own = tree[0]!.path.replace(/\/$/, '');
      let name = own;
      for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = numberedName(own, n, tree[0]!.hash !== null);
      taken.add(name.toLowerCase());
      for (const e of tree) all.push(name === own ? e : { ...e, path: name + e.path.slice(own.length) });
    }
    return all;
  }

  private async write(req: Request, res: Response, name: string, entries: TreeEntry[]): Promise<void> {
    const zip = new Zip(entries);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', attachment(name));
    res.setHeader('Content-Length', String(zip.size));
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const source = Readable.from(zip.stream((hash, size) => this.blobs.open(hash, size, 0, size - 1)), { objectMode: false });
    await pipeline(source, res).catch((err: NodeJS.ErrnoException) => {
      // Less than was announced: the browser shows a failed download, never half an archive as a good one
      if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE') this.logger.warn(`A download of several files broke off: ${err.message}`);
      res.destroy();
    });
  }
}
