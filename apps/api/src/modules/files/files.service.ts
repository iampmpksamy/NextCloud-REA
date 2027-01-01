import crypto from 'node:crypto';
import type { Readable } from 'node:stream';
import { HttpException, HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import {
  CompleteUploadSchema,
  CreateFolderSchema,
  DecideVersionsSchema,
  RestoreItemSchema,
  splitConflictName,
  StartUploadSchema,
  UpdateNodeSchema,
  type CompleteUpload,
  type Expected,
  type FileItem,
  type FileVersion,
  type FolderListing,
  type Taken,
  type TrashItem,
  type UpdateNode,
  type UnfinishedUpload,
  type UploadState
} from '@dainas/shared-types';
import { conflict, fail, notFound } from '../../common/errors';
import { Turns } from '../../common/turns';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database, type Queryable } from '../../database/database.service';
import { type Access, type Locked, addUsed, rowsOf, SpacesService, USED_BY_SPACE, UUID } from '../spaces/spaces.service';
import { AuditService } from '../system/audit.service';
import { backupWorks } from '../backup/limit';
import { BACKUP_LOCK } from '../backup/lock';
import { FEW_LEFTOVERS, LEFTOVERS_ACCEPTED } from '../backup/leftovers';
import { lockHash, namedNowhere, neededElsewhere } from '../backup/sides';
import { BlobStore } from './blob-store';
import { LocksService } from './locks.service';
import { mimeTypeOf } from './mime';
import { carryTags, showTags } from './tags.service';
import { lookLater } from './pictures.service';
import { readLater as wordsLater } from './texts.service';

export const MAX_CHUNK_BYTES = 32 * 1024 * 1024;
const UPLOAD_LIFETIME = "INTERVAL '7 days'";
const TRASH_LIFETIME = "INTERVAL '30 days'";
/** From the moment when newer content took its place. */
const VERSION_LIFETIME = "INTERVAL '90 days'";
const MAX_OPEN_UPLOADS = 200;
/** Most items that are copied, or packed for a download, at once. */
export const MOST_ITEMS = 50_000;
/** Of all paths in one download. */
const MOST_PATH_CHARS = 32_000_000;
/** Folders in folders. Each step costs time with everything that asks for the way to an item. */
const MOST_LEVELS = 100;

/** Space that open uploads take: all of it while they are active, otherwise what has arrived. */
const ACTIVE = "touched_at > NOW() - INTERVAL '1 hour'";
const TAKEN = `CASE WHEN ${ACTIVE} THEN size ELSE received END`;
/** Arbitrary constant: uploads reserve their space one after the other. */
const SPACE_LOCK = 620_114_003;

type Row = Record<string, unknown>;
/** `replace`: only the item that somebody was asked about, if it is named. */
export type Settle = Taken | { replace: string };
export interface Content {
  item: FileItem;
  read(start: number, end: number): Promise<Readable>;
}
/** What is found out about new content afterwards, by the worker. */
const readLater = async (tx: Queryable, versionId: string): Promise<void> => {
  await wordsLater(tx, versionId);
  await lookLater(tx, versionId);
};
/** One line of a folder with everything inside, for packing. Folders end with a slash. */
export interface TreeEntry {
  path: string;
  hash: string | null;
  size: number;
  modifiedAt: Date;
}
const UPLOAD_GONE = 'This upload does not exist or has expired.';
export const NOTHING_TO_DECIDE = 'There is nothing to decide here any more.';
const VERSION_GONE = 'This version does not exist any more.';

const ITEM = `n.id, n.parent_id, n.name, n.kind, n.version_id, n.created_at, n.modified_at, n.revision,
  n.trashed_at, n.purged_at, v.size, v.mime_type, v.blob_hash`;
export const ITEM_COLUMNS = ITEM;
export const ITEM_FROM = 'FROM nodes n LEFT JOIN versions v ON v.id = n.version_id';

const iso = (value: unknown) => (value as Date).toISOString();
/**
 * Names with the same key cannot lie side by side. Windows knows no difference between "A.txt" and "a.txt", nor
 * between "a.txt" and "a.txt. ": there one file would replace the other. The apps have the same rule, see ADR-024.
 */
export const nameKey = (name: string) => {
  const lower = name.toLowerCase();
  return lower.replace(/[. ]+$/, '') || lower;
};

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

