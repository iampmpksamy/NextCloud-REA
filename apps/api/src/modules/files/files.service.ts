import crypto from 'node:crypto';
import type { Readable } from 'node:stream';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import {
  CompleteUploadSchema,
  CreateFolderSchema,
  StartUploadSchema,
  UpdateNodeSchema,
  type CompleteUpload,
  type FileItem,
  type FolderListing,
  type SyncChange,
  type SyncChanges,
  type TrashItem,
  type UploadState
} from '@dainas/shared-types';
import { conflict, fail, notFound } from '../../common/errors';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database, type Queryable } from '../../database/database.service';
import { BlobStore } from './blob-store';
import { mimeTypeOf } from './mime';

export const MAX_CHUNK_BYTES = 32 * 1024 * 1024;
const UPLOAD_LIFETIME = "INTERVAL '7 days'";
const TRASH_LIFETIME = "INTERVAL '30 days'";
const MAX_OPEN_UPLOADS = 200;
/** Arbitrary constant: uploads reserve their space one after the other. */
const SPACE_LOCK = 620_114_003;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Row = Record<string, unknown>;

const ITEM = `n.id, n.parent_id, n.name, n.kind, n.version_id, n.created_at, n.modified_at, n.revision,
  n.trashed_at, n.purged_at, v.size, v.mime_type, v.blob_hash`;
const FROM = 'FROM nodes n LEFT JOIN versions v ON v.id = n.version_id';

/** Rows from the pool or from an open transaction. */
async function rowsOf(q: Queryable | Database, sql: string, params: unknown[]): Promise<Row[]> {
  const res: unknown = await (q as Queryable).query(sql, params);
  return Array.isArray(res) ? (res as Row[]) : (res as { rows: Row[] }).rows;
}

const iso = (value: unknown) => (value as Date).toISOString();
const nameKey = (name: string) => name.toLowerCase();

/** "Plan.txt" becomes "Plan (2).txt", within 255 bytes and without cutting a character in half. */
export function numberedName(name: string, n: number, isFile: boolean): string {
  const dot = isFile ? name.lastIndexOf('.') : -1;
  const bytes = (s: string) => Buffer.byteLength(s, 'utf8');
  // A very long ending is no file type; treat it as part of the name.
  const [stem, ending] = dot > 0 && bytes(name.slice(dot)) <= 32 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  const tail = ` (${n})${ending}`;
  let kept = '';
  for (const char of stem) {
    if (bytes(kept + char + tail) > 255) break;
    kept += char;
  }
  return kept + tail;
}

function toItem(r: Row): FileItem {
  return {
    id: String(r['id']),
    parentId: (r['parent_id'] as string | null) ?? null,
    name: String(r['name']),
    kind: r['kind'] as FileItem['kind'],
    size: Number(r['size'] ?? 0),
    mimeType: (r['mime_type'] as string | null) ?? null,
    versionId: (r['version_id'] as string | null) ?? null,
    sha256: (r['blob_hash'] as string | null) ?? null,
    createdAt: iso(r['created_at']),
    modifiedAt: iso(r['modified_at'])
  };
}

