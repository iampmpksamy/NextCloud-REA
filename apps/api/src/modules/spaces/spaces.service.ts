import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  AddMemberSchema,
  AdminUpdateWorkspaceSchema,
  ChangeMemberSchema,
  CreateWorkspaceSchema,
  UpdateWorkspaceSchema,
  UsernameSchema,
  type AdminWorkspace,
  type Space,
  type SpaceKind,
  type SpaceRole,
  type UserRole,
  type Workspace,
  type ShareRights
} from '@dainas/shared-types';
import { conflict, fail, notFound } from '../../common/errors';
import { Database, type Queryable } from '../../database/database.service';
import { type ActiveSession, SessionsService } from '../auth/sessions.service';
import { MailService } from '../mail/mail.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditService } from '../system/audit.service';

type Row = Record<string, unknown>;
export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const GONE = 'This workspace does not exist, or you are no member of it.';
/** Members start small, so that a workspace is no way around their own limit. Administrators can raise it. */
const MEMBER_QUOTA_BYTES = 1000 ** 3;
const MEMBER_MAX_CREATED = 3;

/** A query part: item $1 and everything above it. */
export const ABOVE = `up AS (SELECT id, parent_id, space_id, trashed_at, purged_at, 0 AS depth FROM nodes WHERE id = $1
  UNION ALL SELECT p.id, p.parent_id, p.space_id, p.trashed_at, p.purged_at, up.depth + 1 FROM nodes p JOIN up ON p.id = up.parent_id)`;
/** What somebody shared who may no longer share here. */
async function endSharesBy(tx: Queryable, spaceId: string, userId: string): Promise<void> {
  await tx.query('DELETE FROM shares h USING nodes n WHERE n.id = h.node_id AND n.space_id = $1 AND h.created_by = $2', [spaceId, userId]);
}

/** Bytes of all versions in the space `s`, trash included. Whoever adds, moves or removes versions calls `addUsed`. */
export const USED_BY_SPACE = 's.used_bytes';
export async function addUsed(tx: Queryable, spaceId: string, bytes: number): Promise<void> {
  await tx.query('UPDATE spaces SET used_bytes = used_bytes + $2 WHERE id = $1', [spaceId, bytes]);
}

export interface Access {
  spaceId: string;
  kind: SpaceKind;
  name: string;
  role: SpaceRole;
  /** Not a member: only what lies in this shared item. */
  share: { id: string; rootId: string; rights: ShareRights; by: string; /** The workspace it was shared with. */ through: string | null } | null;
}

/** Held until the end of the transaction. */
export type Locked = Access & { revision: string; /** Who changes something. */ userId: string };

const number = (value: unknown) => (value === null ? null : Number(value));

/** Runs on the pool or in an open transaction. */
export async function rowsOf(q: Queryable | Database, sql: string, params: unknown[] = []): Promise<Row[]> {
  const res: unknown = await (q as Queryable).query(sql, params);
  return Array.isArray(res) ? (res as Row[]) : (res as { rows: Row[] }).rows;
}

