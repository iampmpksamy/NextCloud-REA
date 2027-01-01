import fs from 'node:fs/promises';
import { Inject, Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database, type Queryable } from '../../database/database.service';
import { contentPath } from './blob-store';
import { EXIF_BYTES, takenAt } from './exif';

const WITH_TIME = `v.mime_type IN ('image/jpeg', 'image/heic')`;
const AT_ONCE = 50;
const SWEEP_MS = 10 * 60_000;

/** For new content, in the transaction that brings it. */
export async function lookLater(tx: Queryable, versionId: string): Promise<void> {
  await tx.query(`INSERT INTO pictures (hash) SELECT v.blob_hash FROM versions v WHERE v.id = $1 AND ${WITH_TIME} ON CONFLICT DO NOTHING`, [versionId]);
}

/** Finds out when pictures were taken. Runs in the worker. Until then the timeline takes the date of the file. */
@Injectable()
export class PicturesService implements OnApplicationShutdown {
  private readonly logger = new Logger('Pictures');
  private stopping = false;
  private swept = 0;

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Database) private readonly db: Database
  ) {}

  async run(): Promise<void> {
    while (!this.stopping) {
      let wait = 2000;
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
  }
  onApplicationShutdown(): void {
    this.stop();
  }

  /** Those that nobody has noted: from before this was there, or after a restore. */
  async sweep(): Promise<void> {
    await this.db.query(
      `INSERT INTO pictures (hash) SELECT DISTINCT v.blob_hash FROM versions v JOIN nodes n ON n.version_id = v.id
       WHERE ${WITH_TIME} AND NOT EXISTS (SELECT 1 FROM pictures p WHERE p.hash = v.blob_hash) ON CONFLICT DO NOTHING`
    );
    this.swept = Date.now();
  }

  /** Some that wait. False: there are none. */
  async step(): Promise<boolean> {
    const rows = await this.db.query(
      `UPDATE pictures SET retry_at = NOW() + INTERVAL '10 minutes' WHERE hash IN (
         SELECT hash FROM pictures WHERE read_at IS NULL AND retry_at <= NOW() ORDER BY retry_at LIMIT ${AT_ONCE} FOR UPDATE SKIP LOCKED) RETURNING hash`
    );
    for (const r of rows) {
      if (this.stopping) return false;
      const hash = String(r['hash']);
      let taken: string | null;
      try {
        taken = takenAt(await this.beginning(hash));
      } catch (err) {
        // Deleted meanwhile, or the disk does not answer. Later again.
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.logger.warn(`Not read: ${hash.slice(0, 12)}: ${err instanceof Error ? err.message : 'unknown error'}`);
        continue;
      }
      await this.db.query('UPDATE pictures SET taken_at = $2::timestamp, read_at = NOW() WHERE hash = $1', [hash, taken]);
    }
    return rows.length > 0;
  }

  private async beginning(hash: string): Promise<Buffer> {
    const file = await fs.open(contentPath(this.config.dataDir, hash), 'r');
    try {
      const data = Buffer.alloc(EXIF_BYTES);
      const { bytesRead } = await file.read(data, 0, EXIF_BYTES, 0);
      return data.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
  }
}