@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(BlobStore) private readonly blobs: BlobStore,
    @Inject(APP_CONFIG) private readonly config: AppConfig
  ) {}

  // ── Reading ──

  /** The item and its folders from the top down, or 404 if any of them is in the trash or not this person's. */
  private async pathTo(q: Queryable | Database, userId: string, id: string): Promise<Row[]> {
    if (!UUID.test(id)) notFound();
    const sql = `
      WITH RECURSIVE up AS (
        SELECT id, parent_id, 0 AS depth FROM nodes WHERE id = $1 AND owner_id = $2
        UNION ALL
        SELECT p.id, p.parent_id, up.depth + 1 FROM nodes p JOIN up ON p.id = up.parent_id
      )
      SELECT ${ITEM} FROM up JOIN nodes n ON n.id = up.id LEFT JOIN versions v ON v.id = n.version_id
      ORDER BY up.depth DESC`;
    const rows = await rowsOf(q, sql, [id, userId]);
    if (!rows.length || rows.some((r) => r['trashed_at'] || r['purged_at'])) notFound();
    return rows;
  }

  private async folderPath(q: Queryable | Database, userId: string, id: string | null): Promise<Row[]> {
    if (id === null) return [];
    const rows = await this.pathTo(q, userId, id);
    if (rows.at(-1)!['kind'] !== 'folder') fail(HttpStatus.BAD_REQUEST, 'NOT_A_FOLDER', 'This is not a folder.');
    return rows;
  }

  async list(userId: string, folderId: string | null): Promise<FolderListing> {
    const path = await this.folderPath(this.db, userId, folderId);
    const rows = await this.db.query(
      `SELECT ${ITEM} ${FROM}
       WHERE n.owner_id = $1 AND n.parent_id IS NOT DISTINCT FROM $2 AND n.trashed_at IS NULL AND n.purged_at IS NULL
       ORDER BY n.kind = 'file', n.name_key`,
      [userId, folderId]
    );
    return { path: path.map((r) => ({ id: String(r['id']), name: String(r['name']) })), items: rows.map(toItem) };
  }

  async get(userId: string, id: string): Promise<FileItem> {
    return toItem((await this.pathTo(this.db, userId, id)).at(-1)!);
  }

  async openContent(
    userId: string,
    id: string
  ): Promise<{ item: FileItem; read: (start: number, end: number) => Promise<Readable> }> {
    const item = await this.get(userId, id);
    if (item.kind !== 'file' || !item.sha256) fail(HttpStatus.BAD_REQUEST, 'NOT_A_FILE', 'Folders have no content.');
    return { item, read: (start, end) => this.blobs.open(item.sha256!, item.size, start, end) };
  }

  async usedBytes(q: Queryable | Database, userId: string): Promise<number> {
    const rows = await rowsOf(
      q,
      'SELECT COALESCE(SUM(v.size), 0) AS used FROM versions v JOIN nodes n ON n.id = v.node_id WHERE n.owner_id = $1',
      [userId]
    );
    return Number(rows[0]!['used']);
  }

  // ── Changing ──

  /**
   * Every change takes the person's row first. Changes of one person therefore happen one after the
   * other, revisions have no gaps, and a sync client can never miss one that was committed late.
   */
  private change<T>(userId: string, work: (tx: Queryable, revision: string) => Promise<T>): Promise<T> {
    return this.db.tx(async (tx) => {
      const { rows } = await tx.query('UPDATE users SET revision = revision + 1 WHERE id = $1 RETURNING revision', [
        userId
      ]);
      return work(tx, String(rows[0]!['revision']));
    });
  }

  private async childNamed(tx: Queryable, userId: string, parentId: string | null, name: string): Promise<Row | null> {
    const { rows } = await tx.query(
      `SELECT ${ITEM} ${FROM} WHERE n.owner_id = $1 AND n.parent_id IS NOT DISTINCT FROM $2 AND n.name_key = $3
         AND n.trashed_at IS NULL AND n.purged_at IS NULL`,
      [userId, parentId, nameKey(name)]
    );
    return (rows[0] as Row | undefined) ?? null;
  }

  private nameTaken(existing: Row): never {
    return conflict('NAME_TAKEN', `"${String(existing['name'])}" already exists here.`, { existing: toItem(existing) });
  }

  private async load(tx: Queryable, id: string): Promise<FileItem> {
    return toItem((await tx.query(`SELECT ${ITEM} ${FROM} WHERE n.id = $1`, [id])).rows[0] as Row);
  }

  createFolder(userId: string, body: unknown): Promise<FileItem> {
    const { parentId, name } = CreateFolderSchema.parse(body);
    return this.change(userId, async (tx, revision) => {
      await this.folderPath(tx, userId, parentId);
      const taken = await this.childNamed(tx, userId, parentId, name);
      if (taken) this.nameTaken(taken);
      const { rows } = await tx.query(
        `INSERT INTO nodes (owner_id, parent_id, name, name_key, kind, revision) VALUES ($1, $2, $3, $4, 'folder', $5)
         RETURNING id`,
        [userId, parentId, name, nameKey(name), revision]
      );
      return this.load(tx, String(rows[0]!['id']));
    });
  }

  /** Renames, moves, or both. */
  update(userId: string, id: string, body: unknown): Promise<FileItem> {
    const wanted = UpdateNodeSchema.parse(body);
    return this.change(userId, async (tx, revision) => {
      const node = (await this.pathTo(tx, userId, id)).at(-1)!;
      const name = wanted.name ?? String(node['name']);
      const parentId = wanted.parentId === undefined ? (node['parent_id'] as string | null) : wanted.parentId;
      const target = await this.folderPath(tx, userId, parentId);
      if (target.some((r) => r['id'] === node['id'])) {
        fail(HttpStatus.BAD_REQUEST, 'MOVE_INTO_ITSELF', 'A folder cannot be moved into itself.');
      }
      const taken = await this.childNamed(tx, userId, parentId, name);
      if (taken && taken['id'] !== node['id']) this.nameTaken(taken);
      await tx.query('UPDATE nodes SET name = $2, name_key = $3, parent_id = $4, revision = $5 WHERE id = $1', [
        id,
        name,
        nameKey(name),
        parentId,
        revision
      ]);
      return this.load(tx, id);
    });
  }

  // ── Uploads ──

  private async checkSpace(q: Queryable | Database, userId: string, bytes: number): Promise<void> {
    const quota = (await rowsOf(q, 'SELECT quota_bytes FROM users WHERE id = $1', [userId]))[0]?.['quota_bytes'];
    if (quota !== null && quota !== undefined) {
      const left = Number(quota) - (await this.usedBytes(q, userId));
      if (bytes > left) {
        fail(HttpStatus.INSUFFICIENT_STORAGE, 'QUOTA_EXCEEDED', 'There is not enough space left in your account.', {
          missingBytes: bytes - Math.max(0, left)
        });
      }
    }
  }

  /** The announced size counts from the start, so that open uploads cannot fill the disk unnoticed. */
  async startUpload(userId: string, body: unknown): Promise<UploadState> {
    const u = StartUploadSchema.parse(body);
    await this.folderPath(this.db, userId, u.parentId);
    const id = await this.db.tx(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock($1)', [SPACE_LOCK]);
      const { rows } = await tx.query(
        `SELECT COUNT(*) FILTER (WHERE user_id = $1) AS mine, COALESCE(SUM(size) FILTER (WHERE user_id = $1), 0) AS my_bytes,
           COALESCE(SUM(size), 0) AS all_bytes, (SELECT COALESCE(SUM(size), 0) FROM blobs) AS stored
         FROM uploads WHERE result IS NULL AND expires_at > NOW()`,
        [userId]
      );
      const open = rows[0]!;
      if (Number(open['mine']) >= MAX_OPEN_UPLOADS) {
        fail(HttpStatus.TOO_MANY_REQUESTS, 'TOO_MANY_UPLOADS', 'Finish or cancel some uploads first.');
      }
      await this.checkSpace(tx, userId, u.size + Number(open['my_bytes']));
      if (Number(open['stored']) + Number(open['all_bytes']) + u.size > this.config.storageLimitBytes) {
        fail(
          HttpStatus.INSUFFICIENT_STORAGE,
          'TEST_VERSION_FULL',
          'This test version stores only a small amount in total, because it has no backup yet.'
        );
      }
      const stillToCome = Number(open['all_bytes']) - (await this.blobs.partBytes());
      if ((await this.blobs.freeBytes()) - Math.max(0, stillToCome) - u.size < this.config.reservedDiskBytes) {
        fail(HttpStatus.INSUFFICIENT_STORAGE, 'DISK_FULL', 'The server has not enough free disk space.');
      }
      const created = await tx.query(
        `INSERT INTO uploads (user_id, parent_id, name, size, modified_at, replaces, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW() + ${UPLOAD_LIFETIME}) RETURNING id`,
        [userId, u.parentId, u.name, u.size, u.modifiedAt ?? null, u.replaces ?? null]
      );
      const newId = String(created.rows[0]!['id']);
      await this.blobs.createPart(newId);
      return newId;
    });
    return { id, received: 0, size: u.size, maxChunkBytes: MAX_CHUNK_BYTES };
  }

  private async findUpload(userId: string, id: string): Promise<Row> {
    const rows = UUID.test(id)
      ? await this.db.query('SELECT * FROM uploads WHERE id = $1 AND user_id = $2 AND expires_at > NOW()', [id, userId])
      : [];
    return rows[0] ?? notFound('This upload does not exist or has expired.');
  }

  async uploadState(userId: string, id: string): Promise<UploadState> {
    const row = await this.findUpload(userId, id);
    const size = Number(row['size']);
    // Moved to its final place already: only finishing is left
    const received = row['result'] || row['sealed_hash'] ? size : await this.blobs.receivedBytes(id);
    return { id, received, size, maxChunkBytes: MAX_CHUNK_BYTES };
  }

  async appendToUpload(userId: string, id: string, offset: number, body: Readable): Promise<UploadState> {
    return this.blobs.exclusive(id, async () => {
      const size = Number((await this.findUpload(userId, id))['size']);
      const received = await this.blobs.append(id, offset, size, MAX_CHUNK_BYTES, body);
      return { id, received, size, maxChunkBytes: MAX_CHUNK_BYTES };
    });
  }

  cancelUpload(userId: string, id: string): Promise<void> {
    return this.blobs.exclusive(id, async () => {
      const upload = await this.findUpload(userId, id);
      if (upload['result']) return; // Finished: the file stays
      await this.dropUpload(id);
    });
  }

  private async dropUpload(id: string): Promise<void> {
    await this.db.query('DELETE FROM uploads WHERE id = $1', [id]);
    await this.blobs.discardPart(id);
  }

  /** Can be repeated: if the first answer got lost on the way, the same one is given again. */
  completeUpload(userId: string, id: string, body: unknown): Promise<FileItem> {
    const settle = CompleteUploadSchema.parse(body ?? {});
    return this.blobs.exclusive(id, () => this.finishUpload(userId, id, settle));
  }

  private async finishUpload(userId: string, id: string, settle: CompleteUpload): Promise<FileItem> {
    const upload = await this.findUpload(userId, id);
    if (upload['result']) {
      const done = upload['result'] as FileItem;
      if (done.sha256 !== settle.sha256) conflict('ALREADY_FINISHED', 'This upload was finished with other content.');
      return done;
    }
    const { hash, size } = await this.blobs.seal(id, upload['sealed_hash'] as string | null);
    if (size !== Number(upload['size'])) {
      conflict('INCOMPLETE', 'Parts of the file are missing.', { received: size });
    }
    if (settle.sha256 !== hash) {
      await this.dropUpload(id);
      fail(HttpStatus.UNPROCESSABLE_ENTITY, 'CHECKSUM_MISMATCH', 'The file was damaged on the way. Send it again.');
    }

    const parentId = upload['parent_id'] as string | null;
    const name = settle.name ?? String(upload['name']);
    const replaces = settle.replaces ?? (upload['replaces'] as string | null);

    // Noted outside the transaction: after a crash it says where the bytes went.
    await this.db.query('UPDATE uploads SET sealed_hash = $2 WHERE id = $1', [id, hash]);
    return this.change(userId, async (tx, revision) => {
      const open = await tx.query('SELECT 1 FROM uploads WHERE id = $1 AND result IS NULL FOR UPDATE', [id]);
      if (!open.rowCount) notFound('This upload does not exist or has expired.');
      await this.folderPath(tx, userId, parentId);

      const existing = await this.childNamed(tx, userId, parentId, name);
      if (existing && (existing['kind'] !== 'file' || !replaces || existing['version_id'] !== replaces)) {
        if (existing['kind'] === 'file' && replaces) {
          conflict('VERSION_CONFLICT', 'The file changed on the server in the meantime.', { existing: toItem(existing) });
        }
        this.nameTaken(existing);
      }
      await this.checkSpace(tx, userId, size);

      await this.lockHash(tx, hash);
      await tx.query('INSERT INTO blobs (hash, size) VALUES ($1, $2) ON CONFLICT DO NOTHING', [hash, size]);
      const versionId = crypto.randomUUID();
      const modifiedAt = (upload['modified_at'] as Date | null) ?? new Date();
      let nodeId: string;
      if (existing) {
        nodeId = String(existing['id']);
        await tx.query('UPDATE nodes SET version_id = $2, revision = $3, modified_at = $4 WHERE id = $1', [
          nodeId,
          versionId,
          revision,
          modifiedAt
        ]);
      } else {
        // Also when the replaced file was deleted meanwhile: the new content must not get lost.
        const { rows } = await tx.query(
          `INSERT INTO nodes (owner_id, parent_id, name, name_key, kind, version_id, revision, modified_at)
           VALUES ($1, $2, $3, $4, 'file', $5, $6, $7) RETURNING id`,
          [userId, parentId, name, nameKey(name), versionId, revision, modifiedAt]
        );
        nodeId = String(rows[0]!['id']);
      }
      await tx.query(
        'INSERT INTO versions (id, node_id, blob_hash, size, mime_type, created_by) VALUES ($1, $2, $3, $4, $5, $6)',
        [versionId, nodeId, hash, size, mimeTypeOf(name), userId]
      );
      const item = await this.load(tx, nodeId);
      await tx.query('UPDATE uploads SET result = $2 WHERE id = $1', [id, JSON.stringify(item)]);
      // Last step before the commit: the database never points at content that is not on disk.
      await this.blobs.adopt(id, hash);
      return item;
    });
  }

  /** Storing and removing the same content must not overlap. Held until the transaction ends. */
  private async lockHash(tx: Queryable, hash: string): Promise<void> {
    await tx.query('SELECT pg_advisory_xact_lock($1::bit(64)::bigint)', [
      BigInt(`0x${hash.slice(0, 16)}`).toString(2).padStart(64, '0')
    ]);
  }

  // ── Trash ──

  trash(userId: string, id: string): Promise<void> {
    return this.change(userId, async (tx, revision) => {
      await this.pathTo(tx, userId, id);
      await tx.query('UPDATE nodes SET trashed_at = NOW(), revision = $2 WHERE id = $1', [id, revision]);
    });
  }

  async listTrash(userId: string): Promise<TrashItem[]> {
    const rows = await this.db.query(
      `SELECT ${ITEM}, (
         WITH RECURSIVE up AS (
           SELECT p.parent_id, p.name, 1 AS depth FROM nodes p WHERE p.id = n.parent_id
           UNION ALL SELECT p.parent_id, p.name, up.depth + 1 FROM nodes p JOIN up ON p.id = up.parent_id
         ) SELECT string_agg(name, '/' ORDER BY depth DESC) FROM up
       ) AS location
       ${FROM} WHERE n.owner_id = $1 AND n.trashed_at IS NOT NULL AND n.purged_at IS NULL ORDER BY n.trashed_at DESC`,
      [userId]
    );
    return rows.map((r) => ({
      ...toItem(r),
      trashedAt: iso(r['trashed_at']),
      from: `/${(r['location'] as string | null) ?? ''}`
    }));
  }

  /** Back to its folder, or to the top folder if that is gone. A taken name gets a number. */
  restore(userId: string, id: string): Promise<FileItem> {
    return this.change(userId, async (tx, revision) => {
      const node = await this.findTrashed(tx, userId, id);
      let parentId = node['parent_id'] as string | null;
      if (parentId !== null) {
        try {
          await this.folderPath(tx, userId, parentId);
        } catch {
          parentId = null;
        }
      }
      const original = String(node['name']);
      let name = original;
      for (let n = 2; await this.childNamed(tx, userId, parentId, name); n += 1) {
        name = numberedName(original, n, node['kind'] === 'file');
      }
      await tx.query(
        'UPDATE nodes SET trashed_at = NULL, parent_id = $2, name = $3, name_key = $4, revision = $5 WHERE id = $1',
        [id, parentId, name, nameKey(name), revision]
      );
      // Clients removed the content together with the folder, so they need all of it again.
      await tx.query(
        `WITH RECURSIVE down AS (
           SELECT id FROM nodes WHERE parent_id = $1 AND trashed_at IS NULL AND purged_at IS NULL
           UNION SELECT c.id FROM nodes c JOIN down ON c.parent_id = down.id
             WHERE c.trashed_at IS NULL AND c.purged_at IS NULL
         ) UPDATE nodes SET revision = $2 WHERE id IN (SELECT id FROM down)`,
        [id, revision]
      );
      return this.load(tx, id);
    });
  }

  private async findTrashed(tx: Queryable, userId: string, id: string): Promise<Row> {
    const { rows } = UUID.test(id)
      ? await tx.query(
          'SELECT * FROM nodes WHERE id = $1 AND owner_id = $2 AND trashed_at IS NOT NULL AND purged_at IS NULL',
          [id, userId]
        )
      : { rows: [] };
    return (rows[0] as Row | undefined) ?? notFound('This item is not in the trash.');
  }

  /** Deletes one trashed item for good, or all of them. Returns how many were removed. */
  async purge(userId: string, id?: string): Promise<number> {
    const { count, hashes } = await this.change(userId, async (tx, revision) => {
      if (id !== undefined) await this.findTrashed(tx, userId, id);
      const roots = await tx.query(
        `SELECT id FROM nodes WHERE owner_id = $1 AND trashed_at IS NOT NULL AND purged_at IS NULL
           AND ($2::uuid IS NULL OR id = $2)`,
        [userId, id ?? null]
      );
      return { count: roots.rows.length, hashes: await this.purgeNodes(tx, roots.rows.map((r) => r['id']), revision) };
    });
    await this.removeUnused(hashes);
    return count;
  }

  private async purgeNodes(tx: Queryable, roots: string[], revision: string): Promise<string[]> {
    const { rows } = await tx.query(
      `WITH RECURSIVE down AS (
         SELECT id FROM nodes WHERE id = ANY($1::uuid[])
         UNION SELECT c.id FROM nodes c JOIN down ON c.parent_id = down.id
       )
       UPDATE nodes SET purged_at = NOW(), version_id = NULL, revision = $2
       WHERE id IN (SELECT id FROM down) AND purged_at IS NULL RETURNING id`,
      [roots, revision]
    );
    const gone = await tx.query('DELETE FROM versions WHERE node_id = ANY($1::uuid[]) RETURNING blob_hash', [
      rows.map((r) => r['id'])
    ]);
    return [...new Set(gone.rows.map((r) => String(r['blob_hash'])))];
  }

  /** Frees content that no version refers to any more. Safe to repeat. */
  private async removeUnused(hashes: string[]): Promise<void> {
    for (const hash of hashes) {
      await this.db.tx(async (tx) => {
        await this.lockHash(tx, hash);
        const { rowCount } = await tx.query(
          'DELETE FROM blobs WHERE hash = $1 AND NOT EXISTS (SELECT 1 FROM versions WHERE blob_hash = $1)',
          [hash]
        );
        if (rowCount) await this.blobs.remove(hash);
      });
    }
  }

  // ── Sync ──

  /**
   * Everything that changed after the given number, oldest first. A parent can come later than its
   * children, so clients collect until hasMore is false and apply the changes then.
   */
  async changesSince(userId: string, since: number, limit = 500): Promise<SyncChanges> {
    const read = (extra: string, params: unknown[]) =>
      this.db.query(
        `SELECT ${ITEM} ${FROM} WHERE n.owner_id = $1 AND n.revision > $2 ${extra} ORDER BY n.revision, n.id LIMIT $3`,
        [userId, since, ...params]
      );
    let rows = await read('', [limit + 1]);
    const hasMore = rows.length > limit;
    if (hasMore) {
      // One change can touch many items. Never cut through it, or the cursor would skip the rest.
      const cut = String(rows[limit]!['revision']);
      const whole = rows.filter((r) => String(r['revision']) !== cut);
      rows = whole.length ? whole : await read('AND n.revision = $4', [10_000_000, cut]);
    }
    const changes = rows.map(
      (r): SyncChange => ({
        ...toItem(r),
        revision: Number(r['revision']),
        deleted: Boolean(r['trashed_at'] ?? r['purged_at'])
      })
    );
    return { changes, cursor: changes.at(-1)?.revision ?? since, hasMore };
  }

  // ── Housekeeping ──

  async cleanUp(): Promise<void> {
    await this.db.query('DELETE FROM uploads WHERE expires_at <= NOW()');
    const known = new Set((await this.db.query('SELECT id FROM uploads WHERE result IS NULL')).map((r) => String(r['id'])));
    for (const part of await this.blobs.listParts()) {
      if (known.has(part) || !UUID.test(part)) continue;
      // A finishing upload has already left the table inside its own transaction; look again after a moment.
      if (await this.isAbandoned(part)) await this.blobs.discardPart(part);
    }

    const due = await this.db.query(
      `SELECT owner_id, id FROM nodes WHERE trashed_at < NOW() - ${TRASH_LIFETIME} AND purged_at IS NULL LIMIT 1000`
    );
    for (const r of due) {
      await this.purge(String(r['owner_id']), String(r['id'])).catch((err: unknown) => {
        this.logger.warn(`Trash item skipped: ${err instanceof Error ? err.message : 'unknown error'}`);
      });
    }
    const unused = await this.db.query(
      'SELECT hash FROM blobs b WHERE NOT EXISTS (SELECT 1 FROM versions v WHERE v.blob_hash = b.hash) LIMIT 1000'
    );
    await this.removeUnused(unused.map((r) => String(r['hash'])));
  }

  private readonly suspects = new Map<string, number>();
  private async isAbandoned(part: string): Promise<boolean> {
    const first = this.suspects.get(part);
    if (first === undefined) {
      this.suspects.set(part, Date.now());
      return false;
    }
    if (Date.now() - first < 60 * 60_000) return false;
    this.suspects.delete(part);
    return (await this.db.query('SELECT 1 FROM uploads WHERE id = $1', [part])).length === 0;
  }
}
