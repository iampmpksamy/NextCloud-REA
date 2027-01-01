import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { EndLockSchema, type FileItem, type FileLock, MOST_LOCK_MINUTES, TakeLockSchema } from '@dainas/shared-types';
import { conflict, fail, notFound } from '../../common/errors';
import { holder } from '../../common/holder';
import { Database, type Queryable } from '../../database/database.service';
import { NotificationsService } from '../notifications/notifications.service';
import { type Access, rowsOf, SpacesService } from '../spaces/spaces.service';
import { AuditService } from '../system/audit.service';

/** With what only the program that holds it needs to know. */
export interface HeldLock extends FileLock {
  nodeId: string;
  token: string;
  owner: string | null;
}
type Row = Record<string, unknown>;

const LOCK = `l.node_id, l.token, l.user_id, l.session_id, l.app_password_id, l.office, l.owner, l.created_at, l.expires_at, u.display_name, COALESCE(s.name, a.name, 'Office') AS with_name, n.name AS item_name
  FROM locks l JOIN nodes n ON n.id = l.node_id JOIN users u ON u.id = l.user_id AND u.disabled_at IS NULL LEFT JOIN sessions s ON s.id = l.session_id LEFT JOIN app_passwords a ON a.id = l.app_password_id
  WHERE l.expires_at > NOW() AND (s.id IS NULL OR s.expires_at > NOW())`;

const toLock = (r: Row): HeldLock => {
  const now = holder.getStore();
  return {
    nodeId: String(r['node_id']),
    token: String(r['token']),
    owner: (r['owner'] as string | null) ?? null,
    by: { id: String(r['user_id']), displayName: String(r['display_name']) },
    with: String(r['with_name']),
    since: (r['created_at'] as Date).toISOString(),
    until: (r['expires_at'] as Date).toISOString(),
    mine: Boolean(now && (r['office'] ? r['office'] === now.office : r['session_id'] ? r['session_id'] === now.session : r['app_password_id'] === now.app))
  };
};
export const shownLock = ({ by, with: name, since, until, mine }: HeldLock): FileLock => ({ by, with: name, since, until, mine });

