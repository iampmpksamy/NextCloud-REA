import crypto from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Pool, type PoolClient } from 'pg';
import type { CopyChange, CopyConsequences, CopyDetails } from '@dainas/shared-types';
import { hashPassword, newToken } from '../../common/crypto.util';
import { syncDirectory } from '../../common/sync-directory';
import { SERVER_GATE, STILL_THERE } from '../../database/database.service';
import { migrateUp } from '../../database/migrator';
import { restoreRows, tablesInOrder } from '../../database/snapshot';
import { previewPath } from '../files/blob-store';
import { type Backup, BackupError, InterruptedError } from './backup';
import { DamagedBackupError } from './format';
import { BACKUP_LOCK, BACKUP_RUNNING } from './lock';
import { lockHash, neededElsewhere, SCHEMA, type Side } from './sides';

type Say = (text: string) => void;
export const SIDE_SETTING: Record<Side, string> = { copy: 'restored_copy', replaced: 'replaced_server' };
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** The files of the server. They come from the copy. */
const FILE_TABLES = ['blobs', 'node_tags', 'nodes', 'pictures', 'tags', 'texts', 'versions'];
/** Never taken over by anybody: everyone signs in again, other apps get new passwords, begun uploads start again, and devices compare all files. */
const SHORT_LIVED = ['app_passwords', 'departures', 'device_logins', 'locks', 'sessions', 'tickets', 'uploads'];
/** Taken over from the running server with special care. All other tables are taken over whole. */
const PEOPLE_TABLES = ['board_lists', 'boards', 'card_people', 'cards', 'collections', 'entries', 'favourites', 'gone_entries', 'users', 'spaces', 'memberships', 'notifications', 'shares', 'talk_members', 'talk_messages', 'talk_rooms'];

export interface SideNote {
  /** 'making' and 'deleting' without a running job: it was interrupted. */
  state: 'making' | 'ready' | 'deleting';
  /** Of the backup. */
  name: string;
  backupFrom: string;
  /** Made by the clock to prove the backup, and deleted afterwards. */
  test: boolean;
  madeAt: string;
  files: number;
  bytes: number;
  people: number;
  seconds: number;
  /** Damaged or missing on the running server, and brought back from the backup. */
  repaired: number;
  /** Of those, not told to anybody yet. Survives an interruption. */
  untold: number;
  /** Content of this state that is right neither here nor in the backup. */
  missing: string[];
  /** Files that the running server itself lacks, seen when this was made. */
  missingOnServer: number;
}
/** With more, the backup is not worth looking at. */
const MOST_MISSING = 1000;

/** A query part: what people see in this state. What lies in a folder in the trash is not marked itself. */
const open = (name: string, schema: string) =>
  `${name} AS (SELECT id, kind, space_id, version_id FROM ${schema}.nodes WHERE parent_id IS NULL AND trashed_at IS NULL AND purged_at IS NULL
     UNION ALL SELECT n.id, n.kind, n.space_id, n.version_id FROM ${schema}.nodes n JOIN ${name} ON n.parent_id = ${name}.id WHERE n.trashed_at IS NULL AND n.purged_at IS NULL)`;

/** Restores a backup beside the running server, and puts it in its place. */
export class Copies {
  /** Called whenever something moves. */
  tick: () => void = () => undefined;
  stopping = false;

  constructor(
    private readonly pool: Pool,
    private readonly dataDir: string,
    private readonly reservedBytes = 0
  ) {}

  private goOn(): void {
    if (this.stopping) throw new InterruptedError('Interrupted because the server stopped.');
    this.tick();
  }

  private file(hash: string): string {
    return path.join(this.dataDir, 'blobs', hash.slice(0, 2), hash.slice(2, 4), hash);
  }

  async note(side: Side): Promise<SideNote | null> {
    const { rows } = await this.pool.query<{ value: string }>('SELECT value FROM settings WHERE key = $1', [SIDE_SETTING[side]]);
    return rows[0] ? (JSON.parse(rows[0].value) as SideNote) : null;
  }