export function toItem(r: Row): FileItem {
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

/** What lies in folder $2. Written like the index `nodes_name`: any other form reads the whole table. */
const TOP = `'00000000-0000-0000-0000-000000000000'`;
const IN_FOLDER = `COALESCE(n.parent_id, ${TOP}) = COALESCE($2::uuid, ${TOP})`;

/** For the person who asks. Nobody else learns what they have marked. */
export async function markFavourites(db: Database, userId: string, items: FileItem[]): Promise<void> {
  const marked = new Set((await db.query('SELECT node_id FROM favourites WHERE user_id = $1', [userId])).map((r) => String(r['node_id'])));
  for (const item of items) if (marked.has(item.id)) item.favourite = true;
}

/** Second versions whose first one lies beside them, while nobody has decided. `items`: a whole folder. */
async function markSecondVersions(db: Database, items: FileItem[]): Promise<void> {
  const files = new Set(items.filter((i) => i.kind === 'file').map((i) => nameKey(i.name)));
  const second = items.filter((i) => {
    const first = i.kind === 'file' && splitConflictName(i.name);
    return first && files.has(nameKey(first.name));
  });
  if (!second.length) return;
  const open = new Set((await db.query('SELECT id FROM nodes WHERE id = ANY($1::uuid[]) AND NOT both_stay', [second.map((i) => i.id)])).map((r) => String(r['id'])));
  for (const item of second) if (open.has(item.id)) item.secondVersion = true;
}

@Injectable()
export class FilesService {
  private readonly logger = new Logger(FilesService.name);

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(BlobStore) private readonly blobs: BlobStore,
    @Inject(SpacesService) private readonly spaces: SpacesService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(LocksService) private readonly locks: LocksService,
    @Inject(APP_CONFIG) private readonly config: AppConfig
  ) {}

  /** Copies end here. Tests make it smaller. */
  mostInSpace = 2_000_000;

  // ── Reading ──

  /** The item and its folders from the top down, or 404 if any of them is in the trash or in another space. */
  private async pathTo(q: Queryable | Database, spaceId: string, id: string): Promise<Row[]> {
    if (!UUID.test(id)) notFound();
    const sql = `
      WITH RECURSIVE up AS (
        SELECT id, parent_id, 0 AS depth FROM nodes WHERE id = $1 AND space_id = $2
        UNION ALL
        SELECT p.id, p.parent_id, up.depth + 1 FROM nodes p JOIN up ON p.id = up.parent_id
      )
      SELECT ${ITEM} FROM up JOIN nodes n ON n.id = up.id LEFT JOIN versions v ON v.id = n.version_id
      ORDER BY up.depth DESC`;
    const rows = await rowsOf(q, sql, [id, spaceId]);
    if (!rows.length || rows.some((r) => r['trashed_at'] || r['purged_at'])) notFound();
    return rows;
  }

  private async folderPath(q: Queryable | Database, spaceId: string, id: string | null): Promise<Row[]> {
    if (id === null) return [];
    const rows = await this.pathTo(q, spaceId, id);
    if (rows.at(-1)!['kind'] !== 'folder') fail(HttpStatus.BAD_REQUEST, 'NOT_A_FOLDER', 'This is not a folder.');
    return rows;
  }

  /** A folder knows its space; for the top folder it has to be named. */
  private async spaceFor(userId: string, spaceId: string | null, folderId: string | null): Promise<string> {
    if (folderId === null) return (await this.spaces.enter(this.db, userId, spaceId)).spaceId;
    const own = await this.spaces.ofNode(userId, folderId);
    if (spaceId !== null && spaceId !== own) notFound();
    return own;
  }

  async list(userId: string, spaceId: string | null, folderId: string | null): Promise<FolderListing> {
    const space = folderId === null ? await this.spaces.enter(this.db, userId, spaceId) : await this.spaces.reach(this.db, userId, folderId);
    if (spaceId !== null && spaceId !== space.spaceId) notFound();
    if (space.share && spaceId !== null) notFound(); // The space itself is not theirs to name
    const whole = await this.folderPath(this.db, space.spaceId, folderId);
    // What lies above a shared folder is nobody else's business
    const path = space.share ? whole.slice(whole.findIndex((r) => r['id'] === space.share!.rootId)) : whole;
    const rows = await this.db.query(
      `SELECT ${ITEM} ${ITEM_FROM}
       WHERE n.space_id = $1 AND ${IN_FOLDER} AND n.trashed_at IS NULL AND n.purged_at IS NULL
       ORDER BY n.kind = 'file', n.name_key`,
      [space.spaceId, folderId]
    );
    const items = rows.map(toItem);
    await markFavourites(this.db, userId, items);
    await this.locks.show(items);
    if (space.share?.rights !== 'view') await markSecondVersions(this.db, items);
    if (!space.share) await showTags(this.db, items);
    if (!space.share && space.role !== 'member') await this.addAccess(items, path.map((r) => String(r['id'])), userId);
    return {
      space: space.share ? null : { id: space.spaceId, kind: space.kind, name: space.name, role: space.role },
      share: space.share ? { id: space.share.id, rights: space.share.rights, by: space.share.by } : null,
      path: path.map((r) => ({ id: String(r['id']), name: String(r['name']) })),
      items
    };
  }

  /** Who else reaches each item. Shares of the folders above count for all of them. */
  private async addAccess(items: FileItem[], above: string[], userId: string): Promise<void> {
    if (!items.length) return;
    const rows = await this.db.query(
      `SELECT h.node_id, h.kind = 'link' AS link, CASE h.kind WHEN 'person' THEN ARRAY[h.user_id::text]
         WHEN 'space' THEN ARRAY(SELECT m.user_id::text FROM memberships m WHERE m.space_id = h.space_id) ELSE '{}' END AS people
       FROM shares h WHERE h.node_id = ANY($1::uuid[]) AND (h.expires_at IS NULL OR h.expires_at > NOW())`,
      [[...above, ...items.map((i) => i.id)]]
    );
    const byNode = new Map<string, Row[]>();
    for (const r of rows) byNode.set(String(r['node_id']), [...(byNode.get(String(r['node_id'])) ?? []), r]);
    const upper = above.flatMap((id) => byNode.get(id) ?? []);
    for (const item of items) {
      const mine = [...upper, ...(byNode.get(item.id) ?? [])];
      const people = new Set(mine.flatMap((r) => r['people'] as string[]));
      people.delete(userId);
      item.access = { people: people.size, link: mine.some((r) => r['link']) };
    }
  }

  async get(userId: string, id: string): Promise<FileItem> {
    const { spaceId, share } = await this.spaces.reach(this.db, userId, id);
    const item = toItem((await this.pathTo(this.db, spaceId, id)).at(-1)!);
    return share?.rootId === id ? { ...item, parentId: null } : item;
  }

  /** For members of the space. What a file said before it was shared is not part of the share. */
  private async getOwn(userId: string, id: string): Promise<FileItem> {
    return toItem((await this.pathTo(this.db, await this.spaces.ofNode(userId, id), id)).at(-1)!);
  }

  async openContent(userId: string, id: string): Promise<Content> {
    const item = await this.get(userId, id);
    if (item.kind !== 'file' || !item.sha256) fail(HttpStatus.BAD_REQUEST, 'NOT_A_FILE', 'Folders have no content.');
    return { item, read: (start, end) => this.blobs.open(item.sha256!, item.size, start, end) };
  }

  /** An item with everything inside it that is not in the trash. The paths begin with its own name. */
  private async treeOf(root: Row): Promise<TreeEntry[]> {
    const rows = await this.db.query(
      `WITH RECURSIVE down AS (
         SELECT id FROM nodes WHERE id = $1
         UNION ALL SELECT c.id FROM nodes c JOIN down ON c.parent_id = down.id WHERE c.trashed_at IS NULL AND c.purged_at IS NULL
       ) SELECT n.id, n.parent_id, n.name, n.kind, n.modified_at, v.blob_hash, v.size FROM down JOIN nodes n ON n.id = down.id LEFT JOIN versions v ON v.id = n.version_id LIMIT $2`,
      [root['id'], MOST_ITEMS + 1]
    );
    if (rows.length > MOST_ITEMS) this.tooMany();
    const byId = new Map(rows.map((r) => [String(r['id']), r]));
    const paths = new Map<string, string>();
    let left = MOST_PATH_CHARS;
    const pathOf = (r: Row): string => {
      const id = String(r['id']);
      let path = paths.get(id);
      if (path === undefined) {
        path = `${id === root['id'] ? '' : pathOf(byId.get(String(r['parent_id']))!)}${String(r['name'])}${r['kind'] === 'folder' ? '/' : ''}`;
        // Long names in deep folders: together they could fill the memory
        if ((left -= path.length) < 0) fail(HttpStatus.UNPROCESSABLE_ENTITY, 'TOO_MANY_ITEMS', 'The names of all these folders together are too long. Take the folders inside one after the other.');
        paths.set(id, path);
      }
      return path;
    };
    return rows
      .map((r) => ({ path: pathOf(r), hash: (r['blob_hash'] as string | null) ?? null, size: Number(r['size'] ?? 0), modifiedAt: r['modified_at'] as Date }))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  tooMany(): never {
    fail(HttpStatus.UNPROCESSABLE_ENTITY, 'TOO_MANY_ITEMS', `At most ${MOST_ITEMS.toLocaleString('en')} items at once. Take the folders inside one after the other.`);
  }

  async tree(userId: string, id: string): Promise<TreeEntry[]> {
    const { spaceId } = await this.spaces.reach(this.db, userId, id);
    return this.treeOf((await this.pathTo(this.db, spaceId, id)).at(-1)!);
  }

  async publicTree(rootId: string, id: string): Promise<TreeEntry[]> {
    return this.treeOf((await this.insideOf(rootId, id)).path.at(-1)!);
  }

  // ── Through a public link ──

  /** One item inside the shared one, as a path that begins there. */
  private async insideOf(rootId: string, id: string): Promise<{ spaceId: string; path: Row[] }> {
    const [r] = UUID.test(id) ? await this.db.query('SELECT space_id FROM nodes WHERE id = $1', [rootId]) : [];
    if (!r) notFound();
    const spaceId = String(r['space_id']);
    const whole = await this.pathTo(this.db, spaceId, id);
    const from = whole.findIndex((x) => x['id'] === rootId);
    return from < 0 ? notFound() : { spaceId, path: whole.slice(from) };
  }

  async publicItem(rootId: string, id: string): Promise<FileItem> {
    return toItem((await this.insideOf(rootId, id)).path.at(-1)!);
  }

  async publicContent(rootId: string, id: string): Promise<Content> {
    const item = await this.publicItem(rootId, id);
    if (item.kind !== 'file' || !item.sha256) fail(HttpStatus.BAD_REQUEST, 'NOT_A_FILE', 'Folders have no content.');
    return { item, read: (start, end) => this.blobs.open(item.sha256!, item.size, start, end) };
  }

  async publicFolder(rootId: string, id: string): Promise<{ path: FileItem[]; items: FileItem[] }> {
    const { spaceId, path } = await this.insideOf(rootId, id);
    if (path.at(-1)!['kind'] !== 'folder') fail(HttpStatus.BAD_REQUEST, 'NOT_A_FOLDER', 'This is not a folder.');
    const rows = await this.db.query(
      `SELECT ${ITEM} ${ITEM_FROM} WHERE n.space_id = $1 AND n.parent_id = $2 AND n.trashed_at IS NULL AND n.purged_at IS NULL ORDER BY n.kind = 'file', n.name_key`,
      [spaceId, id]
    );
    return { path: path.map(toItem), items: rows.map(toItem) };
  }

  // ── Versions ──

  /** Newest first. The current one is the first in the list, also after an older one was brought back. */
  async listVersions(userId: string, id: string): Promise<FileVersion[]> {
    const item = await this.getOwn(userId, id);
    if (item.kind !== 'file') fail(HttpStatus.BAD_REQUEST, 'NOT_A_FILE', 'Folders have no versions.');
    const rows = await this.db.query(
      `SELECT v.id, v.size, v.created_at, v.replaced_at + ${VERSION_LIFETIME} AS kept_until, u.id AS author, u.display_name
       FROM versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.node_id = $1 ORDER BY v.replaced_at IS NOT NULL, v.created_at DESC, v.id`,
      [id]
    );
    return rows.map((r) => ({
      id: String(r['id']),
      size: Number(r['size']),
      createdAt: iso(r['created_at']),
      author: r['author'] ? { id: String(r['author']), displayName: String(r['display_name']) } : null,
      current: r['id'] === item.versionId,
      keptUntil: r['kept_until'] ? iso(r['kept_until']) : null
    }));
  }

  async openVersion(userId: string, id: string, versionId: string): Promise<Content> {
    const item = await this.getOwn(userId, id);
    const [r] = UUID.test(versionId) ? await this.db.query('SELECT blob_hash, size, mime_type FROM versions WHERE id = $1 AND node_id = $2', [versionId, id]) : [];
    if (!r) notFound(VERSION_GONE);
    const [hash, size] = [String(r['blob_hash']), Number(r['size'])];
    return { item: { ...item, size, sha256: hash, mimeType: String(r['mime_type']) }, read: (start, end) => this.blobs.open(hash, size, start, end) };
  }

  /** The older content becomes current as a new version. Nothing is overwritten, so this can be undone the same way. */
  async restoreVersion(userId: string, id: string, versionId: string): Promise<FileItem> {
    return this.change(userId, await this.spaces.ofNode(userId, id), async (tx, { spaceId, revision }) => {
      const node = (await this.pathTo(tx, spaceId, id)).at(-1)!;
      if (node['version_id'] === versionId) return toItem(node);
      await this.locks.mustBeFree(tx, id);
      if (!UUID.test(versionId)) notFound(VERSION_GONE);
      const { rows } = await tx.query('SELECT blob_hash, size, mime_type FROM versions WHERE id = $1 AND node_id = $2', [versionId, id]);
      if (!rows[0]) notFound(VERSION_GONE);
      const size = Number(rows[0]['size']);
      await this.checkSpace(tx, spaceId, size + (await this.openBytes(tx, spaceId)));
      const newId = crypto.randomUUID();
      await this.replaceVersion(tx, id, newId, revision, new Date());
      await tx.query('INSERT INTO versions (id, node_id, blob_hash, size, mime_type, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [
        newId, id, rows[0]['blob_hash'], size, mimeTypeOf(String(node['name'])), userId
      ]);
      await readLater(tx, newId);
      await addUsed(tx, spaceId, size);
      return this.load(tx, id);
    });
  }

  /** Of two versions side by side. Nothing is lost: what is not kept becomes an older version of the file. */
  async decideVersions(userId: string, id: string, body: unknown): Promise<FileItem[]> {
    const { keep, seen } = DecideVersionsSchema.parse(body);
    return this.changeAt(userId, id, async (tx, space) => {
      this.mustBeInside(space, id);
      const copy = (await this.pathTo(tx, space.spaceId, id)).at(-1)!;
      const first = copy['kind'] === 'file' ? splitConflictName(String(copy['name'])) : null;
      const original = first && (await this.childNamed(tx, space.spaceId, copy['parent_id'] as string | null, first.name));
      const { rows } = await tx.query('SELECT 1 FROM nodes WHERE id = $1 AND NOT both_stay', [id]);
      if (!original || original['kind'] !== 'file' || !rows.length) notFound(NOTHING_TO_DECIDE);
      if (copy['version_id'] !== seen.copy || original['version_id'] !== seen.original) conflict('ITEM_CHANGED', 'One of the versions has just changed. Compare them again.');
      if (keep === 'both') {
        await tx.query('UPDATE nodes SET both_stay = TRUE WHERE id = $1', [id]);
        return [toItem(original), toItem(copy)];
      }
      const to = String(original['id']);
      await this.locks.mustBeFree(tx, to);
      await this.locks.mustBeFree(tx, id);
      await this.locks.forget(tx, id);
      if (keep === 'copy') await this.replaceVersion(tx, to, seen.copy, space.revision, copy['modified_at'] as Date);
      else await tx.query('UPDATE versions SET replaced_at = NOW() WHERE id = $1', [seen.copy]);
      await tx.query('UPDATE versions SET node_id = $2 WHERE node_id = $1', [id, to]);
      await this.purgeNodes(tx, space.spaceId, [id], space.revision);
      return [await this.load(tx, to)];
    });
  }

  /** The version that was current starts to age. The new one is inserted in the same transaction. */
  private async replaceVersion(tx: Queryable, nodeId: string, versionId: string, revision: string, modifiedAt: Date): Promise<void> {
    await tx.query('UPDATE versions SET replaced_at = NOW() WHERE id = (SELECT version_id FROM nodes WHERE id = $1)', [nodeId]);
    await tx.query('UPDATE nodes SET version_id = $2, revision = $3, modified_at = $4 WHERE id = $1', [nodeId, versionId, revision, modifiedAt]);
  }

  /** What was replaced long ago. The current version never carries a date, so it can never be among them. */
  private async expireVersions(): Promise<void> {
    for (const end = Date.now() + 60_000; !this.stopping && Date.now() < end; ) {
      const due = await this.db.query(
        `SELECT DISTINCT n.space_id FROM versions v JOIN nodes n ON n.id = v.node_id WHERE v.replaced_at < NOW() - ${VERSION_LIFETIME} LIMIT 20`
      );
      if (!due.length) return;
      for (const { space_id: spaceId } of due) {
        const hashes = await this.db.tx(async (tx) => {
          await tx.query('SELECT 1 FROM spaces WHERE id = $1 FOR UPDATE', [spaceId]);
          const { rows } = await tx.query(
            `DELETE FROM versions WHERE id IN (
               SELECT v.id FROM versions v JOIN nodes n ON n.id = v.node_id
               WHERE n.space_id = $1 AND v.replaced_at < NOW() - ${VERSION_LIFETIME} AND n.version_id IS DISTINCT FROM v.id LIMIT 500)
             RETURNING blob_hash, size`,
            [spaceId]
          );
          await addUsed(tx, String(spaceId), -rows.reduce((sum, r) => sum + Number(r['size']), 0));
          return [...new Set(rows.map((r) => String(r['blob_hash'])))];
        });
        if (!hashes.length) return; // Nothing that may go: the same ones would come again
        await this.removeUnused(hashes);
      }
    }
  }

  // ── Changing ──

  /** One change in one space. Access is checked again under its lock. */
  private change<T>(
    userId: string,
    spaceId: string,
    work: (tx: Queryable, space: Locked) => Promise<T>
  ): Promise<T> {
    return this.db.tx(async (tx) => work(tx, await this.spaces.lock(tx, userId, spaceId)));
  }

  /** The same at one item, which may also have been shared for editing. */
  private changeAt<T>(userId: string, nodeId: string, work: (tx: Queryable, space: Locked) => Promise<T>): Promise<T> {
    return this.db.tx(async (tx) => work(tx, await this.spaces.lockAt(tx, userId, nodeId)));
  }

  /** The shared item itself belongs to whoever shared it: its name, its place, and whether it exists. */
  private mustBeInside(access: Access, id: string): void {
    if (access.share?.rootId === id) {
      fail(HttpStatus.FORBIDDEN, 'SHARED_ITEM', 'Only whoever shared this can rename, move or delete it. You can change what is inside.');
    }
  }

  private async childNamed(tx: Queryable, spaceId: string, parentId: string | null, name: string): Promise<Row | null> {
    const { rows } = await tx.query(
      `SELECT ${ITEM} ${ITEM_FROM} WHERE n.space_id = $1 AND ${IN_FOLDER} AND n.name_key = $3
         AND n.trashed_at IS NULL AND n.purged_at IS NULL`,
      [spaceId, parentId, nameKey(name)]
    );
    return (rows[0] as Row | undefined) ?? null;
  }

  private nameTaken(existing: Row): never {
    return conflict('NAME_TAKEN', `"${String(existing['name'])}" already exists here.`, { existing: toItem(existing) });
  }

  /** Counts what lies in the trash too, because it can come back to its folder. */
  private async mustNotBeTooDeep(tx: Queryable, target: Row[], id: string | null): Promise<void> {
    const { rows } = id
      ? await tx.query(
          `WITH RECURSIVE down AS (SELECT $1::uuid AS id, 1 AS level UNION ALL SELECT n.id, down.level + 1 FROM nodes n JOIN down ON n.parent_id = down.id WHERE n.purged_at IS NULL)
           SELECT MAX(level) AS levels FROM down`,
          [id]
        )
      : { rows: [{ levels: 1 }] };
    if (target.length + Number(rows[0]!['levels']) > MOST_LEVELS) {
      fail(HttpStatus.UNPROCESSABLE_ENTITY, 'TOO_DEEP', `Folders can lie inside each other up to ${MOST_LEVELS} levels.`);
    }
  }

  /** The type goes by the name, so it changes together with the ending. */
  private async retype(tx: Queryable, id: string, name: string): Promise<void> {
    await tx.query('UPDATE versions SET mime_type = $2 WHERE id = (SELECT version_id FROM nodes WHERE id = $1)', [id, mimeTypeOf(name)]);
    const { rows } = await tx.query('SELECT version_id FROM nodes WHERE id = $1 AND version_id IS NOT NULL', [id]);
    if (rows[0]) await readLater(tx, String(rows[0]['version_id']));
  }

  /** The name to use at the new place. Whatever was there before stays, unless `taken` says otherwise. */
  private async settleName(tx: Queryable, space: Locked, parentId: string | null, path: Row[], name: string, taken: Settle, copying = false): Promise<string> {
    const node = path.at(-1)!;
    const existing = await this.childNamed(tx, space.spaceId, parentId, name);
    if (!existing) return name;
    const itself = existing['id'] === node['id'];
    if (itself && !copying) return name;
    if (taken === 'number' || itself) {
      for (let n = 2; ; n += 1) {
        const next = numberedName(name, n, node['kind'] === 'file');
        if (!(await this.childNamed(tx, space.spaceId, parentId, next))) return next;
      }
    }
    if (taken === 'ask' || (typeof taken === 'object' && taken.replace !== existing['id'])) this.nameTaken(existing);
    if (path.some((r) => r['id'] === existing['id'])) {
      conflict('REPLACES_ITS_FOLDER', `"${String(existing['name'])}" cannot be replaced, because this item lies inside it.`);
    }
    await this.toTrash(tx, String(existing['id']), space.revision, space.userId);
    return name;
  }

  private async load(tx: Queryable, id: string): Promise<FileItem> {
    return toItem((await tx.query(`SELECT ${ITEM} ${ITEM_FROM} WHERE n.id = $1`, [id])).rows[0] as Row);
  }

  /** `instead`: takes the place of something that goes to the trash, but never of a folder that `for` lies in. */
  async createFolder(userId: string, body: unknown, instead?: { replace: string; for: string }): Promise<FileItem> {
    const { spaceId, parentId, name } = CreateFolderSchema.parse(body);
    const create = async (tx: Queryable, space: Locked): Promise<FileItem> => {
      await this.mustNotBeTooDeep(tx, await this.folderPath(tx, space.spaceId, parentId), null);
      const taken = await this.childNamed(tx, space.spaceId, parentId, name);
      if (taken && instead) {
        const { spaceId: at } = await this.spaces.reach(tx, userId, instead.for);
        await this.settleName(tx, space, parentId, await this.pathTo(tx, at, instead.for), name, instead);
      } else if (taken) this.nameTaken(taken);
      const { rows } = await tx.query(
        `INSERT INTO nodes (space_id, parent_id, name, name_key, kind, revision) VALUES ($1, $2, $3, $4, 'folder', $5)
         RETURNING id`,
        [space.spaceId, parentId, name, nameKey(name), space.revision]
      );
      return this.load(tx, String(rows[0]!['id']));
    };
    if (parentId === null) return this.change(userId, await this.spaceFor(userId, spaceId ?? null, null), create);
    return this.changeAt(userId, parentId, (tx, space) => {
      if (spaceId && (space.share || space.spaceId !== spaceId)) notFound();
      return create(tx, space);
    });
  }

  /** Renames, moves, or both. */
  async update(userId: string, id: string, body: unknown, taken: Settle = 'ask'): Promise<FileItem> {
    const wanted = UpdateNodeSchema.parse(body);
    const here = await this.spaces.reach(this.db, userId, id);
    if (here.share) return this.updateShared(userId, id, wanted, taken);
    const from = here.spaceId;
    const to =
      wanted.parentId === undefined || (wanted.parentId === null && wanted.spaceId === undefined)
        ? from
        : await this.spaceFor(userId, wanted.spaceId ?? null, wanted.parentId);
    if (from !== to) return this.moveToSpace(userId, id, from, to, wanted.parentId ?? null, taken, wanted.name, wanted.expected);
    return this.change(userId, from, async (tx, space) => {
      const path = await this.pathTo(tx, from, id);
      const node = path.at(-1)!;
      this.mustStillBe(node, wanted.expected);
      const parentId = wanted.parentId === undefined ? (node['parent_id'] as string | null) : wanted.parentId;
      return this.rename(tx, space, path, wanted.name ?? String(node['name']), parentId, taken);
    });
  }

  /** One step for each name, from the top folder of a space or from a folder. Ask `get` whether the person may see what is found. */
  async findByNames(at: { spaceId: string } | { folderId: string }, names: string[]): Promise<string | null> {
    if (!names.length) return 'folderId' in at ? at.folderId : null;
    const [r] = await this.db.query(
      `WITH RECURSIVE walk AS (
         SELECT ${'spaceId' in at ? '$1::uuid' : '(SELECT space_id FROM nodes WHERE id = $1)'} AS space, ${'spaceId' in at ? `${TOP}::uuid` : '$1::uuid'} AS id, 0 AS step
         UNION ALL SELECT walk.space, n.id, walk.step + 1 FROM walk JOIN nodes n ON n.space_id = walk.space AND COALESCE(n.parent_id, ${TOP}) = walk.id
           AND n.name_key = ($2::text[])[walk.step + 1] AND n.trashed_at IS NULL AND n.purged_at IS NULL WHERE walk.step < $3
       ) SELECT id FROM walk WHERE step = $3`,
      ['spaceId' in at ? at.spaceId : at.folderId, names.map(nameKey), names.length]
    );
    return r ? String(r['id']) : null;
  }

  /** Some programs copy a file and then say when it was changed. */
  async setModified(userId: string, id: string, at: Date): Promise<void> {
    await this.changeAt(userId, id, async (tx, { spaceId, revision }) => {
      await this.pathTo(tx, spaceId, id);
      await this.locks.mustBeFree(tx, id);
      await tx.query('UPDATE nodes SET modified_at = $2, revision = $3 WHERE id = $1', [id, at, revision]);
    });
  }

  /** For devices that were away: somebody else may have been faster. */
  private mustStillBe(node: Row, expected: Expected | undefined, rootId?: string): void {
    if (!expected) return;
    const now = toItem(node);
    if (now.id === rootId) now.parentId = null; // Not told to others
    const same = (Object.keys(expected) as Array<keyof Expected>).every((key) => expected[key] === undefined || expected[key] === now[key]);
    if (!same) conflict('ITEM_CHANGED', 'This was changed on the server in the meantime.', { existing: now });
  }

  /**
   * Who sees only a shared folder has to hear that something left it. And what comes into one is new
   * there with everything inside, although nothing inside has changed.
   */
  private async moved(tx: Queryable, id: string, above: Row[], target: Row[], revision: string): Promise<void> {
    const from = above.at(-1)?.['id'];
    if (from) {
      await tx.query(
        `INSERT INTO departures (node_id, from_parent, revision) VALUES ($1, $2, $3)
         ON CONFLICT (node_id, from_parent) DO UPDATE SET revision = EXCLUDED.revision`,
        [id, from, revision]
      );
    }
    const known = above.map((r) => r['id']);
    const entered = target.map((r) => r['id']).filter((folder) => !known.includes(folder));
    // Also shares that have ended by their date: the date can still be changed
    const { rowCount } = await tx.query(`SELECT 1 FROM shares WHERE node_id = ANY($1::uuid[]) AND kind <> 'link' LIMIT 1`, [entered]);
    if (rowCount) await this.tellAgain(tx, id, revision);
  }

  /** Everything inside, for clients that do not have it. */
  private async tellAgain(tx: Queryable, id: string, revision: string): Promise<void> {
    await tx.query(
      `WITH RECURSIVE down AS (
         SELECT id FROM nodes WHERE parent_id = $1 AND trashed_at IS NULL AND purged_at IS NULL
         UNION SELECT c.id FROM nodes c JOIN down ON c.parent_id = down.id
           WHERE c.trashed_at IS NULL AND c.purged_at IS NULL
       ) UPDATE nodes SET revision = $2 WHERE id IN (SELECT id FROM down)`,
      [id, revision]
    );
  }

  /** Under the lock of the space. */
  private async rename(tx: Queryable, space: Locked, path: Row[], wanted: string, parentId: string | null, taken: Settle): Promise<FileItem> {
    const id = String(path.at(-1)!['id']);
    // What is locked inside a folder goes along with it
    await this.locks.mustBeFree(tx, id);
    const target = await this.folderPath(tx, space.spaceId, parentId);
    if (target.some((r) => r['id'] === id)) {
      fail(HttpStatus.BAD_REQUEST, 'MOVE_INTO_ITSELF', 'A folder cannot be moved into itself.');
    }
    if (parentId !== path.at(-1)!['parent_id']) await this.mustNotBeTooDeep(tx, target, id);
    const name = await this.settleName(tx, space, parentId, path, wanted, taken);
    if (name !== path.at(-1)!['name']) await this.retype(tx, id, name);
    await tx.query('UPDATE nodes SET name = $2, name_key = $3, parent_id = $4, revision = $5 WHERE id = $1', [id, name, nameKey(name), parentId, space.revision]);
    if (parentId !== path.at(-1)!['parent_id']) await this.moved(tx, id, path.slice(0, -1), target, space.revision);
    return this.load(tx, id);
  }

  /** Within the folder that was shared. Nothing is taken out of it, and nobody learns what lies beside it. */
  private updateShared(userId: string, id: string, wanted: UpdateNode, taken: Settle): Promise<FileItem> {
    return this.changeAt(userId, id, async (tx, access) => {
      if (!access.share) conflict('ACCESS_CHANGED', 'Your access to this item has changed. Load the page again.');
      this.mustBeInside(access, id);
      const path = await this.pathTo(tx, access.spaceId, id);
      const node = path.at(-1)!;
      this.mustStillBe(node, wanted.expected);
      const parentId = wanted.parentId === undefined ? String(node['parent_id']) : wanted.parentId;
      if (parentId !== node['parent_id'] || wanted.spaceId) {
        const target = parentId === null || wanted.spaceId ? null : await this.spaces.reach(tx, userId, parentId);
        if (!target || target.spaceId !== access.spaceId || target.share?.rootId !== access.share.rootId) {
          fail(HttpStatus.FORBIDDEN, 'LEAVES_SHARE', 'This can only be moved inside the folder that was shared with you.');
        }
      }
      return this.rename(tx, access, path, wanted.name ?? String(node['name']), parentId, taken);
    });
  }

  /**
   * Into another space, with everything inside and all versions. The items get new IDs there and
   * leave a trace of deletion here, so that the devices of both spaces learn about it.
   */
  private moveToSpace(
    userId: string,
    id: string,
    from: string,
    to: string,
    parentId: string | null,
    taken: Settle,
    newName?: string,
    expected?: Expected
  ): Promise<FileItem> {
    return this.db.tx(async (tx) => {
      // Always in the same order, so that two moves in opposite directions cannot block each other.
      const locked = new Map<string, Locked>();
      for (const spaceId of [from, to].sort()) locked.set(spaceId, await this.spaces.lock(tx, userId, spaceId));
      const [source, target] = [locked.get(from)!, locked.get(to)!];
      this.spaces.mustManage(source); // For the others the files are gone

      const path = await this.pathTo(tx, from, id);
      const node = path.at(-1)!;
      this.mustStillBe(node, expected);
      await this.locks.mustBeFree(tx, id);
      await this.mustNotBeTooDeep(tx, await this.folderPath(tx, to, parentId), id);
      const name = await this.settleName(tx, target, parentId, path, newName ?? String(node['name']), taken);

      const { rows } = await tx.query(
        `WITH RECURSIVE down AS (
           SELECT id FROM nodes WHERE id = $1
           UNION SELECT c.id FROM nodes c JOIN down ON c.parent_id = down.id WHERE c.trashed_at IS NULL AND c.purged_at IS NULL
         ) SELECT id, gen_random_uuid() AS new_id FROM down`,
        [id]
      );
      const pairs = [rows.map((r) => r['id'] as string), rows.map((r) => r['new_id'] as string)];
      const size = await tx.query('SELECT COALESCE(SUM(size), 0) AS bytes FROM versions WHERE node_id = ANY($1::uuid[])', [pairs[0]]);
      const moved = Number(size.rows[0]!['bytes']);
      await this.checkSpace(tx, to, moved + (await this.openBytes(tx, to)));

      // Parents and children in one statement, because they refer to each other
      await tx.query(
        `INSERT INTO nodes (id, space_id, parent_id, name, name_key, kind, version_id, revision, created_at, modified_at, both_stay)
         SELECT m.new_id, $3, COALESCE(p.new_id, $4), CASE WHEN n.id = $5 THEN $6 ELSE n.name END,
           CASE WHEN n.id = $5 THEN $7 ELSE n.name_key END, n.kind, n.version_id, $8, n.created_at, n.modified_at, n.both_stay
         FROM unnest($1::uuid[], $2::uuid[]) AS m(old_id, new_id) JOIN nodes n ON n.id = m.old_id
           LEFT JOIN unnest($1::uuid[], $2::uuid[]) AS p(old_id, new_id) ON p.old_id = n.parent_id AND n.id <> $5`,
        [...pairs, to, parentId, id, name, nameKey(name), target.revision]
      );
      await tx.query('UPDATE nodes SET purged_at = NOW(), version_id = NULL, revision = $2 WHERE id = ANY($1::uuid[])', [
        pairs[0],
        source.revision
      ]);
      // They were meant for the old place. In the new one its owners decide.
      await tx.query('DELETE FROM shares WHERE node_id = ANY($1::uuid[])', [pairs[0]]);
      await tx.query(
        'UPDATE versions v SET node_id = m.new_id FROM unnest($1::uuid[], $2::uuid[]) AS m(old_id, new_id) WHERE v.node_id = m.old_id',
        pairs
      );
      await tx.query('UPDATE locks l SET node_id = m.new_id FROM unnest($1::uuid[], $2::uuid[]) AS m(old_id, new_id) WHERE l.node_id = m.old_id', pairs);
      await carryTags(tx, pairs[0]!, pairs[1]!, to);
      await tx.query('DELETE FROM node_tags WHERE node_id = ANY($1::uuid[])', [pairs[0]]);
      await tx.query('UPDATE favourites f SET node_id = m.new_id FROM unnest($1::uuid[], $2::uuid[]) AS m(old_id, new_id) WHERE f.node_id = m.old_id', pairs);
      await addUsed(tx, from, -moved);
      await addUsed(tx, to, moved);
      const label = (space: Access) => (space.kind === 'personal' ? 'personal files' : space.name);
      await this.audit.record(userId, 'files.moved', `${String(node['name'])}: from ${label(source)} to ${label(target)}`, tx);
      return this.load(tx, pairs[1]![pairs[0]!.indexOf(id)]!);
    });
  }

  /**
   * A second item with the same content, which is stored only once. Looking at something is enough to copy it.
   * Older versions and shares stay with the original: they are not for whoever sees the copy. So do tags that are
   * not known at the new place.
   */
  async copy(userId: string, id: string, to: { parentId: string | null; spaceId?: string | undefined; name?: string }, taken: Settle): Promise<FileItem> {
    const from = (await this.spaces.reach(this.db, userId, id)).spaceId;
    const aim = to.parentId === null ? await this.spaces.enter(this.db, userId, to.spaceId ?? null) : await this.spaces.reach(this.db, userId, to.parentId);
    return this.db.tx(async (tx) => {
      // Both, always in the same order: nothing of the original can be deleted meanwhile
      await tx.query('SELECT 1 FROM spaces WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE', [[from, aim.spaceId]]);
      const target = to.parentId === null ? await this.spaces.lock(tx, userId, aim.spaceId) : await this.spaces.lockAt(tx, userId, to.parentId);
      const source = await this.spaces.reach(tx, userId, id);
      const path = await this.pathTo(tx, source.spaceId, id);
      const node = path.at(-1)!;
      const folders = await this.folderPath(tx, target.spaceId, to.parentId);
      if (folders.some((r) => r['id'] === id)) {
        fail(HttpStatus.BAD_REQUEST, 'COPY_INTO_ITSELF', 'A folder cannot be copied into itself.');
      }
      await this.mustNotBeTooDeep(tx, folders, id);
      const { rows } = await tx.query(
        `WITH RECURSIVE down AS (
           SELECT id FROM nodes WHERE id = $1
           UNION ALL SELECT c.id FROM nodes c JOIN down ON c.parent_id = down.id WHERE c.trashed_at IS NULL AND c.purged_at IS NULL
         ) SELECT n.id, gen_random_uuid() AS new_id, CASE WHEN v.id IS NULL THEN NULL ELSE gen_random_uuid() END AS new_version, v.size
           FROM down JOIN nodes n ON n.id = down.id LEFT JOIN versions v ON v.id = n.version_id LIMIT $2`,
        [id, MOST_ITEMS + 1]
      );
      if (rows.length > MOST_ITEMS) this.tooMany();
      // Folders and empty files take no storage, but the database keeps a line for each, also for deleted ones
      const there = await tx.query('SELECT COUNT(*) AS n FROM nodes WHERE space_id = $1', [target.spaceId]);
      if (Number(there.rows[0]!['n']) + rows.length > this.mostInSpace) {
        fail(HttpStatus.UNPROCESSABLE_ENTITY, 'SPACE_FULL_OF_ITEMS', 'There are too many files and folders in this place already for a copy.');
      }
      const bytes = rows.reduce((sum, r) => sum + Number(r['size'] ?? 0), 0);
      await this.checkSpace(tx, target.spaceId, bytes + (await this.openBytes(tx, target.spaceId)), target.share !== null);
      const name = await this.settleName(tx, target, to.parentId, path, to.name ?? String(node['name']), taken, true);

      const [ids, newIds, newVersions] = ['id', 'new_id', 'new_version'].map((c) => rows.map((r) => r[c] as string | null));
      // Parents and children in one statement, because they refer to each other
      await tx.query(
        `INSERT INTO nodes (id, space_id, parent_id, name, name_key, kind, version_id, revision, modified_at, both_stay)
         SELECT m.new_id, $4, COALESCE(p.new_id, $5), CASE WHEN n.id = $6 THEN $7 ELSE n.name END,
           CASE WHEN n.id = $6 THEN $8 ELSE n.name_key END, n.kind, m.new_version, $9, n.modified_at, n.both_stay
         FROM unnest($1::uuid[], $2::uuid[], $3::uuid[]) AS m(old_id, new_id, new_version) JOIN nodes n ON n.id = m.old_id
           LEFT JOIN unnest($1::uuid[], $2::uuid[]) AS p(old_id, new_id) ON p.old_id = n.parent_id AND n.id <> $6`,
        [ids, newIds, newVersions, target.spaceId, to.parentId, id, name, nameKey(name), target.revision]
      );
      await tx.query(
        `INSERT INTO versions (id, node_id, blob_hash, size, mime_type, created_by)
         SELECT m.new_version, m.new_id, v.blob_hash, v.size, v.mime_type, $4
         FROM unnest($1::uuid[], $2::uuid[], $3::uuid[]) AS m(old_id, new_id, new_version) JOIN nodes n ON n.id = m.old_id JOIN versions v ON v.id = n.version_id`,
        [ids, newIds, newVersions, userId]
      );
      if (to.name !== undefined && to.name !== node['name']) await this.retype(tx, newIds![ids!.indexOf(id)]!, name);
      if (!source.share && !target.share) await carryTags(tx, ids as string[], newIds as string[], target.spaceId);
      await addUsed(tx, target.spaceId, bytes);
      return this.load(tx, newIds![ids!.indexOf(id)]!);
    });
  }
  /**
   * The content of one file becomes the newest version of another one, which keeps its place, shares and history. That
   * is what programs mean that write a new file and give it the name of the old one. `move`: the first file goes, and
   * its older versions come along. Null: not possible in this place.
   */
  async putOnto(userId: string, id: string, targetId: string, move: boolean, versionId?: string): Promise<FileItem | null> {
    const [from, to] = [await this.spaces.reach(this.db, userId, id), await this.spaces.reach(this.db, userId, targetId)];
    if (move && from.spaceId !== to.spaceId) return null;
    return this.db.tx(async (tx) => {
      await tx.query('SELECT 1 FROM spaces WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE', [[from.spaceId, to.spaceId]]);
      const target = await this.spaces.lockAt(tx, userId, targetId);
      const locked = move ? await this.spaces.lockAt(tx, userId, id) : null;
      const source = locked ?? (await this.spaces.reach(tx, userId, id));
      const revision = (locked ?? target).revision;
      if (move) {
        if (source.spaceId !== target.spaceId) return null;
        this.mustBeInside(source, id);
        if (source.share?.rootId !== target.share?.rootId) fail(HttpStatus.FORBIDDEN, 'LEAVES_SHARE', 'This can only be moved inside the folder that was shared with you.');
      }
      const node = (await this.pathTo(tx, source.spaceId, id)).at(-1)!;
      const old = (await this.pathTo(tx, target.spaceId, targetId)).at(-1)!;
      if (node['kind'] !== 'file' || old['kind'] !== 'file') return null;
      this.mustStillBe(node, { versionId }, source.share?.rootId);
      await this.locks.mustBeFree(tx, targetId);
      if (move) {
        await this.locks.mustBeFree(tx, id);
        await this.locks.forget(tx, id);
        await this.replaceVersion(tx, targetId, String(node['version_id']), revision, node['modified_at'] as Date);
        await tx.query('UPDATE versions SET node_id = $2 WHERE node_id = $1', [id, targetId]);
        await this.retype(tx, targetId, String(old['name']));
        await this.purgeNodes(tx, source.spaceId, [id], revision);
      } else {
        const { rows } = await tx.query('SELECT blob_hash, size FROM versions WHERE id = $1', [node['version_id']]);
        const size = Number(rows[0]!['size']);
        await this.checkSpace(tx, target.spaceId, size + (await this.openBytes(tx, target.spaceId)), target.share !== null);
        const newId = crypto.randomUUID();
        await this.replaceVersion(tx, targetId, newId, revision, node['modified_at'] as Date);
        await tx.query('INSERT INTO versions (id, node_id, blob_hash, size, mime_type, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [
          newId, targetId, rows[0]!['blob_hash'], size, mimeTypeOf(String(old['name'])), userId
        ]);
        await readLater(tx, newId);
        await addUsed(tx, target.spaceId, size);
      }
      return this.load(tx, targetId);
    });
  }


  // ── Uploads ──

  /** Announced by uploads that are not finished. */
  private async openBytes(q: Queryable, spaceId: string): Promise<number> {
    const { rows } = await q.query(
      `SELECT COALESCE(SUM(${TAKEN}), 0) AS bytes FROM uploads WHERE space_id = $1 AND result IS NULL AND expires_at > NOW()`,
      [spaceId]
    );
    return Number(rows[0]!['bytes']);
  }

  private async checkSpace(q: Queryable, spaceId: string, bytes: number, guest = false): Promise<void> {
    const [r] = await rowsOf(q, `SELECT s.kind, s.quota_bytes, ${USED_BY_SPACE} AS used FROM spaces s WHERE s.id = $1`, [spaceId]);
    if (!r || r['quota_bytes'] === null) return;
    const left = Number(r['quota_bytes']) - Number(r['used']);
    if (bytes > left) {
      // How much the owner has left is not told to others
      if (guest) fail(HttpStatus.INSUFFICIENT_STORAGE, 'QUOTA_EXCEEDED', 'There is not enough space left where this folder belongs.');
      fail(
        HttpStatus.INSUFFICIENT_STORAGE,
        'QUOTA_EXCEEDED',
        r['kind'] === 'personal' ? 'There is not enough space left in your account.' : 'There is not enough space left in this workspace.',
        { missingBytes: bytes - Math.max(0, left) }
      );
    }
  }

  /** The announced size counts from the start, so that open uploads cannot fill the disk unnoticed. */
  async startUpload(userId: string, body: unknown, byBrowser = false): Promise<UploadState> {
    const u = StartUploadSchema.parse(body);
    const place = { fileId: u.fileId ?? null, parentId: u.fileId ? null : u.parentId, spaceId: u.spaceId ?? null };
    const id = await this.db.tx(async (tx) => {
      const access = await this.mayUpload(tx, userId, place);
      const { spaceId } = access;
      if (u.id) {
        await tx.query('SELECT pg_advisory_xact_lock($1)', [SPACE_LOCK]); // The same request at the same moment
        const { rows: same } = await tx.query(`SELECT 1 FROM uploads WHERE id = $1 AND user_id = $2 AND size = $3 AND name = $4 AND result IS NULL AND space_id = $5 AND parent_id IS NOT DISTINCT FROM $6::uuid
             AND node_id IS NOT DISTINCT FROM $7::uuid AND replaces IS NOT DISTINCT FROM $8::uuid AND modified_at IS NOT DISTINCT FROM $9::timestamptz
           UNION ALL SELECT 0 FROM uploads WHERE id = $1`,
          [u.id, userId, u.size, u.name, spaceId, place.parentId, place.fileId, u.replaces ?? null, u.modifiedAt ?? null]
        );
        if (same[0]) {
          if (same.length < 2) conflict('ID_TAKEN', 'Choose another ID for this upload.');
          return u.id;
        }
      }
      // Said now, and not after a long upload. It is looked at again at the end.
      const [replaced] = u.replaces ? await rowsOf(tx, 'SELECT node_id FROM versions WHERE id = $1', [u.replaces]) : [];
      const changes = place.fileId ?? (replaced?.['node_id'] as string | undefined);
      if (changes && (await this.spaces.reach(tx, userId, changes).catch(() => null))) await this.locks.mustBeFree(tx, changes);
      await this.reserve(tx, spaceId, u.size, access.share !== null);
      const { rows } = await tx.query(
        'SELECT COUNT(*) AS mine FROM uploads WHERE user_id = $1 AND result IS NULL AND expires_at > NOW()',
        [userId]
      );
      if (Number(rows[0]!['mine']) >= MAX_OPEN_UPLOADS) {
        fail(HttpStatus.TOO_MANY_REQUESTS, 'TOO_MANY_UPLOADS', 'Finish or cancel some uploads first.');
      }
      const created = await tx.query(
        `INSERT INTO uploads (user_id, space_id, parent_id, name, size, modified_at, replaces, node_id, by_browser, id, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::uuid, gen_random_uuid()), NOW() + ${UPLOAD_LIFETIME}) RETURNING id`,
        [userId, spaceId, place.parentId, u.name, u.size, u.modifiedAt ?? null, u.replaces ?? null, place.fileId, byBrowser, u.id ?? null]
      );
      const newId = String(created.rows[0]!['id']);
      await this.blobs.createPart(newId);
      return newId;
    });
    return { id, received: u.id ? await this.blobs.receivedBytes(id) : 0, size: u.size, maxChunkBytes: MAX_CHUNK_BYTES };
  }

  /** A folder, one file, or the top folder of a space. Asked again with every chunk and when the upload is finished. */
  private async mayUpload(q: Queryable | Database, userId: string, place: { fileId: string | null; parentId: string | null; spaceId: string | null }): Promise<Access> {
    const at = place.fileId ?? place.parentId;
    if (at === null) return this.spaces.enter(q, userId, place.spaceId);
    const access = await this.spaces.reach(q, userId, at);
    this.spaces.mustEdit(access);
    if (place.spaceId !== null && access.spaceId !== place.spaceId) notFound();
    if (place.fileId) {
      const file = (await this.pathTo(q, access.spaceId, at)).at(-1)!;
      if (file['kind'] !== 'file') fail(HttpStatus.BAD_REQUEST, 'NOT_A_FILE', 'Folders have no content.');
    } else await this.folderPath(q, access.spaceId, at);
    return access;
  }

  /** Is there room for this many more bytes: in the space, without a working backup, and on the disk? */
  private async reserve(tx: Queryable, spaceId: string, bytes: number, guest: boolean): Promise<void> {
    await tx.query('SELECT pg_advisory_xact_lock($1)', [SPACE_LOCK]);
    await this.checkSpace(tx, spaceId, bytes + (await this.openBytes(tx, spaceId)), guest);
    const { rows } = await tx.query(
      `SELECT COALESCE(SUM(${TAKEN}), 0) AS taken, (SELECT COALESCE(SUM(used_bytes), 0) FROM spaces) AS used
       FROM uploads WHERE result IS NULL AND expires_at > NOW()`
    );
    const taken = Number(rows[0]!['taken']);
    const limit = this.config.storageLimitBytes - taken - bytes;
    // Adding up all content takes a moment with many files, so it comes last. Stored once, it can be less than what is used.
    if (Number(rows[0]!['used']) > limit && !(await backupWorks(tx)) && (await this.storedBytes(tx)) > limit) {
      fail(
        HttpStatus.INSUFFICIENT_STORAGE,
        'NEEDS_BACKUP',
        'The server takes no more files, because its daily backup does not work. Please tell an administrator.'
      );
    }
    const stillToCome = Math.max(0, taken - (await this.blobs.partBytes()));
    if ((await this.blobs.freeBytes()) - stillToCome - bytes < this.config.reservedDiskBytes) {
      fail(HttpStatus.INSUFFICIENT_STORAGE, 'DISK_FULL', 'The server has not enough free disk space.');
    }
  }

  private async storedBytes(q: Queryable): Promise<number> {
    const { rows } = await q.query('SELECT COALESCE(SUM(size), 0) AS stored FROM blobs');
    return Number(rows[0]!['stored']);
  }

  /** After a long pause the space may have been given to others: ask for it again. */
  private async wake(id: string, upload: Row): Promise<void> {
    await this.db.tx(async (tx) => {
      const { rowCount } = await tx.query(`SELECT 1 FROM uploads WHERE id = $1 AND NOT (${ACTIVE})`, [id]);
      if (rowCount) await this.reserve(tx, String(upload['space_id']), Number(upload['size']) - Number(upload['received']), upload['guest'] === true);
      await tx.query('UPDATE uploads SET touched_at = NOW() WHERE id = $1', [id]);
    });
  }

  private async findUpload(userId: string, id: string): Promise<Row> {
    const rows = UUID.test(id)
      ? await this.db.query('SELECT * FROM uploads WHERE id = $1 AND user_id = $2 AND expires_at > NOW()', [id, userId])
      : [];
    const upload = rows[0] ?? notFound(UPLOAD_GONE);
    const [member] = await this.db.query('SELECT 1 FROM memberships WHERE space_id = $1 AND user_id = $2', [upload['space_id'], userId]);
    // A shared folder: only as long as it is shared for editing
    if (!member) await this.mayUpload(this.db, userId, this.placeOf(upload)).catch(() => notFound(UPLOAD_GONE));
    return { ...upload, guest: !member };
  }

  private placeOf(upload: Row): { fileId: string | null; parentId: string | null; spaceId: string } {
    return { fileId: upload['node_id'] as string | null, parentId: upload['parent_id'] as string | null, spaceId: String(upload['space_id']) };
  }

  async uploadState(userId: string, id: string): Promise<UploadState> {
    const row = await this.findUpload(userId, id);
    const size = Number(row['size']);
    // Moved to its final place already: only finishing is left
    const received = row['result'] || row['sealed_hash'] ? size : await this.blobs.receivedBytes(id);
    return { id, received, size, maxChunkBytes: MAX_CHUNK_BYTES, finished: row['result'] !== null };
  }

  /** Only where this person may still upload. Nobody learns the name of a folder that is out of reach. */
  async listUploads(userId: string): Promise<UnfinishedUpload[]> {
    const rows = await this.db.query(
      `SELECT u.*, u.touched_at > NOW() - INTERVAL '2 minutes' AS active, s.kind AS space_kind, s.name AS space_name, n.name AS folder,
         EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = u.space_id AND m.user_id = u.user_id) AS member
       FROM uploads u JOIN spaces s ON s.id = u.space_id LEFT JOIN nodes n ON n.id = COALESCE(u.node_id, u.parent_id)
       WHERE u.user_id = $1 AND u.by_browser AND u.result IS NULL AND u.expires_at > NOW() ORDER BY u.touched_at DESC, u.id`,
      [userId]
    );
    const found: UnfinishedUpload[] = [];
    const allowed = new Map<string, boolean>(); // Many often go to the same folder
    for (const r of rows) {
      const place = this.placeOf(r);
      const key = JSON.stringify(place);
      if (!allowed.has(key)) {
        allowed.set(key, await this.mayUpload(this.db, userId, place).then(() => true, (err: unknown) => {
          if (err instanceof HttpException && err.getStatus() < 500) return false;
          throw err;
        }));
      }
      if (!allowed.get(key)) continue;
      const size = Number(r['size']);
      found.push({
        id: String(r['id']),
        name: String(r['name']),
        size,
        received: r['sealed_hash'] ? size : Number(r['received']),
        modifiedAt: r['modified_at'] ? iso(r['modified_at']) : null,
        ...place,
        spaceId: r['member'] && r['space_kind'] !== 'personal' ? place.spaceId : null,
        replaces: (r['replaces'] as string | null) ?? null,
        where: String(r['folder'] ?? (r['space_kind'] === 'personal' ? 'My files' : r['space_name'])),
        active: Boolean(r['active']),
        expiresAt: iso(r['expires_at'])
      });
    }
    return found;
  }

  async appendToUpload(userId: string, id: string, offset: number, body: Readable): Promise<UploadState> {
    return this.blobs.exclusive(id, async () => {
      const upload = await this.findUpload(userId, id);
      const size = Number(upload['size']);
      await this.wake(id, upload);
      let received: number;
      try {
        received = await this.blobs.append(id, offset, size, MAX_CHUNK_BYTES, body);
      } finally {
        // Also after an interruption, because the bytes that arrived stay
        const kept = await this.blobs.receivedBytes(id).catch(() => null);
        if (kept !== null) {
          await this.db.query('UPDATE uploads SET received = $2, touched_at = NOW() WHERE id = $1', [id, kept]).catch(() => undefined);
        }
      }
      return { id, received, size, maxChunkBytes: MAX_CHUNK_BYTES };
    });
  }

  /**
   * A whole file in one request, for programs that know nothing else. Whatever goes wrong, nothing is kept.
   * `again` looks once more whether the program may still write. `settle` is asked when somebody was faster: it says
   * what is replaced now, or throws.
   */
  async receive(userId: string, start: object, body: Readable, again: () => Promise<void>, settle: (err: unknown) => string): Promise<FileItem> {
    const { id, size } = await this.startUpload(userId, start);
    const sha = crypto.createHash('sha256');
    // It can take hours, and the space must stay reserved. After a crash nobody continues, so it does not stay for long.
    const hold = () => this.db.query("UPDATE uploads SET touched_at = NOW(), expires_at = NOW() + INTERVAL '20 minutes' WHERE id = $1", [id]);
    const timer = setInterval(() => void hold().catch(() => undefined), 5 * 60_000);
    timer.unref();
    try {
      await hold();
      await this.blobs.exclusive(id, () => this.blobs.append(id, 0, size, size, body, (chunk) => sha.update(chunk)));
      const done = { sha256: sha.digest('hex') };
      await again();
      let replaces: string | undefined;
      for (let i = 0; ; i += 1) {
        try {
          return await this.completeUpload(userId, id, replaces ? { ...done, replaces } : done);
        } catch (err) {
          if (i >= 5) throw err;
          replaces = settle(err);
        }
      }
    } catch (err) {
      await this.blobs.exclusive(id, () => this.dropUpload(id)).catch(() => undefined);
      throw err;
    } finally {
      clearInterval(timer);
    }
  }

  cancelUpload(userId: string, id: string): Promise<void> {
    return this.blobs.exclusive(id, async () => {
      // Also when the folder is no longer shared: it is still their upload
      const [upload] = UUID.test(id) ? await this.db.query('SELECT result FROM uploads WHERE id = $1 AND user_id = $2 AND expires_at > NOW()', [id, userId]) : [];
      if (!upload) notFound(UPLOAD_GONE);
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
      fail(HttpStatus.UNPROCESSABLE_ENTITY, 'CHECKSUM_MISMATCH', 'The file was damaged on the way, or changed on your device meanwhile. Send it again.');
    }

    const parentId = upload['parent_id'] as string | null;
    const name = settle.name ?? String(upload['name']);
    const replaces = settle.replaces ?? (upload['replaces'] as string | null);

    // Noted outside the transaction: after a crash it says where the bytes went.
    await this.db.query('UPDATE uploads SET sealed_hash = $2 WHERE id = $1', [id, hash]);
    const place = this.placeOf(upload);
    const at = place.fileId ?? place.parentId;
    const [member] = await this.db.query('SELECT 1 FROM memberships WHERE space_id = $1 AND user_id = $2', [place.spaceId, userId]);
    const finish = async (tx: Queryable, { spaceId, revision, share }: Locked): Promise<FileItem> => {
      if (spaceId !== place.spaceId) notFound(UPLOAD_GONE);
      const open = await tx.query('SELECT 1 FROM uploads WHERE id = $1 AND result IS NULL FOR UPDATE', [id]);
      if (!open.rowCount) notFound('This upload does not exist or has expired.');
      await this.folderPath(tx, spaceId, parentId);

      const existing = place.fileId ? (await this.pathTo(tx, spaceId, place.fileId)).at(-1)! : await this.childNamed(tx, spaceId, parentId, name);
      if (existing && share?.rootId === existing['id']) existing['parent_id'] = null; // Not told to others
      if (existing && (existing['kind'] !== 'file' || !replaces || existing['version_id'] !== replaces)) {
        if (existing['kind'] === 'file' && replaces) {
          conflict('VERSION_CONFLICT', 'The file changed on the server in the meantime.', { existing: toItem(existing) });
        }
        this.nameTaken(existing);
      }
      if (existing) await this.locks.mustBeFree(tx, String(existing['id']));
      await this.checkSpace(tx, spaceId, size, share !== null);

      await lockHash(tx, hash);
      await tx.query('INSERT INTO blobs (hash, size) VALUES ($1, $2) ON CONFLICT DO NOTHING', [hash, size]);
      const versionId = crypto.randomUUID();
      const modifiedAt = (upload['modified_at'] as Date | null) ?? new Date();
      let nodeId: string;
      if (existing) {
        nodeId = String(existing['id']);
        await this.replaceVersion(tx, nodeId, versionId, revision, modifiedAt);
      } else {
        // Also when the replaced file was deleted meanwhile: the new content must not get lost.
        const { rows } = await tx.query(
          `INSERT INTO nodes (space_id, parent_id, name, name_key, kind, version_id, revision, modified_at)
           VALUES ($1, $2, $3, $4, 'file', $5, $6, $7) RETURNING id`,
          [spaceId, parentId, name, nameKey(name), versionId, revision, modifiedAt]
        );
        nodeId = String(rows[0]!['id']);
      }
      await tx.query(
        'INSERT INTO versions (id, node_id, blob_hash, size, mime_type, created_by) VALUES ($1, $2, $3, $4, $5, $6)',
        [versionId, nodeId, hash, size, mimeTypeOf(place.fileId ? String(existing!['name']) : name), userId]
      );
      await readLater(tx, versionId);
      await addUsed(tx, spaceId, size);
      const saved = await this.load(tx, nodeId);
      const item = share?.rootId === nodeId ? { ...saved, parentId: null } : saved;
      await tx.query('UPDATE uploads SET result = $2 WHERE id = $1', [id, JSON.stringify(item)]);
      // Last step before the commit: the database never points at content that is not on disk.
      await this.blobs.adopt(id, hash);
      return item;
    };
    return member || at === null ? this.change(userId, place.spaceId, finish) : this.changeAt(userId, at, finish);
  }

  // ── Trash ──

  /** `versionId`: only while the file still has this content. */
  async trash(userId: string, id: string, versionId?: string): Promise<void> {
    return this.changeAt(userId, id, async (tx, access) => {
      this.mustBeInside(access, id);
      const { spaceId, revision } = access;
      const node = (await this.pathTo(tx, spaceId, id)).at(-1)!;
      this.mustStillBe(node, { versionId }, access.share?.rootId);
      await this.toTrash(tx, id, revision, userId);
    });
  }

  private async toTrash(tx: Queryable, id: string, revision: string, by: string): Promise<void> {
    await this.locks.mustBeFree(tx, id, true);
    await this.locks.forget(tx, id);
    // Nobody sees in the trash that there is a link, so it must not begin to work again by itself
    await tx.query(
      `WITH RECURSIVE down AS (SELECT $1::uuid AS id UNION ALL SELECT n.id FROM nodes n JOIN down ON n.parent_id = down.id)
       DELETE FROM shares WHERE kind = 'link' AND node_id IN (SELECT id FROM down)`,
      [id]
    );
    await tx.query('UPDATE nodes SET trashed_at = NOW(), trashed_by = $3, revision = $2 WHERE id = $1', [id, revision, by]);
  }

  private readonly trashTurns = new Turns(1, 3);
  listTrash(userId: string, wantedSpace: string | null): Promise<TrashItem[]> {
    return this.trashTurns.run(userId, () => this.listTrashNow(userId, wantedSpace));
  }

  private async listTrashNow(userId: string, wantedSpace: string | null): Promise<TrashItem[]> {
    const { spaceId } = await this.spaces.enter(this.db, userId, wantedSpace);
    const { rows, sizes } = await this.db.tx(async (tx) => {
      await tx.query("SET LOCAL statement_timeout = '20s'; SET LOCAL jit = off");
      const items = await tx.query(
        `SELECT ${ITEM}, n.trashed_at + ${TRASH_LIFETIME} AS until, u.id AS by_id, u.display_name AS by_name, (
           WITH RECURSIVE up AS (
             SELECT p.parent_id, p.name, 1 AS depth FROM nodes p WHERE p.id = n.parent_id
             UNION ALL SELECT p.parent_id, p.name, up.depth + 1 FROM nodes p JOIN up ON p.id = up.parent_id
           ) SELECT string_agg(name, '/' ORDER BY depth DESC) FROM up
         ) AS location
         ${ITEM_FROM} LEFT JOIN users u ON u.id = n.trashed_by
         WHERE n.space_id = $1 AND n.trashed_at IS NOT NULL AND n.purged_at IS NULL ORDER BY n.trashed_at DESC, n.id`,
        [spaceId]
      );
      // By itself: joined with the items, PostgreSQL takes the longest way when there are many
      const inside = await tx.query(
        // Older versions too: that is what emptying the trash gives back
        `WITH RECURSIVE down AS MATERIALIZED (
           SELECT id AS root, id FROM nodes WHERE space_id = $1 AND trashed_at IS NOT NULL AND purged_at IS NULL
           UNION ALL SELECT down.root, c.id FROM nodes c JOIN down ON c.parent_id = down.id WHERE c.trashed_at IS NULL AND c.purged_at IS NULL
         ) SELECT down.root AS id, NULL::uuid AS inside, SUM(o.size) AS bytes FROM down JOIN versions o ON o.node_id = down.id GROUP BY down.root
         UNION ALL SELECT n.id, down.root, NULL FROM nodes n JOIN down ON down.id = n.parent_id WHERE n.space_id = $1 AND n.trashed_at IS NOT NULL AND n.purged_at IS NULL`,
        [spaceId]
      );
      return { rows: items.rows as Row[], sizes: inside.rows as Row[] };
    }).catch((err: { code?: string }) => {
      if (err.code !== '57014') throw err;
      return fail(HttpStatus.SERVICE_UNAVAILABLE, 'TRASH_TOO_SLOW', 'There is so much in the trash that listing it took too long. Try again later.');
    });
    const bytes = new Map(sizes.filter((r) => !r['inside']).map((r) => [String(r['id']), Number(r['bytes'])]));
    const upper = new Map(sizes.filter((r) => r['inside']).map((r) => [String(r['id']), String(r['inside'])]));
    const before = new Map<string, { items: number; bytes: number }>();
    for (const id of upper.keys()) {
      for (let at = upper.get(id); at; at = upper.get(at)) {
        const sum = before.get(at) ?? { items: 0, bytes: 0 };
        before.set(at, { items: sum.items + 1, bytes: sum.bytes + (bytes.get(id) ?? 0) });
      }
    }
    return rows.map((r) => ({
      ...toItem(r),
      trashedAt: iso(r['trashed_at']),
      until: iso(r['until']),
      bytes: bytes.get(String(r['id'])) ?? 0,
      before: before.get(String(r['id'])) ?? { items: 0, bytes: 0 },
      trashedBy: r['by_id'] ? { id: String(r['by_id']), displayName: String(r['by_name']) } : null,
      from: `/${(r['location'] as string | null) ?? ''}`
    }));
  }

  /** Back to its folder, or to the one that was chosen. A taken name gets a number. */
  async restore(userId: string, id: string, body?: unknown): Promise<FileItem> {
    const { parentId: chosen } = RestoreItemSchema.parse(body ?? {});
    return this.change(userId, await this.spaces.ofNode(userId, id), async (tx, { spaceId, revision }) => {
      const node = await this.findTrashed(tx, spaceId, id);
      const parentId = chosen === undefined ? (node['parent_id'] as string | null) : chosen;
      const target = await this.folderPath(tx, spaceId, parentId).catch((err: unknown) => {
        if (chosen !== undefined || !(err instanceof HttpException)) throw err;
        conflict('FOLDER_GONE', 'The folder it was in is not there any more. Choose another one.');
      });
      await this.mustNotBeTooDeep(tx, target, id);
      const original = String(node['name']);
      let name = original;
      for (let n = 2; await this.childNamed(tx, spaceId, parentId, name); n += 1) {
        name = numberedName(original, n, node['kind'] === 'file');
      }
      await tx.query(
        'UPDATE nodes SET trashed_at = NULL, trashed_by = NULL, parent_id = $2, name = $3, name_key = $4, revision = $5 WHERE id = $1',
        [id, parentId, name, nameKey(name), revision]
      );
      if (parentId !== node['parent_id']) await this.moved(tx, id, [{ id: node['parent_id'] }], target, revision);
      // Clients removed the content together with the folder, so they need all of it again.
      await this.tellAgain(tx, id, revision);
      return this.load(tx, id);
    });
  }

  private async findTrashed(tx: Queryable, spaceId: string, id: string): Promise<Row> {
    const { rows } = UUID.test(id)
      ? await tx.query(
          'SELECT * FROM nodes WHERE id = $1 AND space_id = $2 AND trashed_at IS NOT NULL AND purged_at IS NULL',
          [id, spaceId]
        )
      : { rows: [] };
    return (rows[0] as Row | undefined) ?? notFound('This item is not in the trash.');
  }

  /** Deletes one trashed item for good, or all of a space. Returns how many were removed. */
  async purge(userId: string, target: { id: string } | { space: string | null }): Promise<{ deleted: number; space: Access }> {
    const wanted = 'id' in target ? await this.spaces.ofNode(userId, target.id) : (await this.spaces.enter(this.db, userId, target.space)).spaceId;
    const id = 'id' in target ? target.id : null;
    const done = await this.change(userId, wanted, async (tx, space) => {
      this.spaces.mustManage(space);
      if (id !== null) await this.findTrashed(tx, space.spaceId, id);
      return { space, ...(await this.purgeTrashed(tx, space.spaceId, id, space.revision)) };
    });
    await this.removeUnused(done.hashes);
    return { deleted: done.count, space: done.space };
  }

  private async purgeTrashed(
    tx: Queryable,
    spaceId: string,
    id: string | null,
    revision: string,
    expiredOnly = false
  ): Promise<{ count: number; hashes: string[] }> {
    const roots = await tx.query(
      `SELECT id FROM nodes WHERE space_id = $1 AND trashed_at IS NOT NULL AND purged_at IS NULL AND ($2::uuid IS NULL OR id = $2)
         ${expiredOnly ? `AND trashed_at < NOW() - ${TRASH_LIFETIME}` : ''}`,
      [spaceId, id]
    );
    return { count: roots.rows.length, hashes: await this.purgeNodes(tx, spaceId, roots.rows.map((r) => r['id'] as string), revision) };
  }

  /** Not through a folder that is gone already. What still hangs on it was thrown away by itself and stays in the trash by itself. */
  private async purgeNodes(tx: Queryable, spaceId: string, roots: string[], revision: string): Promise<string[]> {
    const { rows } = await tx.query(
      `WITH RECURSIVE down AS (
         SELECT id FROM nodes WHERE id = ANY($1::uuid[])
         UNION SELECT c.id FROM nodes c JOIN down ON c.parent_id = down.id WHERE c.purged_at IS NULL
       )
       UPDATE nodes SET purged_at = NOW(), version_id = NULL, revision = $2
       WHERE id IN (SELECT id FROM down) AND purged_at IS NULL RETURNING id`,
      [roots, revision]
    );
    for (const table of ['shares', 'favourites', 'node_tags']) await tx.query(`DELETE FROM ${table} WHERE node_id = ANY($1::uuid[])`, [rows.map((r) => r['id'])]);
    const gone = await tx.query('DELETE FROM versions WHERE node_id = ANY($1::uuid[]) RETURNING blob_hash, size', [
      rows.map((r) => r['id'])
    ]);
    await addUsed(tx, spaceId, -gone.rows.reduce((sum, r) => sum + Number(r['size']), 0));
    return [...new Set(gone.rows.map((r) => String(r['blob_hash'])))];
  }

  /** Frees content that no version refers to any more. Safe to repeat. */
  private async removeUnused(hashes: string[]): Promise<boolean> {
    for (const hash of hashes) {
      if (this.stopping) return false; // Found again by the next clean-up
      const allowed = await this.db.tx(async (tx) => {
        // A backup is copying: it needs everything that was there when it began.
        const { rows } = await tx.query('SELECT pg_try_advisory_xact_lock_shared($1) AS free', [BACKUP_LOCK]);
        if (!rows[0]!['free']) return false;
        await lockHash(tx, hash);
        const { rowCount } = await tx.query(
          'DELETE FROM blobs WHERE hash = $1 AND NOT EXISTS (SELECT 1 FROM versions WHERE blob_hash = $1)',
          [hash]
        );
        // A restored copy, or the server that one replaced, may still name it
        if (rowCount && !(await neededElsewhere(tx, hash))) await this.blobs.remove(hash);
        return true;
      });
      if (!allowed) return false;
    }
    return true;
  }

  // ── Housekeeping ──

  /** Lets the server stop without waiting for a long clean-up. */
  stopping = false;

  async cleanUp(): Promise<void> {
    await this.db.query('DELETE FROM uploads WHERE expires_at <= NOW()');
    await this.db.tx((tx) => this.spaces.dropGuestUploads(tx, null)); // A share ended by its date, or somebody left the workspace it was for
    const known = new Set((await this.db.query('SELECT id FROM uploads WHERE result IS NULL')).map((r) => String(r['id'])));
    for (const part of await this.blobs.listParts()) {
      if (known.has(part) || !UUID.test(part)) continue;
      // A finishing upload has already left the table inside its own transaction; look again after a moment.
      if (await this.isAbandoned(part)) await this.blobs.discardPart(part);
    }

    const due = await this.db.query(
      `SELECT space_id, id FROM nodes WHERE trashed_at < NOW() - ${TRASH_LIFETIME} AND purged_at IS NULL LIMIT 1000`
    );
    for (const r of due) {
      if (this.stopping) return;
      try {
        const hashes = await this.db.tx(async (tx) => {
          // Its time is looked at again under the lock: meanwhile somebody may have restored it, and thrown it away anew
          const { rows } = await tx.query('UPDATE spaces SET revision = revision + 1 WHERE id = $1 RETURNING revision', [r['space_id']]);
          return rows[0]
            ? (await this.purgeTrashed(tx, String(r['space_id']), String(r['id']), String(rows[0]['revision']), true)).hashes
            : [];
        });
        await this.removeUnused(hashes);
      } catch (err) {
        this.logger.warn(`Trash item skipped: ${err instanceof Error ? err.message : 'unknown error'}`);
      }
    }
    await this.expireVersions();
    await this.blobs.sweepPreviews(() => this.stopping);
    // Until nothing is left, because it counts against the space. The next run goes on after five minutes.
    for (const end = Date.now() + 5 * 60_000; !this.stopping && Date.now() < end; ) {
      const unused = await this.db.query(
        'SELECT hash FROM blobs b WHERE NOT EXISTS (SELECT 1 FROM versions v WHERE v.blob_hash = b.hash) LIMIT 500'
      );
      if (!(await this.removeUnused(unused.map((r) => String(r['hash'])))) || unused.length < 500) break;
    }
  }

  private lookedForLeftovers = 0;
  /**
   * Content that the database does not know, for example after a crash between two steps. Once a day.
   * It goes only after the running server has found it on seven days. If the server was started with
   * an older database by mistake, everything newer looks like this: there has to be time to notice,
   * and more than a few files are never deleted without somebody who says so.
   * Gives back how many there are, if that is news for the administrators.
   */
  async removeLeftovers(): Promise<number> {
    if (Date.now() - this.lookedForLeftovers < 24 * 60 * 60_000) return 0;
    if (await this.blobs.restoring()) return 0;
    this.lookedForLeftovers = Date.now(); // Also if it fails: tomorrow again
    const [begin] = await this.db.query('SELECT clock_timestamp()::text AS at');
    for await (const some of this.blobs.stored()) {
      const found = await this.db.tx((tx) => namedNowhere(tx, some));
      const stamps: Array<string | null> = [];
      for (const hash of found) {
        if (this.stopping) return 0;
        stamps.push(await this.blobs.stamp(hash));
      }
      if (this.stopping) return 0;
      // Put there again since, or the server was off or its clock was wrong: the time begins again
      const again = `(l.stamp <> EXCLUDED.stamp OR l.looked_at NOT BETWEEN NOW() - INTERVAL '3 days' AND NOW() + INTERVAL '1 minute')`;
      const anotherDay = `l.counted_at < NOW() - INTERVAL '20 hours'`;
      if (found.length) {
        await this.db.query(
          `INSERT INTO leftovers AS l (hash, stamp) SELECT * FROM unnest($1::text[], $2::text[]) AS f(hash, stamp) WHERE stamp IS NOT NULL
           ON CONFLICT (hash) DO UPDATE SET stamp = EXCLUDED.stamp, looked_at = NOW(),
             seen_at = CASE WHEN ${again} THEN NOW() ELSE l.seen_at END,
             looks = CASE WHEN ${again} THEN 1 WHEN ${anotherDay} THEN l.looks + 1 ELSE l.looks END,
             counted_at = CASE WHEN ${again} OR ${anotherDay} THEN NOW() ELSE l.counted_at END`,
          [found, stamps]
        );
      }
    }
    // Known by now, or gone
    await this.db.query('DELETE FROM leftovers WHERE looked_at < $1::timestamptz', [begin!['at']]);
    const [now] = await this.db.query('SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE seen_at >= $1::timestamptz) AS fresh FROM leftovers', [begin!['at']]);
    const [all, fresh] = [Number(now!['n']), Number(now!['fresh'])];
    const many = all > FEW_LEFTOVERS;
    if (fresh) this.logger.warn(`${fresh} files on the disk are not known to the database. ${many ? 'Is it an older database? They stay until an administrator decides, see docs/INSTALL.md.' : 'They are deleted in a week, unless it knows them by then.'}`);

    const due = await this.db.query(
      `SELECT hash, stamp FROM leftovers WHERE looks >= 7 AND seen_at < NOW() - INTERVAL '7 days'
         AND (NOT $1 OR seen_at <= (SELECT value::timestamptz FROM settings WHERE key = '${LEFTOVERS_ACCEPTED}'))`,
      [many]
    );
    let removed = 0;
    // The rest tomorrow: other clean-ups wait for this one
    for (const end = Date.now() + 5 * 60_000; due.length && !this.stopping && Date.now() < end; ) {
      const { hash, stamp } = due.pop() as { hash: string; stamp: string };
      const goOn = await this.db.tx(async (tx) => {
        const { rows } = await tx.query('SELECT pg_try_advisory_xact_lock_shared($1) AS free', [BACKUP_LOCK]);
        if (rows[0]!['free'] !== true) return false; // A backup or a copy is being made. Tomorrow again.
        await lockHash(tx, hash);
        // Looked at again under the lock: an upload may have brought the same content meanwhile
        if ((await namedNowhere(tx, [hash])).length && (await this.blobs.stamp(hash)) === stamp) {
          await this.blobs.remove(hash);
          removed += 1;
        }
        await tx.query('DELETE FROM leftovers WHERE hash = $1', [hash]);
        return true;
      });
      if (!goOn) break;
    }
    if (removed) this.logger.log(`${removed} files that nobody has named for a week were deleted from the disk.`);
    return fresh && many ? all : 0;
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
