import path from 'node:path';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { HelperProcesses, NotStarted } from '../../common/helper-process';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database, type Queryable } from '../../database/database.service';
import { contentPath } from './blob-store';

/** A query part: which files can have words inside. Whether that is so, the reader finds out. */
const WITH_WORDS = `v.mime_type ~ '^text/|json|xml|pdf|opendocument' AND v.mime_type NOT LIKE 'image/%'`;
/** One more whenever the reader finds something that it did not find before. */
const READER = 1;
const MOST_TRIES = 2;
const SWEEP_MS = 10 * 60_000;
const SWEEP_AT_ONCE = 5000;
type Reading = { words: string[] } | { trouble: string };

/** For new content, in the transaction that brings it. Content that gave no words before may have been damaged. */
export async function readLater(tx: Queryable, versionId: string): Promise<void> {
  await tx.query(
    `INSERT INTO texts (hash) SELECT v.blob_hash FROM versions v WHERE v.id = $1 AND ${WITH_WORDS}
     ON CONFLICT (hash) DO UPDATE SET read_at = NULL, tries = 0, retry_at = '-infinity', queued_at = clock_timestamp() WHERE texts.words IS NULL`,
    [versionId]
  );
}

/** Finds the words in files, one after the other, for the search. Runs in the worker, also beside a long backup. */
@Injectable()
export class TextsService implements OnApplicationShutdown {
  private readonly logger = new Logger('Texts');
  readonly helpers = new HelperProcesses<Reading>(path.join(__dirname, `text-process${path.extname(__filename)}`), 30_000);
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

  /** What nobody has noted: after an update, a restore, or when a file got another ending. In small steps, so that nobody waits. */
  async sweep(): Promise<void> {
    await this.db.query(`UPDATE texts SET read_at = NULL, tries = 0, retry_at = '-infinity' WHERE read_at IS NOT NULL AND reader IS DISTINCT FROM $1`, [READER]);
    for (let last = ''; !this.stopping; ) {
      const next = await this.db.tx(async (tx) => {
        await tx.query('SET LOCAL enable_seqscan = off'); // Before the first statistics, the database expects empty tables
        const { rows } = await tx.query('SELECT MAX(hash) AS last FROM (SELECT hash FROM blobs WHERE hash > $1 ORDER BY hash LIMIT $2) b', [last, SWEEP_AT_ONCE]);
        if (!rows[0]!['last']) return null;
        await tx.query(
          `INSERT INTO texts (hash, queued_at) SELECT b.hash, b.created_at FROM blobs b
           WHERE b.hash > $1 AND b.hash <= $2 AND NOT EXISTS (SELECT 1 FROM texts t WHERE t.hash = b.hash)
             AND EXISTS (SELECT 1 FROM versions v JOIN nodes n ON n.version_id = v.id WHERE v.blob_hash = b.hash AND ${WITH_WORDS})
           ON CONFLICT DO NOTHING`,
          [last, rows[0]!['last']]
        );
        return String(rows[0]!['last']);
      });
      if (next === null) break;
      last = next;
    }
    this.swept = Date.now();
  }

  /** The newest file that waits. False: there is none. */
  async step(): Promise<boolean> {
    // Counted before, so that content which ends the whole worker is not tried for ever. The time keeps other workers away.
    const [next] = await this.db.query(
      `UPDATE texts SET tries = tries + 1, retry_at = NOW() + INTERVAL '2 minutes' WHERE hash = (
         SELECT hash FROM texts WHERE read_at IS NULL AND retry_at <= NOW() ORDER BY queued_at DESC LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING hash, tries, queued_at::text AS queued`
    );
    if (!next) return false;
    const hash = String(next['hash']);
    const again = (wait: string, counts: boolean) =>
      this.db.query(`UPDATE texts SET tries = tries - $2, retry_at = NOW() + $3::interval WHERE hash = $1`, [hash, counts ? 0 : 1, wait]);
    let words: string[] | null = null;
    if (Number(next['tries']) <= MOST_TRIES) {
      let answer;
      try {
        answer = await this.helpers.ask(contentPath(this.config.dataDir, hash));
      } catch (err) {
        if (this.stopping || err instanceof NotStarted) {
          await again('0', false);
          if (this.stopping) return false;
          throw err;
        }
        this.logger.warn(`Not read: ${hash.slice(0, 12)}: ${err instanceof Error ? err.message : 'unknown error'}`);
        await again('10 minutes', true); // The machine may only be busy now
        return true;
      }
      if ('trouble' in answer) {
        this.logger.warn(`Not read, trying again in an hour: ${answer.trouble}`);
        await again('1 hour', false);
        return true;
      }
      if ('words' in answer) words = answer.words;
      else this.logger.log(`No words in ${hash.slice(0, 12)}: ${answer.error.split('\n')[0]}`);
    }
    // Not if it was deleted and came again meanwhile
    await this.db.query('UPDATE texts SET words = array_to_tsvector($2::text[]), read_at = NOW(), reader = $3 WHERE hash = $1 AND queued_at = $4::timestamptz', [
      hash, words?.length ? words : null, READER, next['queued']
    ]);
    return true;
  }
}
