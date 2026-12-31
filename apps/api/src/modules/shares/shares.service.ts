import crypto from 'node:crypto';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  CreateShareSchema,
  SharePolicySchema,
  UpdateShareSchema,
  type CreatedShare,
  type CreateShare,
  type Share,
  type Sharee,
  type SharePolicy
} from '@dainas/shared-types';
import { hashPassword, hashToken } from '../../common/crypto.util';
import { conflict, fail, notFound } from '../../common/errors';
import { Database, type Queryable } from '../../database/database.service';
import { SecurityService } from '../auth/security.service';
import { type ActiveSession, SessionsService } from '../auth/sessions.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ABOVE, SpacesService, UUID } from '../spaces/spaces.service';
import { AuditService } from '../system/audit.service';

type Row = Record<string, unknown>;
const POLICY_SETTING = 'share_policy';
const DEFAULT_POLICY: SharePolicy = { links: true, maxDays: 90, passwordRequired: false };
const MOST_PER_ITEM = 100;
const DAY = 86_400_000;
const GONE = 'This share does not exist any more.';

const COLUMNS = `h.*, n.name AS item_name, n.kind AS item_kind, n.version_id, n.space_id AS item_space, COALESCE(v.size, 0) AS size, b.display_name AS by_name,
  t.display_name AS to_person, t.username AS to_username, w.name AS to_space, (SELECT COUNT(*) FROM memberships m WHERE m.space_id = h.space_id) AS to_members`;
const FROM = `FROM shares h JOIN nodes n ON n.id = h.node_id LEFT JOIN versions v ON v.id = n.version_id JOIN users b ON b.id = h.created_by
  LEFT JOIN users t ON t.id = h.user_id LEFT JOIN spaces w ON w.id = h.space_id`;
const ALIVE = '(h.expires_at IS NULL OR h.expires_at > NOW())';
/** Nothing that lies in the trash, also not in a folder there. */
const VISIBLE = `NOT EXISTS (WITH RECURSIVE a AS (SELECT n.id, n.parent_id, n.trashed_at, n.purged_at
  UNION ALL SELECT p.id, p.parent_id, p.trashed_at, p.purged_at FROM nodes p JOIN a ON p.id = a.parent_id)
  SELECT 1 FROM a WHERE a.trashed_at IS NOT NULL OR a.purged_at IS NOT NULL)`;

function toShare(r: Row): Share {
  const kind = r['kind'] as Share['kind'];
  const members = Number(r['to_members']);
  return {
    id: String(r['id']),
    kind,
    item: { id: String(r['node_id']), name: String(r['item_name']), kind: r['item_kind'] as 'file' | 'folder', size: Number(r['size']), versionId: (r['version_id'] as string | null) ?? null },
    to:
      kind === 'person'
        ? { id: String(r['user_id']), name: String(r['to_person']), detail: String(r['to_username']) }
        : kind === 'space'
          ? { id: String(r['space_id']), name: String(r['to_space']), detail: `Workspace, ${members === 1 ? 'one person' : `${members} people`}` }
          : null,
    rights: r['rights'] as Share['rights'],
    expiresAt: r['expires_at'] ? (r['expires_at'] as Date).toISOString() : null,
    hasPassword: r['password_hash'] !== null,
    createdAt: (r['created_at'] as Date).toISOString(),
    by: { id: String(r['created_by']), displayName: String(r['by_name']) },
    through: r['depth'] ? { id: String(r['node_id']), name: String(r['item_name']) } : null
  };
}

