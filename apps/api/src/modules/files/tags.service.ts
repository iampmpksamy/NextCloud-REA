import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AssignTagsSchema, CreateTagSchema, RenameTagSchema, type SpaceKind, type Tag, type TagRef, type FileItem } from '@dainas/shared-types';
import { conflict, fail, notFound } from '../../common/errors';
import { Database, type Queryable } from '../../database/database.service';
import { Turns } from '../../common/turns';
import { rowsOf, SpacesService, UUID } from '../spaces/spaces.service';

const MOST_IN_SPACE = 200;
const MOST_ON_ITEM = 20;
const GONE = 'This tag does not exist any more.';
/** Names that look the same are the same. */
const keyOf = (name: string) => name.normalize('NFKC').replace(/[\u200c\u200d]/g, '').toLowerCase();

/** Only for items in spaces of which this person is a member: a tag can say something that a share does not. */
export async function showTags(db: Database, items: FileItem[]): Promise<void> {
  if (!items.length) return;
  const rows = await db.query(
    'SELECT g.node_id, t.id, t.name FROM node_tags g JOIN tags t ON t.id = g.tag_id WHERE g.node_id = ANY($1::uuid[]) ORDER BY t.name_key',
    [items.map((i) => i.id)]
  );
  const byNode = new Map<string, TagRef[]>();
  for (const r of rows) {
    const id = String(r['node_id']);
    byNode.set(id, [...(byNode.get(id) ?? []), { id: String(r['id']), name: String(r['name']) }]);
  }
  for (const item of items) item.tags = byNode.get(item.id) ?? [];
}

/** To the new items, as far as their space has tags with the same names. Others would tell its members something new. */
export async function carryTags(tx: Queryable, ids: string[], newIds: string[], spaceId: string): Promise<void> {
  await tx.query(
    `INSERT INTO node_tags (node_id, tag_id) SELECT m.new_id, there.id FROM unnest($1::uuid[], $2::uuid[]) AS m(old_id, new_id)
       JOIN node_tags g ON g.node_id = m.old_id JOIN tags t ON t.id = g.tag_id JOIN tags there ON there.space_id = $3 AND there.name_key = t.name_key`,
    [ids, newIds, spaceId]
  );
}

