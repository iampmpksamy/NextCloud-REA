import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { type SearchHit, type SearchResults, SearchSchema, type SearchType, type SpaceKind } from '@dainas/shared-types';
import { fail } from '../../common/errors';
import { Turns } from '../../common/turns';
import { Database } from '../../database/database.service';
import { showTags } from './tags.service';
import { queryOf } from './words';
import { ITEM_COLUMNS, ITEM_FROM, markFavourites, toItem } from './files.service';

type Row = Record<string, unknown>;
interface Above {
  id: string;
  name: string;
  /** In the trash, or deleted for good. */
  gone: boolean;
}
const named = (path: Above[]) => path.map(({ id, name }) => ({ id, name }));
const PAGE = 50;
/** Fixed parts of the query, never something that was sent. */
const TYPES: Record<SearchType, string> = {
  folder: "n.kind = 'folder'",
  document: "v.mime_type ~ '^text/|pdf|word|document|presentation|powerpoint|excel'",
  image: "v.mime_type LIKE 'image/%'",
  video: "v.mime_type LIKE 'video/%'",
  audio: "v.mime_type LIKE 'audio/%'",
  archive: "v.mime_type ~ 'zip|compressed|x-tar'"
};
const UP = `SELECT p.id, p.parent_id, p.trashed_at, p.purged_at FROM nodes p JOIN up ON p.id = up.parent_id`;

/** By name and by the words inside, in everything a person can open: their own files, their workspaces, and what was shared with them. */
@Injectable()
export class SearchService {
  private readonly turns = new Turns(2, 4);
  constructor(@Inject(Database) private readonly db: Database) {}

  search(userId: string, query: unknown): Promise<SearchResults> {
    return this.turns.run(userId, () => this.searchNow(userId, query));
  }

  /** With an end, whatever the database makes of the query. */
  private async find(sql: string, params: unknown[]): Promise<Row[]> {
    try {
      return await this.db.tx(async (tx) => {
        await tx.query("SET LOCAL statement_timeout = '10s'; SET LOCAL jit = off");
        return (await tx.query(sql, params)).rows as Row[];
      });
    } catch (err) {
      if ((err as { code?: string }).code !== '57014') throw err;
      return fail(HttpStatus.SERVICE_UNAVAILABLE, 'SEARCH_TOO_SLOW', 'This search took too long. Choose a place, or try again later.');
    }
  }

  /** By name, folders first. Without what is in the trash, or cannot be opened any more. */
  async favourites(userId: string): Promise<SearchHit[]> {
    const { rows, own, lent, above } = await this.marked(userId);
    const items = rows
      .filter((r) => this.within(r, own, lent, above) && !above.get(String(r['id']))!.some((p) => p.gone))
      .map((r) => ({ ...this.toHit(r, above.get(String(r['id']))!, own, lent), favourite: true }));
    await showTags(this.db, items.filter((i) => i.space));
    return items;
  }

  /** Marks of what cannot be opened any more. What lies in the trash may come back, so it is not among them. */
  async lostFavourites(userId: string): Promise<string[]> {
    const { rows, own, lent, above } = await this.marked(userId);
    return rows.filter((r) => r['purged_at'] !== null || !this.within(r, own, lent, above)).map((r) => String(r['id']));
  }

  private within(r: Row, own: Map<string, Row>, lent: Map<string, string>, above: Map<string, Above[]>): boolean {
    return own.has(String(r['space_id'])) || above.get(String(r['id']))!.some((p) => lent.has(p.id));
  }

  private async marked(userId: string): Promise<{ rows: Row[]; own: Map<string, Row>; lent: Map<string, string>; above: Map<string, Above[]> }> {
    const rows = await this.db.query(
      `SELECT ${ITEM_COLUMNS}, n.space_id ${ITEM_FROM} JOIN favourites f ON f.node_id = n.id AND f.user_id = $1 ORDER BY n.kind = 'file', n.name_key, n.id`,
      [userId]
    );
    if (!rows.length) return { rows, own: new Map(), lent: new Map(), above: new Map() };
    const spaces = await this.db.query('SELECT s.id, s.kind, s.name FROM memberships m JOIN spaces s ON s.id = m.space_id WHERE m.user_id = $1', [userId]);
    return {
      rows,
      own: new Map(spaces.map((s) => [String(s['id']), s])),
      lent: new Map((await this.sharedWith(userId)).map((r) => [String(r['id']), String(r['by_name'])])),
      above: await this.above(rows.map((r) => String(r['id'])))
    };
  }

