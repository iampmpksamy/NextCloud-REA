import crypto from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ChangeCollectionSchema, type Collection, type CollectionColour, type ContactEntry, CreateCollectionSchema, type SpaceKind } from '@dainas/shared-types';
import { conflict, fail, notFound } from '../../common/errors';
import { Database, type Queryable } from '../../database/database.service';
import { rowsOf, SpacesService, UUID } from '../spaces/spaces.service';
import { type Card, readCard } from './cards';
import { boundsOf, isDone, type Item, readItem } from './items';
import { BadText, line } from './lines';
import { readWall } from './zones';

type Row = Record<string, unknown>;
export type CollectionKind = 'calendar' | 'contacts';
const MOST_IN_SPACE = 50;
const MOST_ENTRIES = 20_000;
const MOST_CONTACTS = 10_000;
export const MOST_ENTRY_BYTES = 1024 * 1024;
const MOST_BYTES = 200 * 1024 * 1024;
/** Programs that ask for changes less often get everything again. */
const TRACES_DAYS = 180;
const GONE = { calendar: 'This calendar does not exist any more.', contacts: 'This address book does not exist any more.' };

export interface Entry {
  id: string;
  collectionId: string;
  name: string;
  kind: 'event' | 'task' | 'contact';
  data: string;
  version: string;
  updatedAt: Date;
}
/** A collection that is held until the end of the transaction. */
export interface Held {
  id: string;
  kind: CollectionKind;
  spaceId: string;
  revision: string;
  canManage: boolean;
}
/** What somebody knows about the state that is replaced. Undefined: nothing. Null: there should be none. */
export type Expected = string | null | undefined;

const toEntry = (r: Row): Entry => ({ id: String(r['id']), collectionId: String(r['collection_id']), name: String(r['name']), kind: r['kind'] as Entry['kind'], data: String(r['data']), version: String(r['version']), updatedAt: r['updated_at'] as Date });
export const versionOf = (data: string) => crypto.createHash('sha256').update(data).digest('hex');
const time = (ms: number | null | undefined) => (ms == null ? null : new Date(ms).toISOString());

/** Up to 500 at once, and up to 8 MB. One that is larger comes alone. */
export function* portions<T>(all: T[], bytesOf: (one: T) => number): Generator<T[]> {
  let [some, bytes] = [[] as T[], 0];
  for (const one of all) {
    const more = bytesOf(one);
    if (some.length && (some.length >= 500 || bytes + more > 8 * 1024 * 1024)) {
      yield some;
      [some, bytes] = [[], 0];
    }
    some.push(one);
    bytes += more;
  }
  if (some.length) yield some;
}

/**
 * Calendars and address books. They belong to a space: what is in the personal one is private, and a workspace shares its
 * own with all members. Every entry is kept as the text in which it came, so that nothing of another program gets lost.
 */