/** Decides who may enter which space. Nothing else gives access to files. */
@Injectable()
export class SpacesService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService
  ) {}

  // ── Access ──
  // Whoever is disabled has none. Asked here too, for a request that waited for a lock meanwhile.

  /** Null means the personal space. Somebody else's space answers like one that does not exist. */
  async enter(q: Queryable | Database, userId: string, spaceId: string | null): Promise<Access> {
    if (spaceId !== null && !UUID.test(spaceId)) notFound(GONE);
    const [r] = await rowsOf(
      q,
      `SELECT s.id, s.kind, s.name, m.role FROM memberships m JOIN spaces s ON s.id = m.space_id JOIN users me ON me.id = m.user_id AND me.disabled_at IS NULL
       WHERE m.user_id = $1 AND ${spaceId === null ? 's.person_id = $1' : 's.id = $2'}`,
      spaceId === null ? [userId] : [userId, spaceId]
    );
    if (!r) notFound(GONE);
    return { spaceId: String(r['id']), kind: r['kind'] as SpaceKind, name: String(r['name']), role: r['role'] as SpaceRole, share: null };
  }

  /**
   * The way to one file or folder: as a member of its space, or because it, or a folder above it, was
   * shared. The better right counts. Whatever lies in the trash is not reached through a share.
   */
  async reach(q: Queryable | Database, userId: string, nodeId: string): Promise<Access> {
    if (!UUID.test(nodeId)) notFound();
    const [member] = await rowsOf(q, 'SELECT n.space_id FROM nodes n JOIN memberships m ON m.space_id = n.space_id AND m.user_id = $2 WHERE n.id = $1', [nodeId, userId]);
    if (member) return this.enter(q, userId, String(member['space_id']));
    const [r] = await rowsOf(
      q,
      `WITH RECURSIVE ${ABOVE}
       SELECT h.id, h.node_id, h.rights, h.space_id AS through, s.id AS space_id, s.kind, s.name, u.display_name
       FROM up JOIN shares h ON h.node_id = up.id AND h.kind <> 'link' JOIN spaces s ON s.id = up.space_id JOIN users u ON u.id = h.created_by JOIN users me ON me.id = $2 AND me.disabled_at IS NULL
       WHERE (h.user_id = $2 OR EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = h.space_id AND m.user_id = $2))
         AND (h.expires_at IS NULL OR h.expires_at > NOW()) AND NOT EXISTS (SELECT 1 FROM up WHERE trashed_at IS NOT NULL OR purged_at IS NOT NULL)
       ORDER BY h.rights = 'edit' DESC, up.depth DESC, h.created_at LIMIT 1`,
      [nodeId, userId]
    );
    if (!r) notFound();
    return {
      spaceId: String(r['space_id']),
      kind: r['kind'] as SpaceKind,
      name: String(r['name']),
      role: 'member',
      share: { id: String(r['id']), rootId: String(r['node_id']), rights: r['rights'] as ShareRights, by: String(r['display_name']), through: (r['through'] as string | null) ?? null }
    };
  }

  /** As `lock`, for a change at one item. Ending a share takes the same lock, so nothing can be finished afterwards. */
  async lockAt(tx: Queryable, userId: string, nodeId: string): Promise<Locked> {
    const { spaceId } = await this.reach(tx, userId, nodeId);
    const { rows } = await tx.query('UPDATE spaces SET revision = revision + 1 WHERE id = $1 RETURNING revision', [spaceId]);
    if (!rows[0]) notFound();
    const access = await this.reach(tx, userId, nodeId);
    if (access.spaceId !== spaceId) notFound(); // Moved to another space at this moment
    this.mustEdit(access);
    if (access.share?.through) {
      // Leaving that workspace takes another lock. It waits for this change, or this change notices it.
      const { rowCount } = await tx.query('SELECT 1 FROM memberships WHERE space_id = $1 AND user_id = $2 FOR SHARE', [access.share.through, userId]);
      if (!rowCount) notFound();
    }
    return { ...access, revision: String(rows[0]['revision']), userId };
  }

  /** Begun by people who are no members, and may not write there any more. They would take up the owner's storage. */
  async dropGuestUploads(tx: Queryable, spaceId: string | null): Promise<void> {
    const { rows } = await tx.query(
      `SELECT u.id, u.user_id, COALESCE(u.node_id, u.parent_id) AS at, u.space_id FROM uploads u WHERE u.result IS NULL AND ($1::uuid IS NULL OR u.space_id = $1)
         AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.space_id = u.space_id AND m.user_id = u.user_id)`,
      [spaceId]
    );
    for (const r of rows as Row[]) {
      const access = r['at'] ? await this.reach(tx, String(r['user_id']), String(r['at'])).catch((err: unknown) => {
        if (err instanceof HttpException && err.getStatus() === 404) return null;
        throw err;
      }) : null;
      if (access?.spaceId === r['space_id'] && access?.share?.rights !== 'view') continue;
      await tx.query('DELETE FROM uploads WHERE id = $1 AND result IS NULL', [r['id']]);
    }
  }

  mustEdit(access: Access): void {
    if (access.share?.rights === 'view') fail(HttpStatus.FORBIDDEN, 'VIEW_ONLY', 'This was shared with you for viewing only.');
  }

  /** The space of a file or folder, also of one in the trash. */
  async ofNode(userId: string, nodeId: string): Promise<string> {
    const [r] = UUID.test(nodeId)
      ? await this.db.query(
          `SELECT n.space_id FROM nodes n JOIN memberships m ON m.space_id = n.space_id AND m.user_id = $2 WHERE n.id = $1`,
          [nodeId, userId]
        )
      : [];
    return r ? String(r['space_id']) : notFound();
  }

  /** Deleting for good and taking files away cannot be undone by the others. */
  mustManage(access: Access): void {
    if (access.role === 'member') fail(HttpStatus.FORBIDDEN, 'MANAGERS_ONLY', 'Only owners and managers of this workspace can do this.');
  }

  /**
   * Locks the space and counts the change. Changes in one space therefore happen one after the
   * other, revisions have no gaps, and a sync client can never miss one that was committed late.
   * Membership changes take the same lock: whoever is removed cannot finish anything afterwards.
   */
  async lock(tx: Queryable, userId: string, spaceId: string): Promise<Locked> {
    const { rows } = await tx.query('UPDATE spaces SET revision = revision + 1 WHERE id = $1 RETURNING revision', [spaceId]);
    if (!rows[0]) notFound(GONE);
    return { ...(await this.enter(tx, userId, spaceId)), revision: String(rows[0]['revision']), userId };
  }

  async createPersonal(tx: Queryable, userId: string, quotaBytes: number | null): Promise<void> {
    const { rows } = await tx.query(
      `INSERT INTO spaces (kind, name, person_id, quota_bytes) VALUES ('personal', 'Files', $1, $2) RETURNING id`,
      [userId, quotaBytes]
    );
    await tx.query(`INSERT INTO memberships (space_id, user_id, role) VALUES ($1, $2, 'owner')`, [rows[0]!['id'], userId]);
    await tx.query(`INSERT INTO collections (space_id, kind, name) VALUES ($1, 'calendar', 'Personal'), ($1, 'contacts', 'Contacts')`, [rows[0]!['id']]);
  }

  // ── Workspaces ──

  /** The personal space first. */
  async list(userId: string): Promise<Space[]> {
    const rows = await this.db.query(
      `SELECT s.*, m.role, ${USED_BY_SPACE} AS used FROM memberships m JOIN spaces s ON s.id = m.space_id
       WHERE m.user_id = $1 ORDER BY s.kind <> 'personal', LOWER(s.name), s.id`,
      [userId]
    );
    return rows.map((r) => this.toSpace(r));
  }

  private toSpace(r: Row): Space {
    return {
      id: String(r['id']),
      kind: r['kind'] as SpaceKind,
      name: String(r['name']),
      role: r['role'] as SpaceRole,
      quotaBytes: number(r['quota_bytes']),
      usedBytes: Number(r['used'])
    };
  }

  private async enterWorkspace(q: Queryable | Database, userId: string, id: string): Promise<Access> {
    const access = await this.enter(q, userId, id);
    if (access.kind === 'personal') notFound(GONE);
    return access;
  }

  async get(userId: string, id: string): Promise<Workspace> {
    const { spaceId, role } = await this.enterWorkspace(this.db, userId, id);
    const [r] = await this.db.query(`SELECT s.*, ${USED_BY_SPACE} AS used FROM spaces s WHERE s.id = $1`, [spaceId]);
    const members = await this.db.query(
      `SELECT u.id, u.username, u.display_name, u.disabled_at, m.role, m.since FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.space_id = $1 ORDER BY ARRAY_POSITION(ARRAY['owner', 'manager', 'member'], m.role), LOWER(u.display_name)`,
      [spaceId]
    );
    return {
      ...this.toSpace({ ...(r ?? notFound(GONE)), role }),
      members: members.map((m) => ({
        userId: String(m['id']),
        username: String(m['username']),
        displayName: String(m['display_name']),
        role: m['role'] as SpaceRole,
        disabled: m['disabled_at'] !== null,
        since: (m['since'] as Date).toISOString()
      }))
    };
  }

  async create(userId: string, serverRole: UserRole, body: unknown): Promise<Workspace> {
    const { name, kind } = CreateWorkspaceSchema.parse(body);
    const id = await this.db.tx(async (tx) => {
      const person = await tx.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
      if (!person.rowCount) fail(HttpStatus.UNAUTHORIZED, 'SESSION_REQUIRED', 'Sign in to continue.');
      if (serverRole !== 'admin') {
        const { rows } = await tx.query(
          // Counted by who made them: giving one away does not allow another.
          `SELECT COUNT(*) AS n FROM spaces WHERE created_by = $1`,
          [userId]
        );
        if (Number(rows[0]!['n']) >= MEMBER_MAX_CREATED) {
          conflict('TOO_MANY_WORKSPACES', `You have already created ${MEMBER_MAX_CREATED} workspaces. An administrator can create more.`);
        }
      }
      const { rows } = await tx.query('INSERT INTO spaces (kind, name, quota_bytes, created_by) VALUES ($1, $2, $3, $4) RETURNING id', [
        kind,
        name,
        serverRole === 'admin' ? null : MEMBER_QUOTA_BYTES,
        userId
      ]);
      const spaceId = String(rows[0]!['id']);
      await tx.query(`INSERT INTO memberships (space_id, user_id, role) VALUES ($1, $2, 'owner')`, [spaceId, userId]);
      await this.audit.record(userId, 'workspace.created', name, tx);
      return spaceId;
    });
    return this.get(userId, id);
  }

  async rename(userId: string, id: string, body: unknown): Promise<Workspace> {
    const { name } = UpdateWorkspaceSchema.parse(body);
    await this.db.tx(async (tx) => {
      await this.hold(tx, id);
      const access = await this.enterWorkspace(tx, userId, id);
      this.mustOwn(access);
      await tx.query('UPDATE spaces SET name = $2 WHERE id = $1', [id, name]);
      await this.audit.record(userId, 'workspace.changed', `${access.name}: renamed to ${name}`, tx);
    });
    return this.get(userId, id);
  }

  private mustOwn(access: Access): void {
    if (access.role !== 'owner') fail(HttpStatus.FORBIDDEN, 'OWNERS_ONLY', 'Only owners of this workspace can do this.');
  }

  async addMember(userId: string, id: string, body: unknown): Promise<Workspace> {
    const input = AddMemberSchema.parse(body);
    let tell = (): void => undefined;
    await this.changeMembers(userId, id, async (tx, access) => {
      this.mustManage(access);
      if (input.role !== 'member') this.mustOwn(access);
      const person = await this.findPerson(tx, input.username);
      const { rowCount } = await tx.query(
        'INSERT INTO memberships (space_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
        [id, person, input.role]
      );
      if (!rowCount) conflict('ALREADY_MEMBER', 'This person is already in the workspace.');
      await this.audit.record(userId, 'workspace.member_added', `${access.name}: ${input.username}, ${input.role}`, tx);
      tell = await this.notifications.joined(tx, person, id, userId);
    });
    tell();
    return this.get(userId, id);
  }

  private async findPerson(tx: Queryable, username: string): Promise<string> {
    const { rows } = UsernameSchema.safeParse(username).success
      ? await tx.query('SELECT id FROM users WHERE LOWER(username) = LOWER($1) AND disabled_at IS NULL', [username])
      : { rows: [] };
    return rows[0] ? String(rows[0]['id']) : notFound('Nobody on this server has this username.');
  }

  async changeMember(userId: string, id: string, memberId: string, body: unknown): Promise<Workspace> {
    const { role } = ChangeMemberSchema.parse(body);
    await this.changeMembers(userId, id, async (tx, access) => {
      this.mustOwn(access);
      const { username } = await this.findMember(tx, id, memberId);
      await tx.query('UPDATE memberships SET role = $3 WHERE space_id = $1 AND user_id = $2', [id, memberId, role]);
      if (role === 'member') await endSharesBy(tx, id, memberId);
      await this.audit.record(userId, 'workspace.member_changed', `${access.name}: ${username}, ${role}`, tx);
    });
    return this.get(userId, id);
  }

  /** Removes somebody, or oneself. The files stay. */
  async removeMember(userId: string, id: string, memberId: string): Promise<void> {
    await this.changeMembers(userId, id, async (tx, access) => {
      const person = await this.findMember(tx, id, memberId);
      if (memberId !== userId) {
        this.mustManage(access);
        if (person.role !== 'member') this.mustOwn(access);
      }
      await tx.query('DELETE FROM memberships WHERE space_id = $1 AND user_id = $2', [id, memberId]);
      await tx.query('DELETE FROM uploads WHERE space_id = $1 AND user_id = $2', [id, memberId]);
      await endSharesBy(tx, id, memberId);
      // Otherwise somebody who was removed would still be inside through an older share
      await tx.query('DELETE FROM shares h USING nodes n WHERE n.id = h.node_id AND n.space_id = $1 AND h.user_id = $2', [id, memberId]);
      const action = memberId === userId ? 'workspace.left' : 'workspace.member_removed';
      await this.audit.record(userId, action, `${access.name}: ${person.username}`, tx);
    });
  }

  private async findMember(tx: Queryable, id: string, memberId: string): Promise<{ role: SpaceRole; username: string }> {
    const { rows } = UUID.test(memberId)
      ? await tx.query(
          'SELECT m.role, u.username FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.space_id = $1 AND m.user_id = $2',
          [id, memberId]
        )
      : { rows: [] };
    return (rows[0] as { role: SpaceRole; username: string } | undefined) ?? notFound('This person is not in the workspace.');
  }

  private async hold(tx: Queryable, id: string): Promise<void> {
    if (UUID.test(id)) await tx.query('SELECT 1 FROM spaces WHERE id = $1 FOR UPDATE', [id]);
  }

  /** Under the lock of the space, so that two owners cannot remove each other at the same moment. */
  private changeMembers(userId: string, id: string, work: (tx: Queryable, access: Access) => Promise<void>): Promise<void> {
    return this.db.tx(async (tx) => {
      await this.hold(tx, id);
      const access = await this.enterWorkspace(tx, userId, id);
      const owners = async () => {
        const { rows } = await tx.query(
          `SELECT COUNT(*) AS n FROM memberships m JOIN users u ON u.id = m.user_id
           WHERE m.space_id = $1 AND m.role = 'owner' AND u.disabled_at IS NULL`,
          [id]
        );
        return Number(rows[0]!['n']);
      };
      const before = await owners();
      await work(tx, access);
      // If nobody could manage it before, members may still leave.
      if (before > 0 && (await owners()) === 0) conflict('LAST_OWNER', 'A workspace needs an owner. Name another one first.');
    });
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.db.tx(async (tx) => {
      await this.hold(tx, id);
      const access = await this.enterWorkspace(tx, userId, id);
      this.mustOwn(access);
      const { rowCount } = await tx.query('SELECT 1 FROM nodes WHERE space_id = $1 AND purged_at IS NULL LIMIT 1', [id]);
      if (rowCount) conflict('WORKSPACE_NOT_EMPTY', 'Delete the files first, and empty the trash of this workspace.');
      await tx.query(
        `INSERT INTO deleted_workspaces (space_id, owners) SELECT $1, ARRAY(SELECT user_id FROM memberships WHERE space_id = $1 AND role = 'owner')
         ON CONFLICT (space_id) DO UPDATE SET owners = EXCLUDED.owners, deleted_at = NOW()`,
        [id]
      );
      await tx.query('DELETE FROM nodes WHERE space_id = $1', [id]); // Only traces of deleted items are left
      await tx.query('DELETE FROM spaces WHERE id = $1', [id]);
      await this.audit.record(userId, 'workspace.deleted', access.name, tx);
    });
  }

  // ── Removing a person ──

  /** Holds all spaces of a person, and refuses if a workspace would be left without an owner. */
  async releasePerson(tx: Queryable, userId: string): Promise<void> {
    await tx.query(
      `SELECT 1 FROM spaces WHERE id IN (SELECT space_id FROM memberships WHERE user_id = $1) ORDER BY id FOR UPDATE`,
      [userId]
    );
    const { rows } = await tx.query(
      `SELECT s.name FROM memberships m JOIN spaces s ON s.id = m.space_id
       WHERE m.user_id = $1 AND m.role = 'owner' AND s.kind <> 'personal' AND NOT EXISTS (
         SELECT 1 FROM memberships o JOIN users u ON u.id = o.user_id
         WHERE o.space_id = s.id AND o.user_id <> $1 AND o.role = 'owner' AND u.disabled_at IS NULL)
       ORDER BY LOWER(s.name)`,
      [userId]
    );
    if (rows.length) {
      const names = rows.map((r) => String(r['name']));
      conflict('LAST_OWNER', `Name another owner first for: ${names.join(', ')}.`, { workspaces: names });
    }
  }

  /** The personal space becomes a workspace of somebody else. Files, versions and trash stay as they are. */
  async givePersonal(tx: Queryable, userId: string, displayName: string, to: string, by: string, quotaBytes?: number | null): Promise<() => void> {
    const receiver = await this.findPerson(tx, to);
    if (receiver === userId) conflict('SAME_PERSON', 'Choose somebody else.');
    const { rows } = await tx.query(
      `UPDATE spaces SET kind = 'business', person_id = NULL, name = $2 WHERE person_id = $1 RETURNING id`,
      [userId, `Files of ${displayName}`.slice(0, 100)]
    );
    if (quotaBytes !== undefined) await tx.query('UPDATE spaces SET quota_bytes = $2 WHERE id = $1', [rows[0]!['id'], quotaBytes]);
    await tx.query('DELETE FROM tags WHERE space_id = $1', [rows[0]!['id']]); // Private until now
    await tx.query('DELETE FROM collections WHERE space_id = $1', [rows[0]!['id']]); // Files were asked for, not who somebody met and knows
    await tx.query('DELETE FROM boards WHERE space_id = $1', [rows[0]!['id']]);
    await tx.query('DELETE FROM uploads WHERE space_id = $1', [rows[0]!['id']]);
    await tx.query('DELETE FROM memberships WHERE space_id = $1', [rows[0]!['id']]);
    await tx.query(`INSERT INTO memberships (space_id, user_id, role) VALUES ($1, $2, 'owner')`, [rows[0]!['id'], receiver]);
    return this.notifications.joined(tx, receiver, String(rows[0]!['id']), by);
  }

  /** The content on disk goes with the next housekeeping, once nothing else refers to it. */
  async deletePersonal(tx: Queryable, userId: string): Promise<void> {
    const { rows } = await tx.query('SELECT id FROM spaces WHERE person_id = $1', [userId]);
    const id = rows[0]!['id'];
    await tx.query('DELETE FROM versions WHERE node_id IN (SELECT id FROM nodes WHERE space_id = $1)', [id]);
    await tx.query('DELETE FROM nodes WHERE space_id = $1', [id]);
    await tx.query('DELETE FROM spaces WHERE id = $1', [id]);
  }

  // ── Administration: sees names and sizes, never files ──

  async listAll(): Promise<AdminWorkspace[]> {
    const rows = await this.db.query(
      `SELECT s.*, ${USED_BY_SPACE} AS used, (SELECT COUNT(*) FROM memberships m WHERE m.space_id = s.id) AS members,
         ARRAY(SELECT u.display_name FROM memberships m JOIN users u ON u.id = m.user_id
               WHERE m.space_id = s.id AND m.role = 'owner' AND u.disabled_at IS NULL ORDER BY LOWER(u.display_name)) AS owners
       FROM spaces s WHERE s.kind <> 'personal' ORDER BY LOWER(s.name), s.id`
    );
    return rows.map((r) => ({
      id: String(r['id']),
      kind: r['kind'] as SpaceKind,
      name: String(r['name']),
      quotaBytes: number(r['quota_bytes']),
      usedBytes: Number(r['used']),
      members: Number(r['members']),
      owners: r['owners'] as string[]
    }));
  }

  /** Naming an owner gives that person all files of the workspace. It is written to the audit log. */
  async adminUpdate(admin: ActiveSession, id: string, body: unknown): Promise<void> {
    const adminId = admin.userId;
    const change = AdminUpdateWorkspaceSchema.parse(body);
    const told = await this.db.tx(async (tx) => {
      let owners: string[] = [];
      let tell = (): void => undefined;
      await this.sessions.holdAdmin(tx, admin);
      const { rows } = UUID.test(id)
        ? await tx.query(`SELECT name FROM spaces WHERE id = $1 AND kind <> 'personal' FOR UPDATE`, [id])
        : { rows: [] };
      if (!rows[0]) notFound('This workspace does not exist.');
      if (change.quotaBytes !== undefined) await tx.query('UPDATE spaces SET quota_bytes = $2 WHERE id = $1', [id, change.quotaBytes]);
      if (change.owner !== undefined) {
        const before = await tx.query(`SELECT user_id FROM memberships WHERE space_id = $1 AND role = 'owner'`, [id]);
        owners = before.rows.map((r) => String(r['user_id']));
        const person = await this.findPerson(tx, change.owner);
        const was = await tx.query('SELECT 1 FROM memberships WHERE space_id = $1 AND user_id = $2', [id, person]);
        await tx.query(
          `INSERT INTO memberships (space_id, user_id, role) VALUES ($1, $2, 'owner')
           ON CONFLICT (space_id, user_id) DO UPDATE SET role = 'owner'`,
          [id, person]
        );
        if (!was.rowCount) tell = await this.notifications.joined(tx, person, id, adminId);
      }
      const name = String(rows[0]['name']);
      if (change.quotaBytes !== undefined) await this.audit.record(adminId, 'workspace.changed', `${name}: storage limit`, tx);
      if (change.owner !== undefined) await this.audit.record(adminId, 'workspace.owner_named', `${name}: ${change.owner}`, tx);
      return { name, owners, tell };
    });
    told.tell();
    for (const owner of told.owners) {
      this.mail.tell(owner, 'New owner of a workspace', `An administrator made "${change.owner}" an owner of "${told.name}". Owners see all its files.`);
    }
  }
}