/** Every space has its own. All members see and use them; only owners and managers change them for everybody. */
@Injectable()
export class TagsService {
  private readonly turns = new Turns(2, 5);
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SpacesService) private readonly spaces: SpacesService
  ) {}

  list(userId: string): Promise<Tag[]> {
    return this.turns.run(userId, () => this.listNow(userId));
  }

  private async listNow(userId: string): Promise<Tag[]> {
    const rows = await this.db.tx(async (tx) => {
      await tx.query("SET LOCAL statement_timeout = '10s'; SET LOCAL jit = off");
      return rowsOf(
        tx,
      `WITH RECURSIVE mine AS (
         SELECT s.id, s.kind, s.name, m.role FROM memberships m JOIN spaces s ON s.id = m.space_id WHERE m.user_id = $1 AND EXISTS (SELECT 1 FROM tags t WHERE t.space_id = s.id)
       ), dead AS (
         SELECT id FROM nodes WHERE space_id IN (SELECT id FROM mine) AND trashed_at IS NOT NULL AND purged_at IS NULL
         UNION SELECT c.id FROM nodes c JOIN dead ON c.parent_id = dead.id
       ), counts AS (
         SELECT g.tag_id, COUNT(*) FILTER (WHERE dead.id IS NULL) AS n FROM node_tags g JOIN tags t ON t.id = g.tag_id JOIN mine ON mine.id = t.space_id
           LEFT JOIN dead ON dead.id = g.node_id GROUP BY g.tag_id
       )
       SELECT t.id, t.name, mine.id AS space_id, mine.kind, mine.name AS space_name, mine.role, COALESCE(counts.n, 0) AS items
       FROM tags t JOIN mine ON mine.id = t.space_id LEFT JOIN counts ON counts.tag_id = t.id
       ORDER BY mine.kind <> 'personal', LOWER(mine.name), mine.id, t.name_key`,
        [userId]
      );
    });
    return rows.map((r) => ({
      id: String(r['id']),
      name: String(r['name']),
      items: Number(r['items']),
      space: { id: String(r['space_id']), kind: r['kind'] as SpaceKind, name: String(r['space_name']) },
      canManage: r['role'] !== 'member'
    }));
  }

  async create(userId: string, body: unknown): Promise<TagRef> {
    const { spaceId, name } = CreateTagSchema.parse(body);
    const { spaceId: id } = await this.spaces.enter(this.db, userId, spaceId ?? null);
    return this.db.tx(async (tx) => {
      await this.spaces.lock(tx, userId, id);
      await this.mustBeFree(tx, id, name, null);
      const { rows: [count] } = await tx.query('SELECT COUNT(*) AS n FROM tags WHERE space_id = $1', [id]);
      if (Number(count!['n']) >= MOST_IN_SPACE) fail(HttpStatus.UNPROCESSABLE_ENTITY, 'TOO_MANY_TAGS', `There can be up to ${MOST_IN_SPACE} tags in one place. Delete some first.`);
      const { rows } = await tx.query('INSERT INTO tags (space_id, name, name_key) VALUES ($1, $2, $3) RETURNING id', [id, name, keyOf(name)]);
      return { id: String(rows[0]!['id']), name };
    });
  }

  private async mustBeFree(tx: Queryable, spaceId: string, name: string, except: string | null): Promise<void> {
    const { rows } = await tx.query('SELECT id, name FROM tags WHERE space_id = $1 AND name_key = $2 AND id IS DISTINCT FROM $3', [spaceId, keyOf(name), except]);
    if (rows[0]) conflict('TAG_EXISTS', `There is a tag "${String(rows[0]['name'])}" already.`, { existing: { id: rows[0]['id'], name: rows[0]['name'] } });
  }

  /** The space of a tag, under its lock. Somebody else's tag answers like one that does not exist. */
  private async change<T>(userId: string, tagId: string, work: (tx: Queryable, spaceId: string) => Promise<T>): Promise<T> {
    const [r] = UUID.test(tagId)
      ? await this.db.query('SELECT t.space_id FROM tags t JOIN memberships m ON m.space_id = t.space_id AND m.user_id = $2 WHERE t.id = $1', [tagId, userId])
      : [];
    if (!r) notFound(GONE);
    return this.db.tx(async (tx) => {
      const access = await this.spaces.lock(tx, userId, String(r['space_id']));
      this.spaces.mustManage(access);
      if (!(await tx.query('SELECT 1 FROM tags WHERE id = $1', [tagId])).rowCount) notFound(GONE);
      return work(tx, access.spaceId);
    });
  }

  rename(userId: string, id: string, body: unknown): Promise<TagRef> {
    const { name } = RenameTagSchema.parse(body);
    return this.change(userId, id, async (tx, spaceId) => {
      await this.mustBeFree(tx, spaceId, name, id);
      await tx.query('UPDATE tags SET name = $2, name_key = $3 WHERE id = $1', [id, name, keyOf(name)]);
      return { id, name };
    });
  }

  /** The items stay. */
  remove(userId: string, id: string): Promise<void> {
    return this.change(userId, id, async (tx) => void (await tx.query('DELETE FROM tags WHERE id = $1', [id])));
  }

  /** On several items of one space. Only what was asked for changes, so that two people do not undo each other. */
  assign(userId: string, body: unknown): Promise<void> {
    const wanted = AssignTagsSchema.parse(body);
    return this.turns.run(userId, () => this.assignNow(userId, wanted));
  }

  private async assignNow(userId: string, { ids, add, remove }: { ids: string[]; add: string[]; remove: string[] }): Promise<void> {
    const spaceId = await this.spaces.ofNode(userId, ids[0]!);
    await this.db.tx(async (tx) => {
      await this.spaces.lock(tx, userId, spaceId);
      // Also not in the trash, or in a folder there
      const open = await rowsOf(
        tx,
        `WITH RECURSIVE up AS (SELECT id AS item, parent_id, trashed_at, purged_at FROM nodes WHERE id = ANY($1::uuid[]) AND space_id = $2
           UNION ALL SELECT up.item, p.parent_id, p.trashed_at, p.purged_at FROM nodes p JOIN up ON p.id = up.parent_id)
         SELECT item FROM up GROUP BY item HAVING bool_and(trashed_at IS NULL AND purged_at IS NULL)`,
        [ids, spaceId]
      );
      if (open.length < ids.length) notFound(ids.length === 1 ? undefined : 'Some of these items do not exist any more. Load the page again.');
      const known = await rowsOf(tx, 'SELECT id FROM tags WHERE id = ANY($1::uuid[]) AND space_id = $2', [add, spaceId]);
      if (known.length < add.length) notFound(GONE);
      await tx.query('DELETE FROM node_tags WHERE node_id = ANY($1::uuid[]) AND tag_id = ANY($2::uuid[])', [ids, remove]);
      await tx.query('INSERT INTO node_tags (node_id, tag_id) SELECT i, t FROM unnest($1::uuid[]) i, unnest($2::uuid[]) t ON CONFLICT DO NOTHING', [ids, add]);
      const { rowCount } = await tx.query('SELECT 1 FROM node_tags WHERE node_id = ANY($1::uuid[]) GROUP BY node_id HAVING COUNT(*) > $2 LIMIT 1', [ids, MOST_ON_ITEM]);
      if (rowCount) fail(HttpStatus.UNPROCESSABLE_ENTITY, 'TOO_MANY_TAGS', `One item can have up to ${MOST_ON_ITEM} tags.`);
    });
  }
}
