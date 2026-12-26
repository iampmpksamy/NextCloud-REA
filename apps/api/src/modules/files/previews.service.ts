import fs from 'node:fs/promises';
import path from 'node:path';
import { HttpStatus, Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { hasPreview } from '@dainas/shared-types';
import { fail } from '../../common/errors';
import { type Answer, HelperProcesses, NotStarted } from '../../common/helper-process';
import { Turns } from '../../common/turns';
import { BlobStore } from './blob-store';
import { FilesService } from './files.service';

const AT_ONCE = 3;
const MINUTE = 60_000;
const MOST_REMEMBERED = 10_000;

/** Small pictures for lists. Made when somebody first looks, kept beside the content, and never in a backup. */
@Injectable()
export class PreviewsService implements OnApplicationShutdown {
  private readonly logger = new Logger(PreviewsService.name);
  /** One is always left for somebody else. */
  private readonly turns = new Turns(AT_ONCE - 1, AT_ONCE, 200);
  readonly helpers = new HelperProcesses<{ data: Uint8Array }>(path.join(__dirname, `picture-process${path.extname(__filename)}`), 20_000);
  /** Not tried again until then. */
  private readonly unreadable = new Map<string, number>();
  private offUntil = 0;
  private failedStarts = 0;

  constructor(
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(BlobStore) private readonly blobs: BlobStore
  ) {}

  /** `known`: what the reader has already. `gone`: nobody waits for the answer any more. */
  async get(userId: string, id: string, known: string | undefined, gone: () => boolean): Promise<{ etag: string; data: Buffer | null }> {
    let { hash, etag } = await this.contentOf(userId, id);
    if (known === etag) return { etag, data: null };
    const there = await this.blobs.readPreview(hash);
    if (there) return { etag, data: there };
    return this.turns.run(userId, async () => {
      if (gone()) this.none();
      ({ hash, etag } = await this.contentOf(userId, id)); // Much can have changed while this was waiting
      return { etag, data: (await this.blobs.readPreview(hash)) ?? (await this.make(hash)) };
    });
  }

  private async contentOf(userId: string, id: string): Promise<{ hash: string; etag: string }> {
    const { item } = await this.files.openContent(userId, id);
    return hasPreview(item) ? { hash: item.sha256!, etag: `"${item.sha256}-1"` } : this.none();
  }

  private none(): never {
    fail(HttpStatus.UNSUPPORTED_MEDIA_TYPE, 'NO_PREVIEW', 'There is no small picture of this file.');
  }

  private async make(hash: string): Promise<Buffer> {
    if (Date.now() < this.offUntil || (this.unreadable.get(hash) ?? 0) > Date.now()) this.none();
    const content = this.blobs.contentPath(hash);
    let answer: Answer<{ data: Uint8Array }>;
    let forMs = MINUTE; // The machine may have been busy, or short of memory
    try {
      answer = await this.ask(content);
      if ('error' in answer && (await fs.stat(content).then(() => true, () => false))) forMs = 60 * MINUTE;
    } catch (err) {
      answer = { error: err instanceof Error ? err.message : 'unknown error' };
    }
    if (!('data' in answer)) {
      if (this.helpers.stopped || Date.now() < this.offUntil) this.none();
      this.logger.warn(`No small picture of ${hash.slice(0, 12)}: ${'error' in answer ? answer.error.split('\n')[0] : 'no answer'}`);
      if (this.unreadable.size >= MOST_REMEMBERED) this.unreadable.clear();
      this.unreadable.set(hash, Date.now() + forMs);
      this.none();
    }
    const data = Buffer.from(answer.data);
    // Without it, the picture is only made again next time
    await this.blobs.savePreview(hash, data).catch((err: unknown) => this.logger.warn(`A small picture was not saved: ${err instanceof Error ? err.message : 'unknown error'}`));
    return data;
  }

  private async ask(file: string): Promise<Answer<{ data: Uint8Array }>> {
    try {
      const answer = await this.helpers.ask(file);
      this.failedStarts = 0;
      return answer;
    } catch (err) {
      // For example a processor that the library does not know. Everything else goes on without small pictures.
      if (err instanceof NotStarted && !this.helpers.stopped) {
        this.failedStarts += 1;
        const pause = this.failedStarts < 3 ? MINUTE : 60 * MINUTE;
        this.offUntil = Date.now() + pause;
        this.logger.error(`The process for small pictures does not start. Trying again in ${pause / MINUTE} min.`);
      }
      throw err;
    }
  }

  onApplicationShutdown(): void {
    this.helpers.stop();
  }
}