  private async searchNow(userId: string, query: unknown): Promise<SearchResults> {
    const { q, type, days, where, tag, offset } = SearchSchema.parse(query);
    const spaces = await this.db.query(
      `SELECT s.id, s.kind, s.name FROM memberships m JOIN spaces s ON s.id = m.space_id WHERE m.user_id = $1
         AND ($2::text IS NULL OR ($2 = 'mine' AND s.person_id = $1) OR s.id::text = $2)`,
      [userId, where ?? null]
    );
    const roots = !where || where === 'shared' ? await this.sharedWith(userId) : [];
    const words = [...new Set(q.toLowerCase().split(/\s+/))].filter(Boolean);
    const named = '(SELECT COALESCE(bool_and(position(w IN n.name_key) > 0), TRUE) FROM unnest($3::text[]) AS w)';
    const rows = await this.find(
      // First what is out of reach: whatever lies in the trash, or in a folder there
      `WITH RECURSIVE dead AS (
         SELECT id FROM nodes WHERE space_id = ANY($1::uuid[]) AND trashed_at IS NOT NULL AND purged_at IS NULL
         UNION SELECT c.id FROM nodes c JOIN dead ON c.parent_id = dead.id
       ), lent AS (
         SELECT unnest($2::uuid[]) AS id
         UNION SELECT c.id FROM nodes c JOIN lent ON c.parent_id = lent.id WHERE c.trashed_at IS NULL AND c.purged_at IS NULL
       ), inside AS MATERIALIZED (SELECT hash FROM texts WHERE words @@ $6::tsquery)
       SELECT ${ITEM_COLUMNS}, n.space_id, ${named} AS by_name ${ITEM_FROM} LEFT JOIN dead ON dead.id = n.id LEFT JOIN lent ON lent.id = n.id
         LEFT JOIN inside ON inside.hash = v.blob_hash
       WHERE n.trashed_at IS NULL AND n.purged_at IS NULL
         AND ((n.space_id = ANY($1::uuid[]) AND dead.id IS NULL) OR lent.id IS NOT NULL)
         AND (${named} OR inside.hash IS NOT NULL)
         AND ($4::int IS NULL OR n.modified_at > NOW() - make_interval(days => $4)) ${type ? `AND ${TYPES[type]}` : ''}
         ${tag ? 'AND n.id IN (SELECT g.node_id FROM node_tags g JOIN tags t ON t.id = g.tag_id WHERE t.id = $7 AND t.space_id = ANY($1::uuid[]))' : ''}
       ORDER BY by_name DESC, n.modified_at DESC, n.id LIMIT ${PAGE + 1} OFFSET $5`,
      [spaces.map((s) => s['id']), roots.map((r) => r['id']), words, days ?? null, offset, queryOf(q), ...(tag ? [tag] : [])]
    );
    const found = rows.slice(0, PAGE);
    const above = await this.above(found.map((r) => String(r['id'])));
    const own = new Map(spaces.map((s) => [String(s['id']), s]));
    const lent = new Map(roots.map((r) => [String(r['id']), String(r['by_name'])]));
    const items = found.map((r) => ({ ...this.toHit(r, above.get(String(r['id']))!, own, lent), ...(r['by_name'] ? {} : { inside: true }) }));
    await markFavourites(this.db, userId, items);
    await showTags(this.db, items.filter((i) => i.space));
    const [waiting] = await this.db.query(`SELECT 1 FROM texts WHERE read_at IS NULL AND retry_at < NOW() + INTERVAL '3 minutes' LIMIT 1`);
    return { items, hasMore: rows.length > PAGE, reading: Boolean(waiting) };
  }

  /** What others have shared with this person, as far as it can be reached. */
  private sharedWith(userId: string): Promise<Row[]> {
    return this.db.query(
      `SELECT DISTINCT ON (n.id) n.id, u.display_name AS by_name FROM shares h JOIN nodes n ON n.id = h.node_id JOIN users u ON u.id = h.created_by
       WHERE h.kind <> 'link' AND (h.expires_at IS NULL OR h.expires_at > NOW())
         AND (h.user_id = $1 OR EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = h.space_id AND m.user_id = $1))
         AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = n.space_id AND m.user_id = $1)
         AND NOT EXISTS (WITH RECURSIVE up AS (SELECT n.id, n.parent_id, n.trashed_at, n.purged_at UNION ALL ${UP})
           SELECT 1 FROM up WHERE up.trashed_at IS NOT NULL OR up.purged_at IS NOT NULL)
       ORDER BY n.id, h.created_at`,
      [userId]
    );
  }

  /** The item and its folders, from the top down. */
  private async above(ids: string[]): Promise<Map<string, Above[]>> {
    const rows = ids.length
      ? await this.db.query(
          `WITH RECURSIVE up AS (SELECT id AS item, id, parent_id, name, trashed_at, purged_at, 0 AS depth FROM nodes WHERE id = ANY($1::uuid[])
             UNION ALL SELECT up.item, p.id, p.parent_id, p.name, p.trashed_at, p.purged_at, up.depth + 1 FROM nodes p JOIN up ON p.id = up.parent_id)
           SELECT item, id, name, trashed_at IS NOT NULL OR purged_at IS NOT NULL AS gone FROM up ORDER BY depth DESC`,
          [ids]
        )
      : [];
    const paths = new Map<string, Above[]>(ids.map((id) => [id, []]));
    for (const r of rows) paths.get(String(r['item']))!.push({ id: String(r['id']), name: String(r['name']), gone: r['gone'] === true });
    return paths;
  }

  private toHit(r: Row, path: Above[], own: Map<string, Row>, lent: Map<string, string>): SearchHit {
    const item = toItem(r);
    const space = own.get(String(r['space_id']));
    if (space) return { ...item, space: { id: String(space['id']), kind: space['kind'] as SpaceKind, name: String(space['name']) }, by: null, folders: named(path.slice(0, -1)) };
    // What lies above a shared folder is nobody else's business
    const from = path.findIndex((p) => lent.has(p.id));
    return { ...item, parentId: from === path.length - 1 ? null : item.parentId, space: null, by: lent.get(path[from]!.id)!, folders: named(path.slice(from, -1)) };
  }
}