@Injectable()
export class CollectionsService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SpacesService) private readonly spaces: SpacesService
  ) {}

  async list(userId: string, kind: CollectionKind): Promise<Array<Collection & { revision: string }>> {
    const rows = await this.db.query(
      `SELECT c.*, s.kind AS space_kind, s.name AS space_name, m.role, (SELECT COUNT(*) FROM entries e WHERE e.collection_id = c.id) AS items
       FROM collections c JOIN spaces s ON s.id = c.space_id JOIN memberships m ON m.space_id = s.id AND m.user_id = $1
       WHERE c.kind = $2 ORDER BY s.kind <> 'personal', LOWER(s.name), s.id, c.created_at, LOWER(c.name), c.id`,
      [userId, kind]
    );
    return rows.map((r) => ({
      id: String(r['id']),
      name: String(r['name']),
      colour: r['colour'] as CollectionColour,
      space: { id: String(r['space_id']), kind: r['space_kind'] as SpaceKind, name: String(r['space_name']) },
      items: Number(r['items']),
      canManage: r['role'] !== 'member',
      revision: String(r['revision'])
    }));
  }

  async create(userId: string, kind: CollectionKind, body: unknown, id: string = crypto.randomUUID()): Promise<Collection> {
    const input = CreateCollectionSchema.parse(body);
    const { spaceId } = await this.spaces.enter(this.db, userId, input.spaceId ?? null);
    await this.db.tx(async (tx) => {
      const access = await this.spaces.lock(tx, userId, spaceId);
      this.spaces.mustManage(access);
      const { rows: [count] } = await tx.query('SELECT COUNT(*) AS n FROM collections WHERE space_id = $1', [spaceId]);
      if (Number(count!['n']) >= MOST_IN_SPACE) fail(HttpStatus.UNPROCESSABLE_ENTITY, 'TOO_MANY', `There can be up to ${MOST_IN_SPACE} calendars and address books in one place. Delete some first.`);
      await tx.query('INSERT INTO collections (id, space_id, kind, name, colour) VALUES ($1, $2, $3, $4, $5)', [id, spaceId, kind, input.name, input.colour]);
    });
    return (await this.list(userId, kind)).find((c) => c.id === id) ?? notFound(GONE[kind]);
  }

  async change(userId: string, kind: CollectionKind, id: string, body: unknown): Promise<Collection> {
    const { name, colour } = ChangeCollectionSchema.parse(body);
    await this.hold(userId, kind, id, async (tx, held) => {
      this.mustManage(held);
      await tx.query('UPDATE collections SET name = COALESCE($2, name), colour = COALESCE($3, colour) WHERE id = $1', [id, name ?? null, colour ?? null]);
    });
    return (await this.list(userId, kind)).find((c) => c.id === id) ?? notFound(GONE[kind]);
  }

  /** With everything in it. */
  async remove(userId: string, kind: CollectionKind, id: string): Promise<void> {
    await this.hold(userId, kind, id, async (tx, held) => {
      this.mustManage(held);
      await tx.query('DELETE FROM collections WHERE id = $1', [id]);
    });
  }

  private mustManage(held: Held): void {
    if (!held.canManage) fail(HttpStatus.FORBIDDEN, 'MANAGERS_ONLY', 'Only owners and managers of this workspace can do this.');
  }

  /** Somebody else's collection answers like one that does not exist. */
  async look(userId: string, kind: CollectionKind, id: string): Promise<{ id: string; name: string; revision: string; tracesFrom: string }> {
    if (!UUID.test(id)) notFound(GONE[kind]);
    const [r] = await this.db.query(
      'SELECT c.* FROM collections c JOIN memberships m ON m.space_id = c.space_id AND m.user_id = $2 JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL WHERE c.id = $1 AND c.kind = $3',
      [id, userId, kind]
    );
    if (!r) notFound(GONE[kind]);
    return { id: String(r['id']), name: String(r['name']), revision: String(r['revision']), tracesFrom: String(r['traces_from']) };
  }

  /**
   * Locks a collection and counts the change. So a program that asks for changes can never miss one that was committed
   * late. Whoever is removed from the workspace at this moment cannot finish anything afterwards: the membership is held.
   */
  async hold<T>(userId: string, kind: CollectionKind, ids: string | string[], work: (tx: Queryable, held: Held, all: Held[]) => Promise<T>): Promise<T> {
    const wanted = [ids].flat();
    if (wanted.some((id) => !UUID.test(id))) notFound(GONE[kind]);
    return this.db.tx(async (tx) => {
      const all = new Map<string, Held>();
      for (const id of [...new Set(wanted)].sort()) {
        const access = await rowsOf(
          tx,
          `SELECT m.role FROM collections c JOIN memberships m ON m.space_id = c.space_id AND m.user_id = $2 JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL
           WHERE c.id = $1 AND c.kind = $3 FOR SHARE OF m`,
          [id, userId, kind]
        );
        if (!access[0]) notFound(GONE[kind]);
        const [r] = await rowsOf(tx, 'UPDATE collections SET revision = revision + 1 WHERE id = $1 RETURNING space_id, revision', [id]);
        if (!r) notFound(GONE[kind]);
        all.set(id, { id, kind, spaceId: String(r['space_id']), revision: String(r['revision']), canManage: access[0]['role'] !== 'member' });
      }
      const held = wanted.map((id) => all.get(id)!);
      return work(tx, held[0]!, held);
    });
  }

  // ── Entries ──

  async entry(userId: string, kind: Entry['kind'], id: string): Promise<Entry> {
    const [r] = UUID.test(id)
      ? await this.db.query(
          `SELECT e.* FROM entries e JOIN collections c ON c.id = e.collection_id JOIN memberships m ON m.space_id = c.space_id AND m.user_id = $2
           JOIN users u ON u.id = m.user_id AND u.disabled_at IS NULL WHERE e.id = $1 AND e.kind = $3`,
          [id, userId, kind]
        )
      : [];
    return r ? toEntry(r) : notFound(`This ${kind} does not exist any more.`);
  }

  async byName(q: Queryable | Database, collectionId: string, name: string): Promise<Entry | null> {
    const [r] = await rowsOf(q, 'SELECT * FROM entries WHERE collection_id = $1 AND name = $2', [collectionId, name]);
    return r ? toEntry(r) : null;
  }

  /** Some at a time, so that a large calendar does not have to fit into memory. Null: there is none of this name. */
  async *byNames(collectionId: string, names: string[]): AsyncGenerator<{ name: string; entry: Entry | null }> {
    for (let i = 0; i < names.length; i += 500) {
      const some = names.slice(i, i + 500);
      const sizes = new Map((await this.db.query('SELECT name, octet_length(data) AS bytes FROM entries WHERE collection_id = $1 AND name = ANY($2::text[])', [collectionId, some])).map((r) => [String(r['name']), Number(r['bytes'])]));
      for (const few of portions(some, (n) => sizes.get(n) ?? 0)) {
        const found = new Map((await this.db.query('SELECT * FROM entries WHERE collection_id = $1 AND name = ANY($2::text[])', [collectionId, few])).map((r) => [String(r['name']), toEntry(r)]));
        for (const name of few) yield { name, entry: found.get(name) ?? null };
      }
    }
  }

  /** Name and version of all. */
  async names(collectionId: string): Promise<Array<Pick<Entry, 'name' | 'version' | 'kind'> & { bytes: number; updatedAt: Date }>> {
    const rows = await this.db.query('SELECT name, version, kind, octet_length(data) AS bytes, updated_at FROM entries WHERE collection_id = $1 ORDER BY name', [collectionId]);
    return rows.map((r) => ({ name: String(r['name']), version: String(r['version']), kind: r['kind'] as Entry['kind'], bytes: Number(r['bytes']), updatedAt: r['updated_at'] as Date }));
  }

  /** What was changed or deleted after a revision. Null: that is not known any more. */
  async since(userId: string, kind: CollectionKind, id: string, revision: string): Promise<{ changed: string[]; gone: string[]; revision: string } | null> {
    await this.look(userId, kind, id);
    // One question, so that all of it is from the same moment
    const [r] = await this.db.query(
      `SELECT c.revision, c.traces_from, ARRAY(SELECT e.name FROM entries e WHERE e.collection_id = c.id AND e.revision > $2 ORDER BY e.revision, e.name) AS changed,
         ARRAY(SELECT g.name FROM gone_entries g WHERE g.collection_id = c.id AND g.revision > $2 ORDER BY g.revision, g.name) AS gone FROM collections c WHERE c.id = $1`,
      [id, revision]
    );
    if (!r) notFound(GONE[kind]);
    const now = String(r['revision']);
    if (BigInt(revision) > BigInt(now) || BigInt(revision) < BigInt(String(r['traces_from']))) return null;
    return { changed: r['changed'] as string[], gone: r['gone'] as string[], revision: now };
  }

  /** Of calendars this person sees: those that may have a date in between. */
  between(userId: string, from: Date, to: Date): AsyncGenerator<Entry> {
    return this.inPortions(
      `SELECT e.id, octet_length(e.data) AS bytes FROM entries e JOIN collections c ON c.id = e.collection_id JOIN memberships m ON m.space_id = c.space_id AND m.user_id = $1
       WHERE c.kind = 'calendar' AND e.kind = 'event' AND e.starts_at < $3 AND (e.ends_at IS NULL OR e.ends_at > $2) ORDER BY e.starts_at, e.id`,
      [userId, from, to]
    );
  }

  /** All that are open, and those that were done not long ago. */
  tasks(userId: string, doneSince: Date): AsyncGenerator<Entry> {
    return this.inPortions(
      `SELECT e.id, octet_length(e.data) AS bytes FROM entries e JOIN collections c ON c.id = e.collection_id JOIN memberships m ON m.space_id = c.space_id AND m.user_id = $1
       WHERE c.kind = 'calendar' AND e.kind = 'task' AND (e.done_at IS NULL OR e.done_at > $2) ORDER BY e.done_at DESC NULLS FIRST, e.ends_at NULLS LAST, e.created_at, e.id LIMIT 3001`,
      [userId, doneSince]
    );
  }

  /** Entries can be large, so never all of them lie in memory. */
  private async *inPortions(sql: string, params: unknown[]): AsyncGenerator<Entry> {
    for (const ids of portions(await this.db.query(sql, params), (r) => Number(r['bytes']))) {
      const found = new Map((await this.db.query('SELECT * FROM entries WHERE id = ANY($1::uuid[])', [ids.map((r) => r['id'])])).map((r) => [String(r['id']), toEntry(r)]));
      for (const { id } of ids) {
        const entry = found.get(String(id));
        // Deleted in this moment
        if (entry) yield entry;
      }
    }
  }

  async contacts(userId: string): Promise<{ items: ContactEntry[]; incomplete: boolean }> {
    const rows = await this.db.query(
      `SELECT e.id, e.collection_id, e.brief FROM entries e JOIN collections c ON c.id = e.collection_id JOIN memberships m ON m.space_id = c.space_id AND m.user_id = $1
       WHERE c.kind = 'contacts' AND e.brief->'group' IS NULL ORDER BY LOWER(e.brief->>'name'), e.id LIMIT ${MOST_CONTACTS + 1}`,
      [userId]
    );
    const items = rows.slice(0, MOST_CONTACTS).map((r) => {
      const { name, company, job, emails, phones } = r['brief'] as Card['brief'];
      return { id: String(r['id']), bookId: String(r['collection_id']), name, company, job, emails, phones };
    });
    return { items, incomplete: rows.length > MOST_CONTACTS };
  }

  /** Writes one entry. Whoever knows an older state than there is gets told, and nothing is replaced. */
  async put(tx: Queryable, held: Held, name: string, data: string, expected: Expected): Promise<Entry & { isNew: boolean }> {
    const bytes = Buffer.byteLength(data);
    if (bytes > MOST_ENTRY_BYTES) fail(HttpStatus.PAYLOAD_TOO_LARGE, 'ENTRY_TOO_LARGE', 'One entry can have up to 1 MB.');
    const old = await this.byName(tx, held.id, name);
    this.mustKnow(old, expected);
    const found = this.understand(held.kind, data);
    const [twin] = await rowsOf(tx, 'SELECT name FROM entries WHERE collection_id = $1 AND md5(uid) = md5($2) AND name <> $3', [held.id, found.uid, name]);
    if (twin) conflict('UID_TAKEN', 'This entry is here already under another name.', { name: String(twin['name']) });
    if (old && old.kind !== found.kind) fail(HttpStatus.CONFLICT, 'OTHER_KIND', 'An event cannot become a task, nor a task an event.');
    const { rows: [all] } = await tx.query('UPDATE collections SET bytes = bytes + $2 WHERE id = $1 RETURNING bytes, (SELECT COUNT(*) FROM entries WHERE collection_id = $1) AS n', [held.id, bytes - (old ? Buffer.byteLength(old.data) : 0)]);
    if (Number(all!['bytes']) > MOST_BYTES || (!old && Number(all!['n']) >= MOST_ENTRIES)) {
      fail(HttpStatus.INSUFFICIENT_STORAGE, 'COLLECTION_FULL', `One ${held.kind === 'calendar' ? 'calendar' : 'address book'} holds up to ${MOST_ENTRIES.toLocaleString('en')} entries and 200 MB. Delete old ones, or begin another.`);
    }
    const version = versionOf(data);
    const values = [held.id, name, found.uid, found.kind, data, version, held.revision, time(found.start), time(found.end), time(found.done), found.brief ? JSON.stringify(found.brief) : null];
    const [r] = await rowsOf(
      tx,
      `INSERT INTO entries (collection_id, name, uid, kind, data, version, revision, starts_at, ends_at, done_at, brief) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (collection_id, name) DO UPDATE SET uid = EXCLUDED.uid, data = EXCLUDED.data, version = EXCLUDED.version, revision = EXCLUDED.revision, starts_at = EXCLUDED.starts_at,
         ends_at = EXCLUDED.ends_at, done_at = EXCLUDED.done_at, brief = EXCLUDED.brief, updated_at = NOW() RETURNING *`,
      values
    );
    await tx.query('DELETE FROM gone_entries WHERE collection_id = $1 AND name = $2', [held.id, name]);
    return { ...toEntry(r!), isNew: !old };
  }

  async drop(tx: Queryable, held: Held, name: string, expected: Expected): Promise<void> {
    const old = await this.byName(tx, held.id, name);
    if (!old) notFound('This entry does not exist any more.');
    this.mustKnow(old, expected);
    await tx.query('DELETE FROM entries WHERE id = $1', [old.id]);
    await tx.query('UPDATE collections SET bytes = bytes - $2 WHERE id = $1', [held.id, Buffer.byteLength(old.data)]);
    await tx.query('INSERT INTO gone_entries (collection_id, name, revision) VALUES ($1, $2, $3) ON CONFLICT (collection_id, name) DO UPDATE SET revision = EXCLUDED.revision, deleted_at = NOW()', [held.id, name, held.revision]);
  }

  private mustKnow(old: Entry | null, expected: Expected): void {
    if (expected !== undefined && (old?.version ?? null) !== expected) conflict('CHANGED_MEANWHILE', 'This was changed in the meantime. Load it again, so that nothing gets lost.');
  }

  private understand(kind: CollectionKind, data: string): { uid: string; kind: Entry['kind']; start?: number | null; end?: number | null; done?: number | null; brief?: Card['brief'] } {
    try {
      // PostgreSQL cannot keep it, and no program needs it
      if (data.includes('\0')) throw new BadText('This has signs that cannot be kept.');
      if (kind === 'contacts') {
        const card = readCard(data);
        return { uid: card.uid, kind: 'contact', brief: card.brief };
      }
      const item = readItem(data);
      const bounds = boundsOf(item);
      return { uid: item.uid, kind: item.kind, start: bounds?.start ?? null, end: bounds?.end ?? null, done: item.kind === 'task' ? doneOf(item) : null };
    } catch (err) {
      if (err instanceof BadText) fail(HttpStatus.UNPROCESSABLE_ENTITY, 'BAD_ENTRY', err.message);
      throw err;
    }
  }

  async cleanUp(): Promise<void> {
    await this.db.tx(async (tx) => {
      const { rows } = await tx.query(`SELECT collection_id, MAX(revision) AS last FROM gone_entries WHERE deleted_at < NOW() - INTERVAL '${TRACES_DAYS} days' GROUP BY collection_id ORDER BY collection_id`);
      for (const r of rows) {
        await tx.query('UPDATE collections SET traces_from = GREATEST(traces_from, $2) WHERE id = $1', [r['collection_id'], r['last']]);
        await tx.query('DELETE FROM gone_entries WHERE collection_id = $1 AND revision <= $2', [r['collection_id'], r['last']]);
      }
    });
  }
}

function doneOf(item: Item): number | null {
  const part = item.master ?? item.exceptions[0]!;
  if (!isDone(part)) return null;
  // Somebody else's calendar program may have left out when
  return readWall(line(part, 'COMPLETED')?.value) ?? readWall(line(part, 'LAST-MODIFIED')?.value) ?? 0;
}