@Injectable()
export class SharesService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SpacesService) private readonly spaces: SpacesService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(SecurityService) private readonly security: SecurityService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService
  ) {}

  // ── Rules of the server ──

  async policy(q: Queryable | Database = this.db): Promise<SharePolicy> {
    const res: unknown = await (q as Queryable).query('SELECT value FROM settings WHERE key = $1', [POLICY_SETTING]);
    const [r] = Array.isArray(res) ? (res as Row[]) : (res as { rows: Row[] }).rows;
    return r ? (JSON.parse(String(r['value'])) as SharePolicy) : DEFAULT_POLICY;
  }

  /** Turning links off stops all of them at once. The other rules hold for new and changed links. */
  async savePolicy(admin: ActiveSession, body: unknown): Promise<SharePolicy> {
    const policy = SharePolicySchema.parse(body);
    await this.db.tx(async (tx) => {
      await this.sessions.holdAdmin(tx, admin);
      await tx.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [POLICY_SETTING, JSON.stringify(policy)]);
      const text = policy.links ? `links on, ${policy.maxDays ? `at most ${policy.maxDays} days` : 'no end date needed'}, password ${policy.passwordRequired ? 'required' : 'optional'}` : 'links off';
      await this.audit.record(admin.userId, 'share.rules', text, tx);
    });
    return policy;
  }

  private mustFollow(policy: SharePolicy, link: { expiresAt: Date | null; password: boolean }): void {
    if (!policy.links) fail(HttpStatus.FORBIDDEN, 'LINKS_OFF', 'Public links are turned off on this server.');
    if (policy.passwordRequired && !link.password) fail(HttpStatus.UNPROCESSABLE_ENTITY, 'PASSWORD_REQUIRED', 'This server requires a password for links.');
    if (policy.maxDays) {
      if (!link.expiresAt) fail(HttpStatus.UNPROCESSABLE_ENTITY, 'END_REQUIRED', 'This server requires an end date for links.');
      // A day of tolerance: the page thinks in days, and in another time zone
      if (link.expiresAt.getTime() > Date.now() + (policy.maxDays + 1) * DAY) {
        fail(HttpStatus.UNPROCESSABLE_ENTITY, 'END_TOO_LATE', `On this server a link can live for at most ${policy.maxDays} days.`);
      }
    }
  }

  // ── Reading ──

  /** Everything that gives others access to this item, also through a folder above it. For those who may share it. */
  async forItem(userId: string, itemId: string): Promise<Share[]> {
    this.mustShare(await this.spaces.reach(this.db, userId, itemId));
    const rows = await this.db.query(
      `WITH RECURSIVE ${ABOVE} SELECT ${COLUMNS}, up.depth ${FROM} JOIN up ON up.id = h.node_id WHERE ${ALIVE}
       ORDER BY up.depth, h.kind = 'link', LOWER(COALESCE(t.display_name, w.name))`,
      [itemId]
    );
    return rows.map(toShare);
  }

  async list(userId: string, view: string): Promise<Share[]> {
    const where =
      view === 'with-me'
        ? `h.kind <> 'link' AND h.created_by <> $1 AND (h.user_id = $1 OR EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = h.space_id AND m.user_id = $1))
           AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = n.space_id AND m.user_id = $1)`
        : view === 'links'
          ? `h.kind = 'link' AND h.created_by = $1`
          : view === 'by-me'
            ? `h.kind <> 'link' AND h.created_by = $1`
            : fail(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'Ask for with-me, by-me or links.');
    const rows = await this.db.query(`SELECT ${COLUMNS} ${FROM} WHERE ${where} AND ${ALIVE} AND ${VISIBLE} ORDER BY h.created_at DESC, h.id LIMIT 1000`, [userId]);
    return rows.map(toShare);
  }

  /** People of this server, and the workspaces of whoever asks. Never the other workspaces. */
  async sharees(userId: string, words: string): Promise<Sharee[]> {
    const text = words.trim();
    if (text.length < 2) return [];
    const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
    const rows = await this.db.query(
      `(SELECT 'person' AS kind, id, display_name AS name, username AS detail FROM users
          WHERE id <> $1 AND disabled_at IS NULL AND (display_name ILIKE $2 OR username ILIKE $2) ORDER BY LOWER(display_name) LIMIT 8)
       UNION ALL
       (SELECT 'space', s.id, s.name, 'Workspace' FROM spaces s JOIN memberships m ON m.space_id = s.id AND m.user_id = $1
          WHERE s.kind <> 'personal' AND s.name ILIKE $2 ORDER BY LOWER(s.name) LIMIT 5)`,
      [userId, like]
    );
    return rows.map((r) => ({ kind: r['kind'] as Sharee['kind'], id: String(r['id']), name: String(r['name']), detail: String(r['detail']) }));
  }

  // ── Changing ──

  private mustShare(access: { share: unknown; role: string }): void {
    if (access.share || access.role === 'member') fail(HttpStatus.FORBIDDEN, 'CANNOT_SHARE', 'Only the owner can share this, in a workspace its owners and managers.');
  }

  /** The lock of the space, as every change of its files. Then the answer to "may you" still holds at the end. */
  private async hold(tx: Queryable, userId: string, itemId: string): Promise<{ spaceId: string; name: string }> {
    const before = await this.spaces.reach(tx, userId, itemId);
    this.mustShare(before);
    await tx.query('SELECT 1 FROM spaces WHERE id = $1 FOR UPDATE', [before.spaceId]);
    const access = await this.spaces.reach(tx, userId, itemId);
    this.mustShare(access);
    const { rows } = await tx.query(`WITH RECURSIVE ${ABOVE} SELECT n.name, EXISTS (SELECT 1 FROM up WHERE trashed_at IS NOT NULL OR purged_at IS NOT NULL) AS gone FROM nodes n WHERE n.id = $1`, [itemId]);
    if (!rows[0] || rows[0]['gone']) notFound();
    return { spaceId: access.spaceId, name: String(rows[0]['name']) };
  }

  async create(auth: ActiveSession, body: unknown): Promise<CreatedShare> {
    const { userId } = auth;
    const input = CreateShareSchema.parse(body);
    // A link opens the files for people without an account, also after this session has ended
    if (input.kind === 'link') await this.security.mustBeRecent(auth);
    const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null;
    const passwordHash = input.kind === 'link' && input.password ? await hashPassword(input.password) : null;
    // 192 random bits: nobody finds one by trying
    const token = input.kind === 'link' ? crypto.randomBytes(24).toString('base64url') : null;
    const { id, tell } = await this.db.tx(async (tx) => {
      const { spaceId, name } = await this.hold(tx, userId, input.itemId);
      const to = await this.recipient(tx, userId, spaceId, input);
      if (input.kind === 'link') this.mustFollow(await this.policy(tx), { expiresAt, password: passwordHash !== null });
      // What has ended is in the way of nothing
      await tx.query('DELETE FROM shares WHERE node_id = $1 AND expires_at <= NOW()', [input.itemId]);
      if (input.kind === 'link' && input.replace) {
        const { rowCount } = await tx.query("DELETE FROM shares WHERE node_id = $1 AND kind = 'link'", [input.itemId]);
        if (rowCount) await this.audit.record(userId, 'share.ended', name, tx);
      }
      const count = await tx.query('SELECT COUNT(*) AS n FROM shares WHERE node_id = $1', [input.itemId]);
      if (Number(count.rows[0]!['n']) >= MOST_PER_ITEM) conflict('TOO_MANY_SHARES', `An item can be shared ${MOST_PER_ITEM} times. Use a workspace instead.`);
      const { rows } = await tx.query(
        `INSERT INTO shares (node_id, kind, user_id, space_id, rights, token_hash, password_hash, expires_at, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING RETURNING id`,
        [
          input.itemId,
          input.kind,
          input.kind === 'person' ? input.userId : null,
          input.kind === 'space' ? input.spaceId : null,
          input.kind === 'link' ? 'view' : input.rights,
          token && hashToken(token),
          passwordHash,
          expiresAt,
          userId
        ]
      );
      if (!rows[0]) conflict('ALREADY_SHARED', input.kind === 'link' ? 'There is a link for this already.' : `This is already shared with ${to}.`);
      await this.audit.record(userId, 'share.created', `${name}: ${to}${input.kind === 'link' ? '' : `, can ${input.rights}`}`, tx);
      const made = String(rows[0]['id']);
      return { id: made, tell: await this.notifications.shared(tx, made) };
    });
    tell();
    return { ...(await this.one(id)), token };
  }

  private async recipient(tx: Queryable, userId: string, itemSpace: string, input: CreateShare): Promise<string> {
    if (input.kind === 'link') return 'public link';
    if (input.kind === 'person') {
      if (input.userId === userId) conflict('YOURSELF', 'You have access already.');
      const { rows } = await tx.query('SELECT display_name FROM users WHERE id = $1 AND disabled_at IS NULL', [input.userId]);
      if (!rows[0]) notFound('This person does not exist.');
      const { rowCount } = await tx.query('SELECT 1 FROM memberships WHERE space_id = $1 AND user_id = $2', [itemSpace, input.userId]);
      if (rowCount) conflict('ALREADY_MEMBER', 'This person is in the workspace and has access already.');
      return String(rows[0]['display_name']);
    }
    const space = await this.spaces.enter(tx, userId, input.spaceId); // Only one's own workspaces
    if (space.kind === 'personal') notFound('This workspace does not exist.');
    if (space.spaceId === itemSpace) conflict('ALREADY_MEMBER', 'Everybody in this workspace has access already.');
    return space.name;
  }

  private async one(id: string): Promise<Share> {
    const [r] = await this.db.query(`SELECT ${COLUMNS} ${FROM} WHERE h.id = $1`, [id]);
    return r ? toShare(r) : notFound(GONE);
  }

  private async find(q: Queryable | Database, id: string): Promise<Row> {
    const res: unknown = UUID.test(id) ? await (q as Queryable).query('SELECT h.*, n.name, n.space_id AS item_space FROM shares h JOIN nodes n ON n.id = h.node_id WHERE h.id = $1', [id]) : [];
    const [r] = Array.isArray(res) ? (res as Row[]) : (res as { rows: Row[] }).rows;
    return r ?? notFound(GONE);
  }

  /** Strangers get the same answer as for a share that does not exist. */
  private async holdShare(tx: Queryable, userId: string, id: string): Promise<Row> {
    const found = await this.find(tx, id);
    await this.hold(tx, userId, String(found['node_id'])).catch(() => notFound(GONE));
    return this.find(tx, id);
  }

  async update(auth: ActiveSession, id: string, body: unknown): Promise<Share> {
    const { userId } = auth;
    const change = UpdateShareSchema.parse(body);
    const passwordHash = change.password ? await hashPassword(change.password) : null;
    const done = await this.db.tx(async (tx) => {
      const share = await this.holdShare(tx, userId, id);
      const link = share['kind'] === 'link';
      if (link ? change.rights !== undefined : change.password !== undefined) fail(HttpStatus.BAD_REQUEST, 'VALIDATION_ERROR', 'This does not fit this kind of share.');
      const next = {
        rights: change.rights ?? share['rights'],
        expiresAt: change.expiresAt === undefined ? (share['expires_at'] as Date | null) : change.expiresAt ? new Date(change.expiresAt) : null,
        password: change.password === undefined ? share['password_hash'] : passwordHash
      };
      const end = share['expires_at'] as Date | null;
      const wider = next.password !== share['password_hash'] || (end !== null && (!next.expiresAt || next.expiresAt > end));
      if (link && wider && !(auth.kind === 'web' && auth.recent)) return false;
      if (link) this.mustFollow(await this.policy(tx), { expiresAt: next.expiresAt, password: next.password !== null });
      await tx.query('UPDATE shares SET rights = $2, expires_at = $3, password_hash = $4 WHERE id = $1', [id, next.rights, next.expiresAt, next.password]);
      if (change.rights === 'view') await this.spaces.dropGuestUploads(tx, String(share['item_space']));
      const what = [change.rights && `can ${change.rights}`, change.expiresAt !== undefined && 'end date', change.password !== undefined && 'password'].filter(Boolean).join(', ');
      await this.audit.record(userId, 'share.changed', `${String(share['name'])}: ${what}`, tx);
      return true;
    });
    // Asked only now: strangers get no other answer, and no change waits for it
    if (!done) await this.security.mustBeRecent(auth);
    return this.one(id);
  }

  /** By those who may share the item, or by the person it was shared with. Takes effect at once. */
  async end(userId: string, id: string): Promise<void> {
    await this.db.tx(async (tx) => {
      let share = await this.find(tx, id);
      if (share['user_id'] !== userId) {
        // Also for something in the trash
        const access = await this.spaces.reach(tx, userId, String(share['node_id'])).catch(() => notFound(GONE));
        if (access.share || access.role === 'member') notFound(GONE);
        await tx.query('SELECT 1 FROM spaces WHERE id = $1 FOR UPDATE', [access.spaceId]);
        const again = await this.spaces.reach(tx, userId, String(share['node_id'])).catch(() => notFound(GONE));
        if (again.share || again.role === 'member') notFound(GONE);
        share = await this.find(tx, id);
      }
      await tx.query('DELETE FROM shares WHERE id = $1', [id]);
      await this.spaces.dropGuestUploads(tx, String(share['item_space']));
      await this.audit.record(userId, share['user_id'] === userId ? 'share.left' : 'share.ended', String(share['name']), tx);
    });
  }
}