  private async save(side: Side, note: SideNote): Promise<void> {
    await this.pool.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [SIDE_SETTING[side], JSON.stringify(note)]);
  }

  /** Connections that see only this schema, so that the same code works on it as on the server. */
  private async within<T>(side: Side, work: (pool: Pool) => Promise<T>): Promise<T> {
    const { options } = this.pool as unknown as { options: Record<string, unknown> };
    // The password is hidden from being copied with the rest
    const pool = new Pool({ ...options, password: options['password'] as string | undefined, max: 2, options: `${STILL_THERE} -c search_path=${SCHEMA[side]}` });
    pool.on('error', () => undefined);
    try {
      return await work(pool);
    } finally {
      await pool.end();
    }
  }

  /** While nothing is deleted for good, and no backup is running. */
  private async locked<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    client.on('error', () => undefined);
    try {
      const { rows } = await client.query<{ free: boolean }>('SELECT pg_try_advisory_lock($1) AS free', [BACKUP_RUNNING]);
      if (!rows[0]!.free) throw new BackupError('A backup is running. Try again when it is finished.');
      await client.query(`SET lock_timeout = '10min'`);
      await client.query('SELECT pg_advisory_lock($1)', [BACKUP_LOCK]).catch(() => {
        throw new BackupError('The clean-up of deleted files did not end. Try again later.');
      });
      return await work(client);
    } finally {
      client.release(true); // Ends the connection, and with it both locks
    }
  }

  // ── Making a copy ──

  /**
   * The rows first, then every file: read from the backup to its end, and compared on the server. What
   * the server lacks or holds damaged is written from the backup. So this also proves the running server.
   */
  async make(backup: Backup, name: string, test: boolean, say: Say = () => undefined): Promise<SideNote> {
    const started = Date.now();
    const { repo, contents, head, rest } = await backup.source(name);
    const old = await this.note('copy');
    if (old?.state === 'ready' && !old.test) throw new BackupError('There is a restored copy already. Delete it first.');
    // The same one goes on after an interruption. Another one is cleared away, with what it brought.
    if (old && (old.name !== name || old.state !== 'making')) await this.remove('copy');

    let need = 0;
    for (const c of contents) {
      this.goOn();
      if (!(await fs.stat(this.file(c.hash)).then((s) => s.size === c.size, () => false))) need += c.size;
    }
    const disk = await fs.statfs(this.dataDir);
    const free = disk.bavail * disk.bsize - this.reservedBytes;
    if (free < need * 1.05) throw new BackupError(`Not enough space: ${(need / 1e9).toFixed(1)} GB are needed, ${(Math.max(0, free) / 1e9).toFixed(1)} GB are free.`);

    const note: SideNote = { state: 'making', name, backupFrom: head.createdAt, test, madeAt: '', files: contents.length, bytes: contents.reduce((sum, c) => sum + c.size, 0), people: 0, seconds: 0, repaired: 0, untold: 0, missing: [], missingOnServer: 0 };
    if (old && old.name === name && old.state === 'making') Object.assign(note, { repaired: old.repaired, untold: old.untold });
    await this.save('copy', note);
    if (!(await this.hasRows(contents.length))) {
      say('Reading the database of the backup');
      // Under the lock: from the moment the rows are there, nothing that they name is deleted any more
      await this.locked(async (client) => {
        await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA.copy} CASCADE`);
        await client.query(`CREATE SCHEMA ${SCHEMA.copy}`).catch((err: { code?: string }) => {
          throw err.code === '42501' ? new BackupError('The database user of this server may not create a schema. Give it the right CREATE on the database.') : err;
        });
        await this.within('copy', (pool) => restoreRows(pool, rest, undefined, async (tx) => void (await tx.query('DELETE FROM uploads'))));
      });
    }
    await this.within('copy', (pool) => migrateUp(pool)); // The backup may come from an older version
    // Without this, PostgreSQL knows nothing about the new tables and may take the longest way
    for (const table of FILE_TABLES) await this.pool.query(`ANALYZE ${SCHEMA.copy}.${table}`);

    const missing: string[] = [];
    let last = Date.now();
    for (const [i, { hash, size }] of contents.entries()) {
      this.goOn();
      if (await this.isRight(hash, size)) {
        // Set aside if it is damaged there, so that the next backup copies it again
        await backup.readsWell(repo, hash);
      } else {
        const { rowCount } = await this.pool.query('SELECT 1 FROM blobs WHERE hash = $1', [hash]);
        if (!(await this.bring(repo.readContent(hash), hash))) {
          if (!(await backup.stillThere())) throw new BackupError('The backup disk went away. Connect it and start again.');
          missing.push(hash);
        } else if (rowCount) {
          note.repaired += 1;
          await this.pool.query(`UPDATE texts SET read_at = NULL, tries = 0, retry_at = '-infinity' WHERE hash = $1`, [hash]);
          note.untold += 1;
          await this.save('copy', note); // Told also if this is interrupted now
        }
      }
      if (Date.now() - last > 5000) {
        last = Date.now();
        say(`${i + 1} of ${contents.length} files`);
      }
    }
    if (contents.length) await syncDirectory(path.join(this.dataDir, 'blobs'));
    if (missing.length && (test || missing.length > MOST_MISSING)) {
      throw new DamagedBackupError(`${missing.length} of ${contents.length} files are damaged or missing in this backup, and are not right on the server either. Try another backup.`);
    }
    const { rows } = await this.pool.query<{ n: string }>(`SELECT COUNT(*) AS n FROM ${SCHEMA.copy}.users`);
    Object.assign(note, { state: 'ready', madeAt: new Date().toISOString(), people: Number(rows[0]!.n), missing, missingOnServer: (await this.missingFrom('public')).length, seconds: Math.round((Date.now() - started) / 1000) });
    await this.save('copy', note);
    return note;
  }

  /** Told once, however this ended. */
  async takeUntold(): Promise<number> {
    const note = await this.note('copy');
    if (!note?.untold) return 0;
    await this.save('copy', { ...note, untold: 0 });
    return note.untold;
  }

  /** Content that is not there, or too short or long. */
  private async missingFrom(schema: string): Promise<string[]> {
    const { rows } = await this.pool.query<{ hash: string; size: string }>(`SELECT hash, size FROM ${schema}.blobs`);
    const missing: string[] = [];
    for (const { hash, size } of rows) {
      this.goOn();
      if (!(await fs.stat(this.file(hash)).then((f) => f.size === Number(size), () => false))) missing.push(hash);
    }
    return missing;
  }

  /** What an interrupted repair left. Uploads never have such a name. */
  async clearParts(): Promise<void> {
    const root = path.join(this.dataDir, 'blobs');
    for (const file of await fs.readdir(root, { recursive: true })) {
      if (!file.endsWith('.part')) continue;
      this.goOn();
      const old = await fs.stat(path.join(root, file)).then((f) => Date.now() - f.mtimeMs > 24 * 60 * 60_000, () => false);
      if (old) await fs.rm(path.join(root, file), { force: true });
    }
  }

  /** All rows come in one transaction, so either all are there or none. */
  private async hasRows(contents: number): Promise<boolean> {
    if (!(await this.exists('copy'))) return false;
    const { rows } = await this.pool.query<{ n: string }>(`SELECT COUNT(*) AS n FROM ${SCHEMA.copy}.blobs`);
    return contents > 0 && Number(rows[0]!.n) === contents;
  }

  private async exists(side: Side): Promise<boolean> {
    const { rows } = await this.pool.query<{ yes: boolean }>('SELECT to_regclass($1) IS NOT NULL AS yes', [`${SCHEMA[side]}.blobs`]);
    return rows[0]!.yes;
  }

  private async isRight(hash: string, size: number): Promise<boolean> {
    const digest = crypto.createHash('sha256');
    let seen = 0;
    try {
      for await (const chunk of createReadStream(this.file(hash)) as AsyncIterable<Buffer>) {
        digest.update(chunk);
        seen += chunk.length;
        this.tick();
      }
    } catch {
      return false; // Missing, or its disk cannot read it
    }
    return seen === size && digest.digest('hex') === hash;
  }

  /** False: the backup does not have it in one piece. Trouble with the disk of the server is an error. */
  private async bring(source: AsyncIterable<Buffer>, hash: string): Promise<boolean> {
    const file = this.file(hash);
    const dir = path.dirname(file);
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    try {
      await pipeline(source, createWriteStream(`${file}.part`, { mode: 0o600, flush: true }));
      await fs.rename(`${file}.part`, file);
      await fs.rm(previewPath(this.dataDir, hash), { force: true }); // Perhaps of the damaged content
      await syncDirectory(dir);
      await syncDirectory(path.dirname(dir));
      return true;
    } catch (err) {
      await fs.rm(`${file}.part`, { force: true });
      if ((err as NodeJS.ErrnoException).code === 'ENOSPC') throw new BackupError('The disk of the server is full.');
      if (!(err instanceof DamagedBackupError)) throw err;
      return false;
    }
  }

  // ── Deleting ──

  /** With the content that only this state needs. Can be repeated after an interruption. */
  async remove(side: Side): Promise<void> {
    const note = await this.note(side);
    if (!note) return;
    await this.save(side, { ...note, state: 'deleting' });
    await this.locked(async (client) => {
      if (await this.exists(side)) {
        const { rows } = await client.query<{ hash: string }>(`SELECT hash FROM ${SCHEMA[side]}.blobs s WHERE NOT EXISTS (SELECT 1 FROM public.blobs b WHERE b.hash = s.hash)`);
        for (const { hash } of rows) {
          this.goOn();
          await client.query('BEGIN');
          try {
            await lockHash(client, hash); // Somebody may be uploading the same content at this moment
            const used = (await client.query('SELECT 1 FROM public.blobs WHERE hash = $1', [hash])).rowCount || (await neededElsewhere(client, hash, side));
            if (!used) for (const file of [this.file(hash), previewPath(this.dataDir, hash)]) await fs.rm(file, { force: true });
            await client.query('COMMIT');
          } catch (err) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw err;
          }
        }
      }
      // Together, so that no schema is left that nobody knows about
      await client.query('BEGIN');
      await client.query(`DROP SCHEMA IF EXISTS ${SCHEMA[side]} CASCADE`);
      await client.query('DELETE FROM settings WHERE key = $1', [SIDE_SETTING[side]]);
      await client.query('COMMIT');
    });
  }

  // ── What replacing would mean ──

  async details(side: Side): Promise<Omit<CopyDetails, 'serverName' | 'running'> | null> {
    const note = await this.note(side);
    if (!note) return null;
    const ready = note.state === 'ready' && (await this.exists(side));
    const { state, backupFrom, madeAt, files, bytes, people, seconds, repaired, missing, missingOnServer } = note;
    return { side, state, backupFrom, madeAt: madeAt || null, files, bytes, people, seconds, repaired, missing: missing.length, missingOnServer, consequences: ready ? await this.consequences(side, missing) : null };
  }

  private async consequences(side: Side, missing: string[]): Promise<CopyConsequences> {
    const s = SCHEMA[side];
    const { total, people, returning } = await this.changes(side, 0);
    const { rows } = await this.pool.query<Record<string, string>>(
      `SELECT
         (SELECT COUNT(*) FROM public.users l JOIN ${s}.users c USING (id) WHERE l.disabled_at IS NOT NULL AND c.disabled_at IS NULL) AS disabled,
         (SELECT COUNT(*) FROM ${s}.users c WHERE NOT EXISTS (SELECT 1 FROM public.users l WHERE l.id = c.id)) AS removed,
         (SELECT COUNT(*) FROM public.users l JOIN ${s}.users c USING (id) WHERE c.role = 'admin' AND l.role <> 'admin') AS admins,
         (SELECT COUNT(*) FROM public.users l JOIN ${s}.users c USING (id) WHERE c.password_hash <> l.password_hash) AS passwords,
         (SELECT COUNT(*) FROM ${s}.memberships c JOIN public.spaces p ON p.id = c.space_id JOIN public.users u ON u.id = c.user_id
            WHERE NOT EXISTS (SELECT 1 FROM public.memberships l WHERE l.space_id = c.space_id AND l.user_id = c.user_id)) AS memberships`
    );
    const n = (key: string) => Number(rows[0]![key]);
    const back = await this.pool.query<{ name: string; owners: string[] }>(
      `SELECT c.name, ARRAY(SELECT u.display_name FROM public.deleted_workspaces d JOIN public.users u ON u.id = ANY(d.owners)
           WHERE d.space_id = c.id AND u.disabled_at IS NULL ORDER BY LOWER(u.display_name)) AS owners
       FROM ${s}.spaces c WHERE c.kind <> 'personal' AND NOT EXISTS (SELECT 1 FROM public.spaces l WHERE l.id = c.id) ORDER BY LOWER(c.name)`
    );
    const kept = await this.pool.query<{ name: string }>(`SELECT u.display_name AS name FROM ${s}.users u WHERE ${this.withFilesOfTheirOwn(s)} ORDER BY LOWER(u.display_name)`);
    const trash = await this.pool.query<{ added: string; returning: string }>(
      `SELECT (SELECT COUNT(*) FROM public.nodes n WHERE n.trashed_at IS NOT NULL AND n.purged_at IS NULL AND NOT EXISTS (SELECT 1 FROM ${s}.nodes o WHERE o.id = n.id AND o.purged_at IS NULL)) AS added,
         (SELECT COUNT(*) FROM ${s}.nodes WHERE trashed_at IS NOT NULL AND purged_at IS NULL) AS returning`
    );
    // Whoever joined a space since can read what comes back into it: deleted files, earlier content, and the trash
    const readers = await this.pool.query<{ space: string; files: string; people: string[] }>(
      `WITH RECURSIVE ${open('past', s)}, ${open('present', 'public')}, past_trash AS (
         SELECT n.id, n.kind, n.space_id, n.version_id FROM ${s}.nodes n WHERE n.kind = 'file' AND n.purged_at IS NULL AND NOT EXISTS (SELECT 1 FROM past WHERE past.id = n.id)
           AND NOT EXISTS (SELECT 1 FROM public.nodes o WHERE o.id = n.id AND o.space_id = n.space_id AND o.version_id = n.version_id AND o.purged_at IS NULL)
       ), coming AS (
         SELECT id, space_id FROM past WHERE kind = 'file' AND NOT EXISTS (SELECT 1 FROM present WHERE present.id = past.id AND present.space_id = past.space_id AND present.version_id = past.version_id)
         UNION ALL SELECT id, space_id FROM past_trash
       )
       SELECT p.name AS space, COUNT(*) AS files, joined.people FROM coming
       JOIN public.spaces p ON p.id = coming.space_id
       JOIN LATERAL (SELECT ARRAY(SELECT u.display_name FROM public.memberships l JOIN public.users u ON u.id = l.user_id
         WHERE l.space_id = p.id AND u.disabled_at IS NULL AND NOT EXISTS (SELECT 1 FROM ${s}.memberships c WHERE c.space_id = l.space_id AND c.user_id = l.user_id)
         ORDER BY LOWER(u.display_name)) AS people) joined ON CARDINALITY(joined.people) > 0
       GROUP BY p.id, p.name, joined.people ORDER BY LOWER(p.name)`
    );
    // What people reach through shares then, and do not reach through the same share now: deleted, changed, moved out, or in the trash
    const shared = await this.pool.query<{ name: string; files: string; people: string[] }>(
      `WITH RECURSIVE ${open('past', s)}, ${open('present', 'public')}, alive AS (
         SELECT h.node_id, COALESCE(u.display_name, 'everybody in ' || w.name) AS reader FROM public.shares h
         JOIN public.nodes l ON l.id = h.node_id JOIN past ON past.id = h.node_id AND past.space_id = l.space_id
         LEFT JOIN public.users u ON u.id = h.user_id LEFT JOIN public.spaces w ON w.id = h.space_id
         WHERE h.kind <> 'link' AND (h.expires_at IS NULL OR h.expires_at > NOW()) AND u.disabled_at IS NULL
       ), later AS (
         SELECT DISTINCT node_id AS root, node_id AS id FROM alive
         UNION ALL SELECT later.root, n.id FROM ${s}.nodes n JOIN later ON n.parent_id = later.id WHERE n.trashed_at IS NULL AND n.purged_at IS NULL
       ), now AS (
         SELECT DISTINCT alive.node_id AS root, alive.node_id AS id FROM alive JOIN present ON present.id = alive.node_id
         UNION ALL SELECT now.root, n.id FROM public.nodes n JOIN now ON n.parent_id = now.id WHERE n.trashed_at IS NULL AND n.purged_at IS NULL
       ), known AS (SELECT now.root, n.id, n.version_id FROM now JOIN public.nodes n ON n.id = now.id AND n.kind = 'file'
       ), found AS (
         SELECT later.root, COUNT(*) AS files FROM later JOIN ${s}.nodes f ON f.id = later.id AND f.kind = 'file'
         LEFT JOIN known ON known.root = later.root AND known.id = f.id AND known.version_id = f.version_id WHERE known.id IS NULL GROUP BY later.root
       )
       SELECT i.name, found.files, ARRAY(SELECT a.reader FROM alive a WHERE a.node_id = found.root ORDER BY LOWER(a.reader)) AS people
       FROM found JOIN ${s}.nodes i ON i.id = found.root ORDER BY LOWER(i.name) LIMIT 200`
    );
    const lost = await this.pool.query<{ name: string }>(
      `SELECT DISTINCT n.name FROM ${s}.nodes n JOIN ${s}.versions v ON v.id = n.version_id WHERE v.blob_hash = ANY($1::text[]) AND n.purged_at IS NULL ORDER BY n.name LIMIT 100`,
      [missing]
    );
    const links = await this.pool.query<{ n: string }>(`SELECT COUNT(*) AS n FROM public.shares WHERE kind = 'link' AND (expires_at IS NULL OR expires_at > NOW())`);
    return {
      links: Number(links.rows[0]!.n),
      trash: { added: Number(trash.rows[0]!.added), returning: Number(trash.rows[0]!.returning) },
      newReaders: readers.rows.map((r) => ({ space: r.space, files: Number(r.files), people: r.people })),
      sharedAgain: shared.rows.map((r) => ({ item: r.name, files: Number(r.files), people: r.people })),
      missingFiles: lost.rows.map((r) => r.name),
      changes: total,
      changedBy: people,
      returning,
      withdrawn: { disabled: n('disabled'), removed: n('removed'), administrators: n('admins'), passwords: n('passwords'), memberships: n('memberships') },
      workspaces: back.rows,
      removedPeople: kept.rows.map((r) => r.name)
    };
  }

  /** People who were removed since, together with their files. Those files come back, the access does not. */
  private withFilesOfTheirOwn(s: string): string {
    return `NOT EXISTS (SELECT 1 FROM public.users l WHERE l.id = u.id) AND EXISTS (
      SELECT 1 FROM ${s}.spaces p JOIN ${s}.nodes n ON n.space_id = p.id AND n.purged_at IS NULL
      WHERE p.person_id = u.id AND NOT EXISTS (SELECT 1 FROM public.spaces l WHERE l.id = p.id))`;
  }

  /** Files and folders that were added, changed, renamed or moved since. They are not in the copy. */
  async changes(side: Side, limit: number): Promise<{ items: CopyChange[]; total: number; people: number; returning: number }> {
    const s = SCHEMA[side];
    // The parents name the path, and say whether something above lies in the trash
    const withPaths = (start: string) =>
      `WITH RECURSIVE start AS (${start}), up AS (
         SELECT id AS item, parent_id, name AS path FROM start
         UNION ALL SELECT up.item, p.parent_id, p.name || '/' || up.path FROM up JOIN public.nodes p ON p.id = up.parent_id WHERE p.trashed_at IS NULL
       ), whole AS (SELECT item, path FROM up WHERE parent_id IS NULL)`;
    const { rows } = await this.pool.query<{ path: string; kind: 'file' | 'folder'; what: CopyChange['what']; at: Date; person: string | null; space: string | null; total: string; people: string }>(
      `${withPaths(
        `SELECT n.id, n.parent_id, n.name, n.space_id, n.kind, COALESCE(v.created_at, n.modified_at) AS at, v.created_by,
           CASE WHEN o.id IS NULL OR o.purged_at IS NOT NULL THEN 'new' WHEN o.version_id IS DISTINCT FROM n.version_id THEN 'changed' ELSE 'moved' END AS what
         FROM public.nodes n LEFT JOIN public.versions v ON v.id = n.version_id LEFT JOIN ${s}.nodes o ON o.id = n.id
         WHERE n.trashed_at IS NULL AND n.purged_at IS NULL AND (o.id IS NULL OR o.purged_at IS NOT NULL OR o.trashed_at IS NOT NULL
           OR o.version_id IS DISTINCT FROM n.version_id OR o.name <> n.name OR o.parent_id IS DISTINCT FROM n.parent_id OR o.space_id <> n.space_id)`
      )}, listed AS (
         SELECT whole.path, start.kind, start.what, start.at, start.created_by, u.display_name AS person, CASE WHEN p.kind = 'personal' THEN NULL ELSE p.name END AS space
         FROM whole JOIN start ON start.id = whole.item JOIN public.spaces p ON p.id = start.space_id
         LEFT JOIN public.users u ON u.id = COALESCE(p.person_id, start.created_by)
       ), sums AS (SELECT COUNT(*) AS total, COUNT(DISTINCT created_by) AS people FROM listed)
       SELECT * FROM sums LEFT JOIN (SELECT * FROM listed ORDER BY person NULLS LAST, space NULLS FIRST, path LIMIT $1) l ON TRUE`,
      [limit]
    );
    const back = await this.pool.query<{ n: string }>(
      `WITH RECURSIVE ${open('past', s)}, ${open('present', 'public')}
       SELECT COUNT(*) AS n FROM past WHERE kind = 'file' AND NOT EXISTS (SELECT 1 FROM present WHERE present.id = past.id)`
    );
    return {
      items: rows.filter((r) => r.path !== null).map((r) => ({ path: r.path, kind: r.kind, what: r.what, at: r.at.toISOString(), person: r.person, space: r.space })),
      total: Number(rows[0]!.total),
      people: Number(rows[0]!.people),
      returning: Number(back.rows[0]!.n)
    };
  }

  // ── Replacing ──

  /**
   * The files become those of the copy. Everything about people stays as it is now: a right that was
   * withdrawn since the backup does not come back. One transaction, so there is no state in between.
   * What was the server until now is kept beside it.
   */
  async replace(side: Side, administrator: string, madeAt: string, jobId: string): Promise<void> {
    const note = await this.note(side);
    if (note?.state !== 'ready' || note.madeAt !== madeAt) throw new BackupError('There is no checked copy.');
    if (side === 'copy' && (await this.note('replaced'))) throw new BackupError('The server that was replaced last time is still kept. Delete it first.');
    await this.within(side, (pool) => migrateUp(pool)); // The server may have been updated since
    const locked = await hashPassword(newToken('sid')); // Known to nobody
    await this.locked(async (client) => {
      const missing = await this.missingFrom(SCHEMA[side]);
      // A copy can be made again. The replaced server exists only once, so missing files must not lock it out.
      if (side === 'copy' && missing.some((hash) => !note.missing.includes(hash))) {
        throw new BackupError('Files of the copy are missing on the disk of the server since it was checked. Nothing was changed. Delete the copy and make it again.');
      }
      const missingNow = await this.missingFrom('public');
      // Before anybody has to wait. The worker finds what is left in the files themselves.
      await client.query(`INSERT INTO ${SCHEMA[side]}.texts SELECT t.* FROM public.texts t JOIN ${SCHEMA[side]}.blobs b ON b.hash = t.hash ON CONFLICT DO NOTHING`);
      for (let attempt = 1; ; attempt += 1) {
        await client.query('BEGIN');
        try {
          // Nobody else waits for this one. It ends a clean-up of the database that runs by itself, and keeps the next away.
          await client.query(`SET LOCAL lock_timeout = '10s'`);
          await client.query(`LOCK TABLE ${(await tablesInOrder(client)).map((t) => `public.${quote(t)}`).join(', ')} IN SHARE UPDATE EXCLUSIVE MODE`);
          await client.query(`SET LOCAL lock_timeout = '2s'`); // Others wait meanwhile, and give up after four seconds
          await this.swap(client, side, { note, administrator, unusableHash: locked, missingNow, missing: missing.length, jobId });
          await client.query('COMMIT');
          break;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          const busy = ['55P03', '40P01'].includes((err as { code?: string }).code ?? '');
          if (!busy) throw err;
          if (attempt >= 10) throw new BackupError('The server is too busy to be replaced now. Nothing was changed. Try again later.');
          await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
        }
      }
      // It holds already for new rows. Looking at the old ones may take a moment, and disturbs nobody.
      await client.query(`SET lock_timeout = '5s'`);
      await client.query('ALTER TABLE public.audit_events VALIDATE CONSTRAINT audit_events_user_id_fkey').catch(() => undefined);
    });
  }

  /**
   * Transactions that run now finish first, and new ones wait at the gate. Every request looks for its
   * session before anything else, so it waits there too. What is left are single statements, over within
   * moments. Waiting for them while holding tables could block both sides, so it is tried again instead.
   */
  private async stopTheServer(tx: PoolClient, tables: string[]): Promise<void> {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [SERVER_GATE]);
    await tx.query('LOCK TABLE public.sessions IN ACCESS EXCLUSIVE MODE');
    const all = tables.map((t) => `public.${quote(t)}`).join(', ');
    for (const end = Date.now() + 1500; ; await new Promise((resolve) => setTimeout(resolve, 10))) {
      await tx.query('SAVEPOINT before_tables');
      try {
        await tx.query(`LOCK TABLE ${all} IN ACCESS EXCLUSIVE MODE NOWAIT`);
        return;
      } catch (err) {
        if ((err as { code?: string }).code !== '55P03' || Date.now() > end) throw err;
        await tx.query('ROLLBACK TO SAVEPOINT before_tables');
      }
    }
  }

  private async swap(
    tx: PoolClient,
    side: Side,
    { note, administrator, unusableHash, missingNow, missing, jobId }: { note: SideNote; administrator: string; unusableHash: string; missingNow: string[]; missing: number; jobId: string }
  ): Promise<void> {
    const s = SCHEMA[side];
    const live = await tablesInOrder(tx);
    await this.stopTheServer(tx, live);
    const { rowCount: allowed } = await tx.query(`SELECT 1 FROM public.users WHERE id = $1 AND role = 'admin' AND disabled_at IS NULL`, [administrator]);
    if (!allowed) throw new BackupError('Whoever asked for this is no administrator any more. Nothing was changed.');
    const { rows: numbers } = await tx.query<{ files: string; bytes: string; people: string }>(
      `SELECT (SELECT COUNT(*) FROM public.blobs) AS files, (SELECT COALESCE(SUM(size), 0) FROM public.blobs) AS bytes, (SELECT COUNT(*) FROM public.users) AS people`
    );

    const columns = async (table: string) =>
      (await tx.query<{ name: string }>(`SELECT attname AS name FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum`, [`public.${quote(table)}`])).rows.map((r) => quote(r.name));
    const bringById = async (table: string) => {
      const all = await columns(table);
      await tx.query(
        `INSERT INTO ${s}.${quote(table)} (${all.join(', ')}) SELECT ${all.join(', ')} FROM public.${quote(table)}
         ON CONFLICT (id) DO UPDATE SET ${all.filter((c) => c !== '"id"').map((c) => `${c} = EXCLUDED.${c}`).join(', ')}`
      );
    };

    // Everybody who is here now. Names and addresses may have changed hands, so they are given out afresh.
    await tx.query(`CREATE TEMP TABLE removed ON COMMIT DROP AS SELECT u.id, u.username, ${this.withFilesOfTheirOwn(s)} AS kept FROM ${s}.users u WHERE NOT EXISTS (SELECT 1 FROM public.users l WHERE l.id = u.id)`);
    await tx.query(`UPDATE ${s}.users SET username = id::text, email = NULL`);
    await bringById('users');
    await tx.query(`CREATE TEMP TABLE revisions ON COMMIT DROP AS SELECT id, person_id, revision, used_bytes FROM ${s}.spaces`);
    await bringById('spaces');
    await tx.query(`UPDATE ${s}.spaces p SET revision = GREATEST(p.revision, r.revision) + 1 FROM revisions r WHERE r.id = p.id`);
    await tx.query(`UPDATE ${s}.spaces p SET used_bytes = COALESCE((SELECT r.used_bytes FROM revisions r WHERE r.id = p.id), 0)`);

    // Tags of somebody's own files, which belong to others now
    await tx.query(`DELETE FROM ${s}.tags t USING revisions r, ${s}.spaces p WHERE r.id = t.space_id AND p.id = t.space_id AND r.person_id IS NOT NULL AND p.person_id IS NULL`);

    // Removed since. Whoever has files here that exist nowhere else stays as a disabled account that no password opens.
    await tx.query(`CREATE TEMP TABLE empty ON COMMIT DROP AS SELECT p.id FROM ${s}.spaces p JOIN removed r ON r.id = p.person_id AND NOT r.kept`);
    await tx.query(`DELETE FROM ${s}.versions WHERE node_id IN (SELECT id FROM ${s}.nodes WHERE space_id IN (SELECT id FROM empty))`);
    await tx.query(`DELETE FROM ${s}.nodes WHERE space_id IN (SELECT id FROM empty)`);
    await tx.query(`DELETE FROM ${s}.spaces WHERE id IN (SELECT id FROM empty)`);
    await tx.query(`DELETE FROM ${s}.users WHERE id IN (SELECT id FROM removed WHERE NOT kept)`);
    await tx.query(
      `UPDATE ${s}.users u SET role = 'member', disabled_at = NOW(), password_hash = $1, password_given = TRUE,
         username = CASE WHEN EXISTS (SELECT 1 FROM public.users l WHERE LOWER(l.username) = LOWER(r.username))
           THEN LEFT(r.username, 50) || '-' || LEFT(r.id::text, 8) ELSE r.username END
       FROM removed r WHERE r.id = u.id`,
      [unusableHash]
    );

    // Who may open what: as it is now
    await tx.query(`DELETE FROM ${s}.memberships m WHERE EXISTS (SELECT 1 FROM public.spaces l WHERE l.id = m.space_id)`);
    await tx.query(`INSERT INTO ${s}.memberships SELECT * FROM public.memberships`);
    // Workspaces that were deleted since come back to those who owned them at the end, who invite the others again
    await tx.query(
      `DELETE FROM ${s}.memberships m USING ${s}.spaces p WHERE p.id = m.space_id AND p.kind <> 'personal' AND NOT EXISTS (SELECT 1 FROM public.spaces l WHERE l.id = p.id)
`
    );
    await tx.query(
      `INSERT INTO ${s}.memberships (space_id, user_id, role) SELECT p.id, u.id, 'owner' FROM ${s}.spaces p
         JOIN public.deleted_workspaces d ON d.space_id = p.id JOIN public.users u ON u.id = ANY(d.owners) AND u.disabled_at IS NULL
       WHERE p.kind <> 'personal' AND NOT EXISTS (SELECT 1 FROM public.spaces l WHERE l.id = p.id)`
    );
    await tx.query(
      `INSERT INTO ${s}.memberships (space_id, user_id, role) SELECT p.id, $1, 'owner' FROM ${s}.spaces p
       WHERE p.kind <> 'personal' AND NOT EXISTS (SELECT 1 FROM public.spaces l WHERE l.id = p.id) AND NOT EXISTS (SELECT 1 FROM ${s}.memberships m WHERE m.space_id = p.id)`,
      [administrator]
    );

    // Shares as they are now, where their item still exists. One that was ended since does not come back. Links to
    // everybody end: nobody looked at what lies behind them now.
    await tx.query(`TRUNCATE ${s}.shares, ${s}.notifications`);
    await tx.query(
      `INSERT INTO ${s}.shares SELECT h.* FROM public.shares h JOIN public.nodes l ON l.id = h.node_id
         JOIN ${s}.nodes c ON c.id = h.node_id AND c.space_id = l.space_id AND c.purged_at IS NULL WHERE h.kind <> 'link'`
    );

    // Notices as they are now, without those about shares that are not there any more
    await tx.query(`INSERT INTO ${s}.notifications SELECT x.* FROM public.notifications x WHERE (x.share_id IS NULL OR EXISTS (SELECT 1 FROM ${s}.shares h WHERE h.id = x.share_id)) AND (x.node_id IS NULL OR EXISTS (SELECT 1 FROM ${s}.nodes c WHERE c.id = x.node_id))`);

    // Favourites as they are now. Those of the backup only for items that come back with it. They give no access.
    await tx.query(`DELETE FROM ${s}.favourites f USING public.nodes l WHERE l.id = f.node_id AND l.purged_at IS NULL`);
    await tx.query(
      `INSERT INTO ${s}.favourites SELECT f.* FROM public.favourites f JOIN ${s}.nodes c ON c.id = f.node_id AND c.purged_at IS NULL ON CONFLICT DO NOTHING`
    );

    // Calendars, address books and boards as they are now. Those of the backup only for workspaces and people that come back with it.
    await tx.query(`DELETE FROM ${s}.collections c WHERE EXISTS (SELECT 1 FROM public.spaces l WHERE l.id = c.space_id)`);
    await tx.query(`DELETE FROM ${s}.boards b WHERE EXISTS (SELECT 1 FROM public.spaces l WHERE l.id = b.space_id)`);
    // Conversations as they are now, and none of the backup: whoever has left one does not read it again
    await tx.query(`TRUNCATE ${s}.talk_rooms, ${s}.talk_members, ${s}.talk_messages`);
    for (const table of ['collections', 'entries', 'gone_entries', 'boards', 'board_lists', 'cards', 'card_people', 'talk_rooms', 'talk_members', 'talk_messages']) {
      const all = (await columns(table)).join(', ');
      await tx.query(`INSERT INTO ${s}.${table} (${all}) SELECT ${all} FROM public.${table}`);
    }

    // Settings, second factors, passkeys, the audit log and whatever else is not about files
    const others = live.filter((t) => t !== 'audit_events' && ![...FILE_TABLES, ...SHORT_LIVED, ...PEOPLE_TABLES].includes(t));
    await tx.query(`TRUNCATE ${[...others, ...SHORT_LIVED].map((t) => `${s}.${quote(t)}`).join(', ')}`);
    for (const table of others) {
      const all = (await columns(table)).join(', ');
      await tx.query(`INSERT INTO ${s}.${quote(table)} (${all}) OVERRIDING SYSTEM VALUE SELECT ${all} FROM public.${quote(table)}`);
    }
    // A year of history is too long to be copied while everybody waits. The table itself moves over.
    await tx.query(`TRUNCATE ${s}.audit_events`);
    await tx.query('CREATE SCHEMA between_servers');
    await tx.query('ALTER TABLE public.audit_events SET SCHEMA between_servers');
    await tx.query(`ALTER TABLE ${s}.audit_events SET SCHEMA public`);
    await tx.query(`ALTER TABLE between_servers.audit_events SET SCHEMA ${s}`);
    await tx.query('DROP SCHEMA between_servers');
    for (const [schema, trusted] of [['public', ''], [s, 'NOT VALID']]) {
      await tx.query(`ALTER TABLE ${schema}.audit_events DROP CONSTRAINT audit_events_user_id_fkey,
        ADD CONSTRAINT audit_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES ${schema}.users ON DELETE SET NULL ${trusted}`);
    }
    // Thirty days from now. Otherwise the next clean-up would delete for good what somebody went back for.
    await tx.query(`UPDATE ${s}.nodes SET trashed_at = NOW() WHERE trashed_at IS NOT NULL AND purged_at IS NULL`);
    await tx.query(`UPDATE ${s}.versions SET replaced_at = NOW() WHERE replaced_at IS NOT NULL`);
    // Everybody signs in again. Nothing old may open the replaced server either, should it come back.
    await tx.query(`TRUNCATE ${SHORT_LIVED.map((t) => `public.${quote(t)}`).join(', ')}`);

    const now = new Date().toISOString();
    const before: SideNote = { state: 'ready', name: '', backupFrom: now, test: false, madeAt: now, files: Number(numbers[0]!.files), bytes: Number(numbers[0]!.bytes), people: Number(numbers[0]!.people), seconds: 0, repaired: 0, untold: 0, missing: missingNow.slice(0, MOST_MISSING), missingOnServer: 0 };
    await tx.query(`DELETE FROM ${s}.settings WHERE key = $1`, [SIDE_SETTING[side]]);
    for (const [key, value] of [['generation', crypto.randomUUID()], [SIDE_SETTING.replaced, JSON.stringify(before)]]) {
      await tx.query(`INSERT INTO ${s}.settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, value]);
    }
    await tx.query(`INSERT INTO ${s}.audit_events (user_id, username, action, target) SELECT id, username, 'server.replaced', $2 FROM ${s}.users WHERE id = $1`, [
      administrator,
      `${side === 'copy' ? 'by the backup of' : 'by the kept server of'} ${note.backupFrom}${missing ? `, ${missing} files missing` : ''}`
    ]);
    // Here, so that nobody reads "failed" when the worker ends a moment later
    await tx.query(`UPDATE ${s}.jobs SET state = 'done', result = '{}', input = '{}', finished_at = NOW() WHERE id = $1`, [jobId]);

    await tx.query('ALTER SCHEMA public RENAME TO leaving_server');
    await tx.query(`ALTER SCHEMA ${s} RENAME TO public`);
    await tx.query(`ALTER SCHEMA leaving_server RENAME TO ${SCHEMA.replaced}`);
  }
}
