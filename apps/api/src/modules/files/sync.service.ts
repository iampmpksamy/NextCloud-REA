import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { SyncChange, SyncChanges, SyncScope } from '@dainas/shared-types';
import { fail, notFound } from '../../common/errors';
import { generationChanged, serverGeneration } from '../../common/generation';
import { ServerKey } from '../../common/server-key';
import { Turns } from '../../common/turns';
import { Database } from '../../database/database.service';
import { rowsOf, SpacesService } from '../spaces/spaces.service';
import { ITEM_COLUMNS, toItem } from './files.service';

type Row = Record<string, unknown>;

/** Changes in one answer. */
const PAGE = 500;
/** Rows that are looked at in one step. In a shared folder most of them may lie somewhere else. */
const STEP = 2000;
/** After this, the client asks again. */
const LONGEST_MS = 2000;
const LAST_ID = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
const FIRST_ID = '00000000-0000-0000-0000-000000000000';

/** Where a client stands. */
interface Place {
  generation: string;
  /** The number of the space when this client was last up to date, or began. It cannot know anything that was gone by then. */
  began: number;
  revision: number;
  id: string;
  /** While this share exists, nothing was missed in between. */
  share: string | null;
}

/** Tells devices what has changed, in a space or in something that was shared with this person. */
@Injectable()
export class SyncService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SpacesService) private readonly spaces: SpacesService,
    @Inject(ServerKey) private readonly key: ServerKey
  ) {}

  /** Tests make them smaller. */
  page = PAGE;
  step = STEP;

  /** Shared items inside another one that gives the same rights are left out: they would arrive twice. */
  async scopes(userId: string): Promise<SyncScope[]> {
    const spaces = await this.db.query(
      `SELECT s.id, s.kind, s.name, s.revision, m.role FROM memberships m JOIN spaces s ON s.id = m.space_id
       WHERE m.user_id = $1 ORDER BY s.kind <> 'personal', s.id`,
      [userId]
    );
    const shares = await this.db.query(
      `WITH RECURSIVE mine AS (
         SELECT h.node_id, h.rights, u.display_name FROM shares h JOIN nodes n ON n.id = h.node_id JOIN users u ON u.id = h.created_by
         WHERE h.kind <> 'link' AND (h.expires_at IS NULL OR h.expires_at > NOW())
           AND (h.user_id = $1 OR EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = h.space_id AND m.user_id = $1))
           AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = n.space_id AND m.user_id = $1)
       ), up AS (
         SELECT n.id AS root, n.id, n.parent_id, n.trashed_at IS NOT NULL OR n.purged_at IS NOT NULL AS gone
           FROM nodes n WHERE n.id IN (SELECT node_id FROM mine)
         UNION ALL SELECT up.root, p.id, p.parent_id, p.trashed_at IS NOT NULL OR p.purged_at IS NOT NULL FROM nodes p JOIN up ON p.id = up.parent_id
       ), best AS (
         SELECT DISTINCT ON (node_id) * FROM mine ORDER BY node_id, rights = 'edit' DESC, display_name
       )
       SELECT b.node_id AS id, n.kind, n.name, b.rights, b.display_name FROM best b JOIN nodes n ON n.id = b.node_id
       WHERE NOT EXISTS (SELECT 1 FROM up WHERE up.root = b.node_id AND up.gone)
         AND NOT EXISTS (SELECT 1 FROM up JOIN best o ON o.node_id = up.id WHERE up.root = b.node_id AND up.id <> b.node_id AND (o.rights = 'edit' OR b.rights = 'view'))
       ORDER BY b.node_id`,
      [userId]
    );
    return [
      ...spaces.map((r) => ({ type: 'space', id: String(r['id']), kind: r['kind'], name: String(r['name']), role: r['role'], revision: Number(r['revision']) }) as SyncScope),
      ...shares.map((r) => ({ type: 'share', id: String(r['id']), kind: r['kind'], name: String(r['name']), rights: r['rights'], by: String(r['display_name']), revision: null }) as SyncScope)
    ];
  }

  /** Whoever polls with many devices, or begins again and again, does not hold up the others. */
  private readonly turns = new Turns(2, 6);

  changes(userId: string, wanted: { space: string | null; item: string | null }, cursor: string | null): Promise<SyncChanges> {
    return this.turns.run(userId, () => this.changesNow(userId, wanted, cursor));
  }

  private async changesNow(userId: string, wanted: { space: string | null; item: string | null }, cursor: string | null): Promise<SyncChanges> {
    if (wanted.space !== null && wanted.item !== null) fail(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'Ask for a space or for a shared item.');
    const generation = await serverGeneration(this.db);
    const purpose = (id: string) => `sync:${userId}:${id}`;
    const known = (id: string): Place | null => {
      if (cursor === null) return null;
      const place = this.open(purpose(id), cursor);
      return place.generation === generation ? place : generationChanged();
    };
    // Before anything else: what is missing after going back to a backup must not look like a share that has ended
    const named = wanted.item ?? wanted.space;
    if (named !== null) known(named);
    const access = wanted.item === null ? await this.spaces.enter(this.db, userId, wanted.space) : await this.spaces.reach(this.db, userId, wanted.item);
    // Only the shared item itself, as in the list of scopes
    if (wanted.item !== null && access.share?.rootId !== wanted.item) notFound();
    const root = access.share?.rootId ?? null;
    const at = root ?? access.spaceId;

    // Read before the rows: every change up to this number is finished and visible to them
    const [space] = await this.db.query('SELECT revision FROM spaces WHERE id = $1', [access.spaceId]);
    if (!space) notFound();
    const now = Number(space['revision']);
    const place = known(at) ?? { generation, began: now, revision: 0, id: FIRST_ID, share: access.share?.id ?? null };
    if (root !== null && cursor !== null) {
      const [still] = await this.db.query('SELECT 1 FROM shares WHERE id = $1 AND node_id = $2', [place.share, root]);
      if (!still) this.startOver();
    }

    const changes: SyncChange[] = [];
    const step = root === null ? this.page : this.step;
    const until = Date.now() + LONGEST_MS;
    let hasMore = true;
    while (hasMore && changes.length < this.page && Date.now() < until) {
      const { rows, nodes } = await this.read(access.spaceId, place, root, step);
      hasMore = rows.length === step;
      for (const r of rows) {
        if (changes.length === this.page) {
          hasMore = true;
          break;
        }
        const change = this.judge(r, nodes, place.began, root);
        if (change) changes.push(change);
        [place.revision, place.id] = [Number(r['revision']), String(r['id'])];
      }
    }
    if (!hasMore) {
      [place.revision, place.id] = [Math.max(place.revision, now), LAST_ID];
      place.began = place.revision; // What left before now has been told, and is not mentioned again
    }
    return { changes, cursor: this.close(purpose(at), place), hasMore, revision: hasMore || root !== null ? null : place.revision };
  }

  /**
   * The next rows in the order of their last change, and all folders above them. One statement, so that they fit
   * together. It only follows indexes, row by row: right after a very large change PostgreSQL does not know yet how
   * many rows are new, and its own plans took ten times as long.
   */
  private async read(spaceId: string, from: Place, root: string | null, step: number): Promise<{ rows: Row[]; nodes: Map<string, Row> }> {
    const all = await this.db.tx(async (tx) => {
      await tx.query('SET LOCAL jit = off; SET LOCAL enable_sort = off; SET LOCAL enable_bitmapscan = off');
      return rowsOf(
        tx,
        `WITH RECURSIVE page AS MATERIALIZED (
           SELECT id FROM nodes WHERE space_id = $1 AND (revision, id) > ($2, $3::uuid) ORDER BY revision, id LIMIT $4
         ), up AS (
           SELECT id, TRUE AS asked FROM page
           UNION SELECT d.from_parent, FALSE FROM page CROSS JOIN LATERAL
             (SELECT from_parent FROM departures WHERE node_id = page.id AND revision > $6 AND $5::uuid IS NOT NULL OFFSET 0) d
           UNION SELECT n.parent_id, FALSE FROM up CROSS JOIN LATERAL (SELECT parent_id FROM nodes WHERE id = up.id LIMIT 1) n
             WHERE n.parent_id IS NOT NULL AND up.id IS DISTINCT FROM $5::uuid
         )
         SELECT ${ITEM_COLUMNS}, up.asked,
           CASE WHEN up.asked AND $5::uuid IS NOT NULL THEN ARRAY(SELECT from_parent::text FROM departures WHERE node_id = n.id AND revision > $6) END AS parents
         FROM up CROSS JOIN LATERAL (SELECT * FROM nodes WHERE id = up.id LIMIT 1) n
           LEFT JOIN LATERAL (SELECT * FROM versions WHERE id = n.version_id AND up.asked LIMIT 1) v ON TRUE`,
        [spaceId, from.revision, from.id, step, root, from.began]
      );
    });
    const place = (r: Row) => [Number(r['revision']), String(r['id'])] as const;
    const rows = all.filter((r) => r['asked']).sort((x, y) => {
      const [[a, i], [b, j]] = [place(x), place(y)];
      return a - b || (i < j ? -1 : 1);
    });
    return { rows, nodes: new Map(all.map((r) => [String(r['id']), r])) };
  }

  /** What this client has to hear about a changed row. Null: nothing. */
  private judge(row: Row, nodes: Map<string, Row>, began: number, root: string | null): SyncChange | null {
    const id = String(row['id']);
    const here = this.where(id, nodes, root);
    if (here === 'there') {
      const item = toItem(row);
      return { id, item: id === root ? { ...item, parentId: null } : item }; // What lies above is not told
    }
    // It was in a folder that belongs here, and left it. Where to is nobody's business.
    const left = here === 'elsewhere' && ((row['parents'] as string[] | null) ?? []).some((p) => this.where(p, nodes, root) !== 'elsewhere');
    if (here === 'elsewhere' ? !left : Number(row['revision']) <= began) return null;
    return { id, item: null };
  }

  /** In this place, in the trash of this place (also inside a deleted folder), or somewhere else. */
  private where(id: string, nodes: Map<string, Row>, root: string | null): 'there' | 'gone' | 'elsewhere' {
    let gone = false;
    for (let at: string | null = id; at !== null; ) {
      const node = nodes.get(at);
      if (!node) return 'elsewhere';
      gone ||= Boolean(node['trashed_at'] ?? node['purged_at']);
      if (at === root) return gone ? 'gone' : 'there';
      at = node['parent_id'] as string | null;
    }
    return root !== null ? 'elsewhere' : gone ? 'gone' : 'there';
  }

  /** Sealed: the numbers in it would tell a guest how much the owner does elsewhere. */
  private close(purpose: string, p: Place): string {
    const wide = (n: number) => String(n).padStart(16, '0');
    return this.key.seal(purpose, [p.generation, wide(p.began), wide(p.revision), p.id, p.share ?? FIRST_ID].join(' '));
  }

  private open(purpose: string, cursor: string): Place {
    let text: string;
    try {
      text = this.key.open(purpose, cursor);
    } catch {
      return this.startOver();
    }
    const [generation, began, revision, id, share] = text.split(' ') as [string, string, string, string, string];
    return { generation, began: Number(began), revision: Number(revision), id, share };
  }

  private startOver(): never {
    fail(HttpStatus.GONE, 'START_OVER', 'Ask again without a cursor, and compare all files.');
  }
}