/** One lock for each file, against writing only (ADR-022). Folders are never locked. */
@Injectable()
export class LocksService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SpacesService) private readonly spaces: SpacesService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService
  ) {}

  async of(ids: string[]): Promise<Map<string, HeldLock>> {
    const rows = ids.length ? await this.db.query(`SELECT ${LOCK} AND l.node_id = ANY($1::uuid[])`, [ids]) : [];
    return new Map(rows.map((r) => [String(r['node_id']), toLock(r)]));
  }

  async show(items: FileItem[]): Promise<void> {
    const locks = await this.of(items.filter((i) => i.kind === 'file').map((i) => i.id));
    for (const item of items) {
      const lock = locks.get(item.id);
      if (lock) item.lock = shownLock(lock);
    }
  }

  /**
   * Under the lock of the space, before anything is written. `inside`: also what lies in this folder. Whoever holds
   * the lock goes on; a program also has to name it, because two programs may use the same password by mistake.
   */
  async mustBeFree(tx: Queryable, id: string, inside = false): Promise<void> {
    const rows = await rowsOf(
      tx,
      inside
        ? `SELECT ${LOCK} AND n.space_id = (SELECT space_id FROM nodes WHERE id = $1) AND $1 IN (
             WITH RECURSIVE a AS (SELECT n.id, n.parent_id UNION ALL SELECT p.id, p.parent_id FROM nodes p JOIN a ON p.id = a.parent_id) SELECT id FROM a)`
        : `SELECT ${LOCK} AND l.node_id = $1`,
      [id]
    );
    for (const r of rows) {
      const lock = toLock(r);
      if (!lock.mine || (r['app_password_id'] && !holder.getStore()?.tokens?.has(lock.token))) this.refuse(lock, String(r['item_name']));
    }
  }

  private refuse(lock: HeldLock, name: string): never {
    const who = lock.mine ? 'You are' : `${lock.by.displayName} is`;
    fail(HttpStatus.LOCKED, 'FILE_LOCKED', `${who} changing "${name}" with ${lock.with}. Try again later.`, { item: { id: lock.nodeId, name }, lock: shownLock(lock) });
  }

  /** What lies in the trash is locked by nobody. Call it after `mustBeFree`. */
  async forget(tx: Queryable, id: string): Promise<void> {
    await tx.query(
      `WITH RECURSIVE down AS (SELECT $1::uuid AS id UNION ALL SELECT n.id FROM nodes n JOIN down ON n.parent_id = down.id)
       DELETE FROM locks WHERE node_id IN (SELECT id FROM down)`,
      [id]
    );
  }

  private async hold(tx: Queryable, userId: string, id: string): Promise<Access> {
    const { spaceId } = await this.spaces.reach(tx, userId, id);
    await tx.query('SELECT 1 FROM spaces WHERE id = $1 FOR UPDATE', [spaceId]);
    const access = await this.spaces.reach(tx, userId, id);
    if (access.spaceId !== spaceId) notFound();
    return access;
  }

  /** Takes the lock, or renews one's own. */
  async take(userId: string, id: string, body: unknown): Promise<FileLock> {
    const { minutes } = TakeLockSchema.parse(body ?? {});
    // The office server holds it for everybody who edits the document, so it does not end with one session
    return shownLock(await this.lock(userId, id, minutes * 60));
  }

  /** `renew`: only the lock with this token. Otherwise a program gets a new one, or hears who has it. */
  async lock(userId: string, id: string, seconds: number, program?: { renew: string } | { owner: string | null }): Promise<HeldLock> {
    const now = holder.getStore();
    if (!now?.session && !now?.app) throw new Error('Nobody to give the lock to.');
    const lasts = Math.max(1, Math.min(seconds, MOST_LOCK_MINUTES * 60));
    return this.db.tx(async (tx) => {
      this.spaces.mustEdit(await this.hold(tx, userId, id));
      const [node] = await rowsOf(
        tx,
        `WITH RECURSIVE a AS (SELECT id, parent_id, trashed_at, purged_at FROM nodes WHERE id = $1 UNION ALL SELECT p.id, p.parent_id, p.trashed_at, p.purged_at FROM nodes p JOIN a ON p.id = a.parent_id)
         SELECT kind, name FROM nodes WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM a WHERE trashed_at IS NOT NULL OR purged_at IS NOT NULL)`,
        [id]
      );
      if (!node) notFound();
      if (node['kind'] !== 'file') fail(HttpStatus.BAD_REQUEST, 'NOT_A_FILE', 'Only files can be locked.');
      const [r] = await rowsOf(tx, `SELECT ${LOCK} AND l.node_id = $1`, [id]);
      const there = r && toLock(r);
      if (program && 'renew' in program) {
        if (!there?.mine || there.token !== program.renew) fail(HttpStatus.PRECONDITION_FAILED, 'LOCK_GONE', 'This lock has ended.');
      } else if (there && (program || !there.mine)) this.refuse(there, String(node['name']));
      // One's own from the browser becomes the one of the document
      const same = there && (!now.office || r['office']);
      if (same) await tx.query("UPDATE locks SET expires_at = NOW() + make_interval(secs => $2) WHERE node_id = $1", [id, lasts]);
      else {
        await tx.query('DELETE FROM locks WHERE node_id = $1', [id]); // One that has ended
        await tx.query(
          'INSERT INTO locks (node_id, user_id, session_id, app_password_id, office, owner, expires_at) VALUES ($1, $2, $3, $4, $5, $6, NOW() + make_interval(secs => $7))',
          [id, userId, now.office ? null : (now.session ?? null), now.session ? null : now.app, now.office ?? null, program && 'owner' in program ? program.owner : null, lasts]
        );
      }
      const [after] = await rowsOf(tx, `SELECT ${LOCK} AND l.node_id = $1`, [id]);
      return after ? toLock(after) : fail(HttpStatus.UNAUTHORIZED, 'SESSION_REQUIRED', 'Sign in to continue.');
    });
  }

  /** One's own, whatever it was taken with. That of somebody else only by an owner or manager, who says why. */
  async end(userId: string, id: string, body: unknown): Promise<void> {
    const { reason } = EndLockSchema.parse(body ?? {});
    const tell = await this.db.tx(async (tx) => {
      const access = await this.hold(tx, userId, id);
      const [r] = await rowsOf(tx, `SELECT ${LOCK} AND l.node_id = $1`, [id]);
      if (!r) return undefined; // It has ended already
      const office = holder.getStore()?.office;
      // The office server ends only its own, for whoever was the last to edit
      if (office && r['office'] !== office) fail(HttpStatus.PRECONDITION_FAILED, 'LOCK_GONE', 'This lock has ended.');
      const other = r['user_id'] !== userId && !office;
      if (other) {
        if (access.share || access.role === 'member') fail(HttpStatus.FORBIDDEN, 'NOT_YOUR_LOCK', 'Only whoever holds the lock, or an owner or manager, can end it.');
        if (!reason) conflict('REASON_NEEDED', 'Say why. Whoever holds the lock will read it.');
        await this.audit.record(userId, 'file.lock_ended', `${String(r['item_name'])}, held by ${String(r['display_name'])}: ${reason}`, tx);
      }
      await tx.query('DELETE FROM locks WHERE node_id = $1', [id]);
      return other ? this.notifications.lockEnded(tx, String(r['user_id']), id, userId, reason!) : undefined;
    });
    tell?.();
  }

  /** By the program that holds it. */
  async release(id: string, token: string): Promise<boolean> {
    const now = holder.getStore();
    const gone = await this.db.query('DELETE FROM locks WHERE node_id = $1 AND token = $2 AND app_password_id = $3 RETURNING 1', [id, token, now?.app ?? null]);
    return gone.length > 0;
  }

  async cleanUp(): Promise<void> {
    await this.db.query('DELETE FROM locks WHERE expires_at <= NOW()');
  }
}
