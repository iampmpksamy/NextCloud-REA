import path from 'node:path';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { HelperProcesses, NotStarted } from '../../common/helper-process';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database, type Queryable } from '../../database/database.service';
import { contentPath } from './blob-store';

/** A query part: which files can have words inside. Whether that is so, the reader finds out. */
const WITH_WORDS = `v.mime_type ~ '^text/|json|xml|pdf|opendocument'`;
const MOST_TRIES = 2;
const SWEEP_MS = 10 * 60_000;

/** For new content, in the transaction that brings it. Content that gave no words before may have been damaged. */
export async function readLater(tx: Queryable, versionId: string): Promise<void> {
  await tx.query(
    `INSERT INTO texts (hash) SELECT v.blob_hash FROM versions v WHERE v.id = $1 AND ${WITH_WORDS}
     ON CONFLICT (hash) DO UPDATE SET read_at = NULL, tries = 0, queued_at = NOW() WHERE texts.words IS NULL`,
    [versionId]
  );
}

/** Finds the words in files, one after the other, for the search. Runs in the worker, also beside a long backup. */
@Injectable()
export class TextsService implements OnApplicationShutdown {
  private readonly logger = new Logger('Texts');
  readonly helpers = new HelperProcesses<{ words: string[] }>(path.join(__dirname, `text-process${path.extname(__filename)}`), 30_000);
  private stopping = false;
  private swept = 0;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Database) private readonly db: Database
  ) {}

  async run(): Promise<void> {
    while (!this.stopping) {
      let wait = 1000;
      try {
        if (Date.now() - this.swept > SWEEP_MS) await this.sweep();
        if (await this.step()) wait = 0;
      } catch (err) {
        if (this.stopping) return;
        this.logger.warn(`Will try again in a minute: ${err instanceof Error ? err.message : 'unknown error'}`);
        wait = 60_000;
      }
      for (const end = Date.now() + wait; !this.stopping && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
    }
  }

  stop(): void {
    this.stopping = true;
    this.helpers.stop();
  }

  onApplicationShutdown(): void {
    this.stop();
  }

  /** What nobody has noted: after an update, a restore, or when a file got another ending. */
  async sweep(): Promise<void> {
    await this.db.query(
      `INSERT INTO texts (hash, queued_at) SELECT b.hash, b.created_at FROM blobs b
       WHERE NOT EXISTS (SELECT 1 FROM texts t WHERE t.hash = b.hash) AND EXISTS (SELECT 1 FROM versions v JOIN nodes n ON n.version_id = v.id WHERE v.blob_hash = b.hash AND ${WITH_WORDS})
       ON CONFLICT DO NOTHING`
    );
    this.swept = Date.now();
  }

  /** The newest file that waits. False: there is none. */
  async step(): Promise<boolean> {
    // Counted before, so that content which ends the whole worker is not tried for ever
    const [next] = await this.db.query(
      `UPDATE texts SET tries = tries + 1 WHERE hash = (SELECT hash FROM texts WHERE read_at IS NULL ORDER BY queued_at DESC LIMIT 1) RETURNING hash, tries`
    );
    if (!next) return false;
    const hash = String(next['hash']);
    let words: string[] | null = null;
    if (Number(next['tries']) <= MOST_TRIES) {
      try {
        const answer = await this.helpers.ask(contentPath(this.config.dataDir, hash));
        if ('words' in answer) words = answer.words;
        else this.logger.log(`No words in ${hash.slice(0, 12)}: ${answer.error.split('\n')[0]}`);
      } catch (err) {
        if (this.stopping || err instanceof NotStarted) {
          await this.db.query('UPDATE texts SET tries = tries - 1 WHERE hash = $1', [hash]);
          if (this.stopping) return false;
          throw err;
        }
        this.logger.warn(`Not read: ${hash.slice(0, 12)}: ${err instanceof Error ? err.message : 'unknown error'}`);
        return true; // Once more
      }
    }
    await this.db.query('UPDATE texts SET words = array_to_tsvector($2::text[]), read_at = NOW() WHERE hash = $1', [hash, words?.length ? words : null]);
    return true;
  }
}
