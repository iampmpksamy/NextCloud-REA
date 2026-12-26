import { type ChildProcess, fork } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { HttpStatus, Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { hasPreview } from '@dainas/shared-types';
import { fail } from '../../common/errors';
import { Turns } from '../../common/turns';
import { BlobStore } from './blob-store';
import { FilesService } from './files.service';

const AT_ONCE = 3;
const IDLE_MS = 60_000;
const MINUTE = 60_000;
const MOST_REMEMBERED = 10_000;

/** Memory in KiB. A file of some hundred kilobytes can ask for any amount, faster than anybody could watch it. */
const MOST_MEMORY = 600_000;
const FLAGS = ['--no-warnings'];
const START =
  process.platform === 'linux'
    ? { execPath: '/bin/sh', execArgv: ['-c', `ulimit -c 0 && ulimit -d ${MOST_MEMORY} && exec "$0" "$@"`, process.execPath, ...FLAGS] }
    : { execArgv: FLAGS };

type Answer = { ready: true } | { data: Uint8Array } | { error: string };
interface Helper {
  child: ChildProcess;
  idle?: ReturnType<typeof setTimeout>;
}

/** Small pictures for lists. Made when somebody first looks, kept beside the content, and never in a backup. */
@Injectable()
export class PreviewsService implements OnApplicationShutdown {
  private readonly logger = new Logger(PreviewsService.name);
  /** One is always left for somebody else. */
  private readonly turns = new Turns(AT_ONCE - 1, AT_ONCE, 200);
  private readonly resting: Helper[] = [];
  private readonly all = new Set<ChildProcess>();
  /** Not tried again until then. */
  private readonly unreadable = new Map<string, number>();
  private offUntil = 0;
  private failedStarts = 0;
  private stopped = false;
  /** Tests change these two. */
  withinMs = 20_000;
  program = path.join(__dirname, `picture-process${path.extname(__filename)}`);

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
    let answer: Answer;
    let forMs = MINUTE; // The machine may have been busy, or short of memory
    try {
      answer = await this.ask(content);
      if ('error' in answer && (await fs.stat(content).then(() => true, () => false))) forMs = 60 * MINUTE;
    } catch (err) {
      answer = { error: err instanceof Error ? err.message : 'unknown error' };
    }
    if (!('data' in answer)) {
      if (this.stopped || Date.now() < this.offUntil) this.none();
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

  private async ask(file: string): Promise<Answer> {
    const helper = this.resting.pop() ?? (await this.start());
    clearTimeout(helper.idle);
    const answer = this.next(helper.child);
    helper.child.send({ file }, () => undefined); // If this fails, the process has ended, and `answer` says so
    const given = await answer; // Without an answer the process is gone
    helper.idle = setTimeout(() => {
      this.resting.splice(this.resting.indexOf(helper), 1);
      helper.child.kill('SIGKILL');
    }, IDLE_MS);
    helper.idle.unref();
    this.resting.push(helper);
    return given;
  }

  private async start(): Promise<Helper> {
    // Nothing of the settings of the server, above all not the password of the database
    const child = fork(this.program, [], { env: {}, ...START, serialization: 'advanced', stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    this.all.add(child);
    child.once('exit', () => {
      this.all.delete(child);
      const i = this.resting.findIndex((h) => h.child === child);
      if (i >= 0) clearTimeout(this.resting.splice(i, 1)[0]!.idle);
    });
    child.on('error', () => undefined); // Told by `next`
    try {
      await this.next(child);
      this.failedStarts = 0;
      return { child };
    } catch (err) {
      // For example a processor that the library does not know. Everything else goes on without small pictures.
      if (!this.stopped) {
        this.failedStarts += 1;
        const pause = this.failedStarts < 3 ? MINUTE : 60 * MINUTE;
        this.offUntil = Date.now() + pause;
        this.logger.error(`The process for small pictures does not start. Trying again in ${pause / MINUTE} min.`);
      }
      throw err;
    }
  }

  /** The next message. Too late, or ended without one: an error, and the process is gone. */
  private next(child: ChildProcess): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const done = (act: () => void) => {
        clearTimeout(timer);
        child.off('message', onMessage).off('exit', onEnd).off('error', onEnd);
        act();
      };
      const onMessage = (message: unknown) => done(() => resolve(message as Answer));
      const onEnd = () => done(() => reject(new Error('The process that makes them has ended.')));
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        done(() => reject(new Error('It took too long.')));
      }, this.withinMs);
      child.on('message', onMessage).on('exit', onEnd).on('error', onEnd);
      if (this.stopped || child.exitCode !== null || child.signalCode !== null) onEnd();
    });
  }

  onApplicationShutdown(): void {
    this.stopped = true;
    for (const { idle } of this.resting) clearTimeout(idle);
    for (const child of this.all) child.kill('SIGKILL');
  }
}
