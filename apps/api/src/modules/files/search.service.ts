import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  type ActivityList, ActivitySchema, type ActivityType, type ItemDetails, MediaSchema, type NoteItem, NOTES_FOLDER, type RecentItem, type SearchHit, type SearchResults, SearchSchema, type SearchType, type SpaceKind, splitConflictName, type Timeline, TimelineSchema, type TwoVersions
} from '@dainas/shared-types';
import { fail, notFound } from '../../common/errors';
import { Turns } from '../../common/turns';
import { Database } from '../../database/database.service';
import { SpacesService } from '../spaces/spaces.service';
import { showTags } from './tags.service';
import { queryOf } from './words';
import { ITEM_COLUMNS, ITEM_FROM, markFavourites, nameKey, NOTHING_TO_DECIDE, toItem } from './files.service';

type Row = Record<string, unknown>;
type Dated = { r: Row; last: Omit<RecentItem['last'], 'at'> & { at: Date } };
interface Above {
  id: string;
  name: string;
  /** In the trash, or deleted for good. */
  gone: boolean;
}
const named = (path: Above[]) => path.map(({ id, name }) => ({ id, name }));
const PAGE = 50;
const RECENT = 8;
/** Shown, and looked at: a name alone does not say yet that the first version is there. */
const [MOST_CONFLICTS, MOST_SECOND_NAMES] = [200, 10_000];
/** Files of each place, by their last change of any kind: at first, and if too few of them can be opened. */
const LOOKED_AT = [100, 1000, 5000];
const LOOKED_AT_IN_ALL = 20_000;
const [MOST_NOTES, PHOTOS, MEDIA, MOST_EVENTS] = [2000, 500, 500, 500];
/** More files than this in one folder, by one person on one day, are one line. */
const TOGETHER = 3;
/** In millionths of a second from the year 1 to 1970, so that no place in the timeline is below zero. */
const EARLY = '62135596800000000';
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
  private readonly homeTurns = new Turns(2, 4);
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SpacesService) private readonly spaces: SpacesService
  ) {}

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

  /** Files that were changed in two places at once, in one's own places. */
  async conflicts(userId: string): Promise<{ items: TwoVersions[]; total: number }> {
    const all = await this.homeTurns.run(userId, () => this.twoVersions(userId, null));
    return { items: all.slice(0, MOST_CONFLICTS), total: all.length };
  }

  /** Also in what was shared for editing. */
  async conflict(userId: string, id: string): Promise<TwoVersions> {
    this.spaces.mustEdit(await this.spaces.reach(this.db, userId, id));
    const [two] = await this.twoVersions(userId, id);
    return two ?? notFound(NOTHING_TO_DECIDE);
  }

  private async twoVersions(userId: string, id: string | null): Promise<TwoVersions[]> {
    const spaces = await this.db.query('SELECT s.id, s.kind, s.name FROM memberships m JOIN spaces s ON s.id = m.space_id WHERE m.user_id = $1', [userId]);
    const columns = `SELECT ${ITEM_COLUMNS}, n.space_id, n.name_key, u.id AS by_id, u.display_name AS by_name ${ITEM_FROM} LEFT JOIN users u ON u.id = v.created_by`;
    // The words are those of the index `nodes_second_versions`
    const second = await this.db.query(
      `${columns} WHERE n.name LIKE '% (conflicted copy %' AND NOT n.both_stay AND n.trashed_at IS NULL AND n.purged_at IS NULL AND n.kind = 'file'
         AND ${id === null ? 'n.space_id = ANY($1::uuid[])' : 'n.id = $1'} ORDER BY n.modified_at DESC, n.id LIMIT ${MOST_SECOND_NAMES}`,
      [id ?? spaces.map((s) => s['id'])]
    );
    const wanted = second.flatMap((r) => {
      const first = splitConflictName(String(r['name']));
      return first ? [{ r, first }] : [];
    });
    if (!wanted.length) return [];
    const place = (r: Row, key: unknown) => JSON.stringify([r['space_id'], r['parent_id'], key]);
    const top = "'00000000-0000-0000-0000-000000000000'";
    const firsts = await this.db.query(
      `${columns} JOIN unnest($1::uuid[], $2::uuid[], $3::text[]) AS w(space_id, parent_id, name_key)
         ON n.space_id = w.space_id AND COALESCE(n.parent_id, ${top}) = COALESCE(w.parent_id, ${top}) AND n.name_key = w.name_key
       WHERE n.trashed_at IS NULL AND n.purged_at IS NULL AND n.kind = 'file'`,
      [wanted.map(({ r }) => r['space_id']), wanted.map(({ r }) => r['parent_id']), wanted.map(({ first }) => nameKey(first.name))]
    );
    const beside = new Map(firsts.map((r) => [place(r, r['name_key']), r]));
    const own = new Map(spaces.map((s) => [String(s['id']), s]));
    const lent = new Map(id === null ? [] : (await this.sharedWith(userId)).map((r) => [String(r['id']), String(r['by_name'])]));
    const above = await this.above([...second, ...firsts].map((r) => String(r['id'])));
    return wanted.flatMap(({ r, first }): TwoVersions[] => {
      const original = beside.get(place(r, nameKey(first.name)));
      const open = (x: Row) => this.within(x, own, lent, above) && !above.get(String(x['id']))!.some((p) => p.gone);
      if (!original || !open(r) || !open(original)) return [];
      const one = (x: Row) => ({
        ...this.toHit(x, above.get(String(x['id']))!, own, lent),
        author: x['by_id'] && (own.has(String(x['space_id'])) || x['by_id'] === userId) ? String(x['by_name']) : null
      });
      return [{ id: String(r['id']), name: String(original['name']), device: first.device, copy: one(r), original: one(original) }];
    });
  }

  /** The newest first. */
  recent(userId: string): Promise<RecentItem[]> {
    return this.homeTurns.run(userId, () => this.recentNow(userId));
  }

  private async recentNow(userId: string): Promise<RecentItem[]> {
    const spaces = await this.db.query('SELECT s.id, s.kind, s.name FROM memberships m JOIN spaces s ON s.id = m.space_id WHERE m.user_id = $1', [userId]);
    const roots = await this.sharedWith(userId);
    const own = new Map(spaces.map((s) => [String(s['id']), s]));
    const lent = new Map(roots.map((r) => [String(r['id']), String(r['by_name'])]));
    const given = new Map(roots.map((r) => [String(r['id']), r]));
    const paths = new Map<string, Above[]>();
    const open = new Map<string, Row>();
    const look = async (rows: Row[]) => {
      const fresh = rows.filter((r) => !paths.has(String(r['id'])));
      for (const [id, path] of await this.above(fresh.map((r) => String(r['id'])))) paths.set(id, path);
      for (const r of fresh) if (!paths.get(String(r['id']))!.some((p) => p.gone) && this.within(r, own, lent, paths)) open.set(String(r['id']), r);
    };
    const columns = `SELECT ${ITEM_COLUMNS}, n.space_id, v.created_at AS changed_at, u.id AS by_id, u.display_name AS by_name`;
    const joined = 'JOIN nodes n ON n.id = c.id LEFT JOIN versions v ON v.id = n.version_id LEFT JOIN users u ON u.id = v.created_by';
    if (lent.size) await look(await this.db.query(`${columns} FROM (SELECT unnest($1::uuid[]) AS id) c ${joined}`, [[...lent.keys()]]));
    /*
     * Of each place first what was touched last. Often that is enough. If most of it lies in the trash,
     * or outside of what was shared, more is looked at there, up to an end.
     */
    let places = [...new Set([...own.keys(), ...roots.map((r) => String(r['space_id']))])];
    for (const step of LOOKED_AT) {
      if (!places.length) break;
      const most = Math.min(step, Math.ceil(LOOKED_AT_IN_ALL / places.length));
      const rows = await this.db.query(
        `${columns} FROM (SELECT t.id FROM unnest($1::uuid[]) AS p(id),
           LATERAL (SELECT id FROM nodes WHERE space_id = p.id AND kind = 'file' AND trashed_at IS NULL AND purged_at IS NULL ORDER BY revision DESC, id DESC LIMIT $2) t) c ${joined}`,
        [places, most]
      );
      await look(rows);
      places = places.filter((id) => {
        const here = rows.filter((r) => r['space_id'] === id);
        return here.length >= most && here.filter((r) => open.has(String(r['id']))).length < RECENT;
      });
    }
    return [...open.values()]
      .flatMap((r): Dated[] => {
        const gift = given.get(String(r['id']));
        const shared = gift ? (gift['shared_at'] as Date) : null;
        const changed = r['changed_at'] as Date | null;
        if (shared && (!changed || shared > changed)) return [{ r, last: { what: 'shared', at: shared, who: { id: String(gift!['by_id']), displayName: String(gift!['by_name']) } } }];
        if (!changed) return []; // A shared folder counts when it is given, not for ever
        const who = r['by_id'] && (own.has(String(r['space_id'])) || r['by_id'] === userId) ? { id: String(r['by_id']), displayName: String(r['by_name']) } : null;
        return [{ r, last: { what: 'changed', at: changed, who } }];
      })
      .sort((a, b) => b.last.at.getTime() - a.last.at.getTime() || String(a.r['id']).localeCompare(String(b.r['id'])))
      .slice(0, RECENT)
      .map(({ r, last }) => ({ ...this.toHit(r, paths.get(String(r['id']))!, own, lent), last: { ...last, at: last.at.toISOString() } }));
  }

  // ── Notes, photos, music, activity ──

  private own(userId: string): Promise<Row[]> {
    return this.db.query('SELECT s.id, s.kind, s.name FROM memberships m JOIN spaces s ON s.id = m.space_id WHERE m.user_id = $1', [userId]);
  }

  /** The Markdown files in the folders for notes, and those that were shared. The newest first. */
  notes(userId: string): Promise<{ items: NoteItem[]; incomplete: boolean }> {
    return this.turns.run(userId, async () => {
      const [spaces, shared] = [await this.own(userId), await this.sharedWith(userId)];
      const own = new Map(spaces.map((s) => [String(s['id']), s]));
      const lent = new Map(shared.map((r) => [String(r['id']), String(r['by_name'])]));
      const rows = await this.find(
        `WITH RECURSIVE inside AS (
           SELECT id FROM nodes WHERE space_id = ANY($1::uuid[]) AND parent_id IS NULL AND kind = 'folder' AND name_key = $2 AND trashed_at IS NULL AND purged_at IS NULL
           UNION ALL SELECT c.id FROM nodes c JOIN inside ON c.parent_id = inside.id WHERE c.trashed_at IS NULL AND c.purged_at IS NULL
         )
         SELECT ${ITEM_COLUMNS}, n.space_id, EXISTS (SELECT 1 FROM favourites f WHERE f.user_id = $4 AND f.node_id = n.id) AS favourite ${ITEM_FROM} WHERE n.id IN (SELECT id FROM inside UNION SELECT unnest($3::uuid[])) AND n.kind = 'file' AND v.mime_type = 'text/markdown'
         ORDER BY n.modified_at DESC, n.id LIMIT ${MOST_NOTES + 1}`,
        [[...own.keys()], nameKey(NOTES_FOLDER), [...lent.keys()], userId]
      );
      const mayWrite = new Map(shared.map((r) => [String(r['id']), r['rights'] === 'edit']));
      const items = (await this.hitsOf(rows.slice(0, MOST_NOTES), own, lent)).map((h, i) => ({ ...h, favourite: Boolean(rows[i]!['favourite']), readOnly: !own.has(String(rows[i]!['space_id'])) && !mayWrite.get(h.id) }));
      return { items, incomplete: rows.length > MOST_NOTES };
    });
  }

  private async hitsOf(rows: Row[], own: Map<string, Row>, lent: Map<string, string>): Promise<SearchHit[]> {
    const above = await this.above(rows.map((r) => String(r['id'])));
    return rows.map((r) => this.toHit(r, above.get(String(r['id']))!, own, lent));
  }

  /** What is in one's own places and not in the trash. `$1` are the spaces. */
  private readonly alive = `WITH RECURSIVE dead AS (
      SELECT id FROM nodes WHERE space_id = ANY($1::uuid[]) AND trashed_at IS NOT NULL AND purged_at IS NULL
      UNION SELECT c.id FROM nodes c JOIN dead ON c.parent_id = dead.id)`;

  /** Photos and videos by the time at which they were taken. */
  timeline(userId: string, query: unknown): Promise<Timeline> {
    const { zone, where, after } = TimelineSchema.parse(query);
    return this.turns.run(userId, async () => {
      const spaces = (await this.own(userId)).filter((s) => !where || (where === 'mine' ? s['kind'] === 'personal' : s['id'] === where));
      const [micros, id] = after?.split('_') ?? [null, null];
      const rows = await this.find(
        `${this.alive}, found AS MATERIALIZED (
           SELECT n.id, COALESCE(p.taken_at AT TIME ZONE $2, n.modified_at) AS at FROM nodes n JOIN versions v ON v.id = n.version_id LEFT JOIN pictures p ON p.hash = v.blob_hash
           WHERE n.space_id = ANY($1::uuid[]) AND n.trashed_at IS NULL AND n.purged_at IS NULL AND NOT EXISTS (SELECT 1 FROM dead WHERE dead.id = n.id)
             AND (v.mime_type LIKE 'image/%' AND v.mime_type <> 'image/svg+xml' OR v.mime_type LIKE 'video/%'))
         SELECT ${ITEM_COLUMNS}, n.space_id, f.at AS taken, (EXTRACT(EPOCH FROM f.at) * 1000000 + ${EARLY})::bigint::text AS place
         FROM found f JOIN nodes n ON n.id = f.id JOIN versions v ON v.id = n.version_id
         WHERE $3::bigint IS NULL OR ((EXTRACT(EPOCH FROM f.at) * 1000000 + ${EARLY})::bigint, f.id) < ($3::bigint, $4::uuid) ORDER BY f.at DESC, f.id DESC LIMIT ${PHOTOS + 1}`,
        [spaces.map((s) => s['id']), zone, micros, id]
      );
      const page = rows.slice(0, PHOTOS);
      const hits = await this.hitsOf(page, new Map(spaces.map((s) => [String(s['id']), s])), new Map());
      const last = page.at(-1);
      return { items: hits.map((h, i) => ({ ...h, at: (page[i]!['taken'] as Date).toISOString() })), next: rows.length > PHOTOS ? `${String(last!['place'])}_${String(last!['id'])}` : null };
    });
  }

  /** Music or videos, by name. */
  media(userId: string, query: unknown): Promise<{ items: SearchHit[]; hasMore: boolean }> {
    const { type, offset } = MediaSchema.parse(query);
    return this.turns.run(userId, async () => {
      const spaces = await this.own(userId);
      const rows = await this.find(
        `${this.alive} SELECT ${ITEM_COLUMNS}, n.space_id ${ITEM_FROM} WHERE n.space_id = ANY($1::uuid[]) AND n.trashed_at IS NULL AND n.purged_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM dead WHERE dead.id = n.id) AND ${TYPES[type]} ORDER BY n.name_key, n.id LIMIT ${MEDIA + 1} OFFSET $2`,
        [spaces.map((s) => s['id']), offset]
      );
      return { items: await this.hitsOf(rows.slice(0, MEDIA), new Map(spaces.map((s) => [String(s['id']), s])), new Map()), hasMore: rows.length > MEDIA };
    });
  }

  /**
   * What happened to everything that this person can open now. It is worked out from the versions and the shares, so
   * it ends where old versions are deleted. Several changes by one person to one file on one day are one line, and so are
   * many files in one folder.
   */
  activity(userId: string, query: unknown): Promise<ActivityList> {
    const { zone, days, type, person } = ActivitySchema.parse(query);
    return this.turns.run(userId, async () => {
      const [spaces, shared] = [await this.own(userId), await this.sharedWith(userId)];
      const own = new Map(spaces.map((s) => [String(s['id']), s]));
      const lent = new Map(shared.map((r) => [String(r['id']), String(r['by_name'])]));
      const rows = await this.find(
        `${this.alive}, lent AS (
           SELECT unnest($2::uuid[]) AS id
           UNION SELECT c.id FROM nodes c JOIN lent ON c.parent_id = lent.id WHERE c.trashed_at IS NULL AND c.purged_at IS NULL
         ), happened AS (
           (SELECT DISTINCT ON (n.id, w.what, v.created_by, (v.created_at AT TIME ZONE $4)::date) n.id AS node, w.what, v.created_at AS at, v.created_by AS who, NULL::text AS to_kind, NULL::text AS to_name, FALSE AS to_me
            FROM versions v JOIN nodes n ON n.id = v.node_id, LATERAL (SELECT CASE WHEN v.created_at = n.created_at THEN 'added' ELSE 'changed' END AS what) w
            WHERE v.created_at > NOW() - make_interval(days => $5) AND (n.space_id = ANY($1::uuid[]) OR n.id IN (SELECT id FROM lent))
            ORDER BY n.id, w.what, v.created_by, (v.created_at AT TIME ZONE $4)::date, v.created_at DESC)
           UNION ALL
           -- Only between those whom it concerns
           SELECT h.node_id, 'shared', h.created_at, h.created_by, h.kind, COALESCE(u.display_name, s.name), h.created_by <> $3
           FROM shares h LEFT JOIN users u ON u.id = h.user_id LEFT JOIN spaces s ON s.id = h.space_id
           WHERE h.created_at > NOW() - make_interval(days => $5) AND (h.expires_at IS NULL OR h.expires_at > NOW()) AND (h.created_by = $3 OR h.user_id = $3 OR h.space_id = ANY($1::uuid[]))
         )
         , open AS (
           SELECT e.*, k.id AS who_id, k.display_name AS who_name, ROW_NUMBER() OVER many AS place, COUNT(*) OVER (PARTITION BY e.what, k.id, (e.at AT TIME ZONE $4)::date, n.space_id, n.parent_id) AS files
           FROM happened e JOIN nodes n ON n.id = e.node
             -- What others do elsewhere is no business of a guest, except that they have shared it
             LEFT JOIN users k ON k.id = e.who AND (n.space_id = ANY($1::uuid[]) OR e.who = $3 OR e.what = 'shared')
           WHERE n.trashed_at IS NULL AND n.purged_at IS NULL AND NOT EXISTS (SELECT 1 FROM dead WHERE dead.id = n.id) AND (n.space_id = ANY($1::uuid[]) OR n.id IN (SELECT id FROM lent))
             AND ($6::text IS NULL OR e.what = $6) AND ($7::uuid IS NULL OR k.id = $7)
           WINDOW many AS (PARTITION BY e.what, k.id, (e.at AT TIME ZONE $4)::date, n.space_id, n.parent_id ORDER BY e.at DESC, n.id)
         )
         SELECT ${ITEM_COLUMNS}, n.space_id, o.what, o.at, o.to_kind, o.to_name, o.to_me, o.who_id, o.who_name, CASE WHEN o.what <> 'shared' AND o.files > ${TOGETHER} THEN o.files::int ELSE 1 END AS files
         FROM open o JOIN nodes n ON n.id = o.node LEFT JOIN versions v ON v.id = n.version_id
         WHERE o.what = 'shared' OR o.files <= ${TOGETHER} OR o.place = 1 ORDER BY o.at DESC, n.id LIMIT ${MOST_EVENTS + 1}`,
        [[...own.keys()], [...lent.keys()], userId, zone, Number(days), type ?? null, person ?? null]
      );
      const page = rows.slice(0, MOST_EVENTS);
      const hits = await this.hitsOf(page, own, lent);
      const people = await this.db.query(
        `SELECT DISTINCT u.id, u.display_name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.space_id = ANY($1::uuid[]) OR u.id = $2 ORDER BY u.display_name, u.id`,
        [[...own.keys()], userId]
      );
      return {
        items: page.map((r, i) => ({
          what: r['what'] as ActivityType,
          at: (r['at'] as Date).toISOString(),
          who: r['who_id'] ? { id: String(r['who_id']), displayName: String(r['who_name']) } : null,
          item: hits[i]!,
          files: Number(r['files']),
          ...(r['what'] === 'shared' ? { to: r['to_kind'] === 'person' && r['to_me'] ? null : { kind: r['to_kind'] as 'person' | 'space' | 'link', name: String(r['to_name'] ?? '') } } : {})
        })),
        incomplete: rows.length > MOST_EVENTS,
        people: people.map((p) => ({ id: String(p['id']), displayName: String(p['display_name']) }))
      };
    });
  }

  /** What the list does not say. */
  async details(userId: string, id: string): Promise<ItemDetails> {
    const access = await this.spaces.reach(this.db, userId, id);
    const [[r], above] = await Promise.all([
      this.db.query(
        `SELECT n.kind, u.id AS changed_id, u.display_name AS changed_name, o.id AS owner_id, o.display_name AS owner_name, b.id AS giver_id, b.display_name AS giver_name
         FROM nodes n JOIN spaces s ON s.id = n.space_id LEFT JOIN versions v ON v.id = n.version_id LEFT JOIN users u ON u.id = v.created_by LEFT JOIN users o ON o.id = s.person_id
           LEFT JOIN shares h ON h.id = $2 LEFT JOIN users b ON b.id = h.created_by WHERE n.id = $1`,
        [id, access.share?.id ?? null]
      ),
      this.above([id])
    ]);
    const path = above.get(id) ?? [];
    if (!r || !path.length || path.some((p) => p.gone)) notFound();
    const person = (key: string) => (r[`${key}_id`] ? { id: String(r[`${key}_id`]), displayName: String(r[`${key}_name`]) } : null);
    const from = access.share ? path.findIndex((p) => p.id === access.share!.rootId) : 0;
    const changedBy = person('changed');
    let contents: ItemDetails['contents'] = null;
    if (r['kind'] === 'folder') {
      // Only this takes long, so only this waits for its turn
      const [c] = await this.turns.run(userId, () => this.find(
        `WITH RECURSIVE down AS (SELECT id FROM nodes WHERE id = $1
           UNION ALL SELECT c.id FROM nodes c JOIN down ON c.parent_id = down.id WHERE c.trashed_at IS NULL AND c.purged_at IS NULL)
         SELECT COUNT(*) FILTER (WHERE n.kind = 'file') AS files, COUNT(*) FILTER (WHERE n.kind = 'folder') - 1 AS folders, COALESCE(SUM(v.size), 0) AS bytes
         FROM down JOIN nodes n ON n.id = down.id LEFT JOIN versions v ON v.id = n.version_id`,
        [id]
      ));
      contents = { files: Number(c!['files']), folders: Number(c!['folders']), bytes: Number(c!['bytes']) };
    }
    return {
      folders: named(path.slice(from, path.length - 1)),
      space: access.share ? null : { id: access.spaceId, kind: access.kind, name: access.name },
      owner: person(access.share ? 'giver' : 'owner'),
      changedBy: access.share && changedBy?.id !== userId ? null : changedBy,
      contents,
      mayEdit: access.share?.rights !== 'view'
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
      `SELECT DISTINCT ON (n.id) n.id, n.space_id, u.id AS by_id, u.display_name AS by_name, h.created_at AS shared_at, h.rights FROM shares h JOIN nodes n ON n.id = h.node_id JOIN users u ON u.id = h.created_by
       WHERE h.kind <> 'link' AND (h.expires_at IS NULL OR h.expires_at > NOW())
         AND (h.user_id = $1 OR EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = h.space_id AND m.user_id = $1))
         AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = n.space_id AND m.user_id = $1)
         AND NOT EXISTS (WITH RECURSIVE up AS (SELECT n.id, n.parent_id, n.trashed_at, n.purged_at UNION ALL ${UP})
           SELECT 1 FROM up WHERE up.trashed_at IS NOT NULL OR up.purged_at IS NOT NULL)
       ORDER BY n.id, h.rights = 'edit' DESC, h.created_at`,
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
