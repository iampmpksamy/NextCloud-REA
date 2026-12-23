import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  CreateUserSchema,
  UpdateUserSchema,
  UsernameSchema,
  type AdminUser,
  type UserPreferences,
  type UserSummary
} from '@dainas/shared-types';
import { hashPassword, verifyPassword } from '../../common/crypto.util';
import { conflict, fail, notFound } from '../../common/errors';
import { Database, type Queryable } from '../../database/database.service';
import { SessionsService } from '../auth/sessions.service';
import { AuditService } from '../system/audit.service';

type Row = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const USED = `(SELECT COALESCE(SUM(v.size), 0) FROM versions v JOIN nodes n ON n.id = v.node_id WHERE n.owner_id = u.id)`;

function toSummary(r: Row): UserSummary {
  return {
    id: String(r['id']),
    username: String(r['username']),
    displayName: String(r['display_name']),
    role: r['role'] as UserSummary['role'],
    quotaBytes: r['quota_bytes'] === null ? null : Number(r['quota_bytes']),
    usedBytes: Number(r['used'])
  };
}

@Injectable()
export class UsersService {
  /** Compared when the name is unknown, so that the answer takes equally long. */
  private readonly decoy = hashPassword('no such person');

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  async summary(userId: string): Promise<UserSummary> {
    const [r] = await this.db.query(`SELECT u.*, ${USED} AS used FROM users u WHERE u.id = $1`, [userId]);
    return r ? toSummary(r) : notFound('This person does not exist.');
  }

  /** The person, if name and password are right and the account is enabled. */
  async checkPassword(username: string, password: string): Promise<{ id: string; passwordHash: string } | undefined> {
    // Nobody can have another name, and other letters may turn into plain ones in lower case.
    const [r] = UsernameSchema.safeParse(username).success
      ? await this.db.query('SELECT id, password_hash, disabled_at FROM users WHERE LOWER(username) = LOWER($1)', [username])
      : [];
    const stored = r ? String(r['password_hash']) : await this.decoy;
    const ok = await verifyPassword(password, stored);
    return r && ok && !r['disabled_at'] ? { id: String(r['id']), passwordHash: stored } : undefined;
  }

  async exists(q: Queryable | Database = this.db): Promise<boolean> {
    const res: unknown = await (q as Queryable).query('SELECT 1 FROM users LIMIT 1');
    return (Array.isArray(res) ? res : (res as { rows: unknown[] }).rows).length > 0;
  }

  async insert(
    q: Queryable | Database,
    user: { username: string; displayName: string; passwordHash: string; role: string; quotaBytes: number | null }
  ): Promise<string> {
    try {
      const res: unknown = await (q as Queryable).query(
        `INSERT INTO users (username, display_name, password_hash, role, quota_bytes) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [user.username, user.displayName, user.passwordHash, user.role, user.quotaBytes]
      );
      return String((Array.isArray(res) ? (res as Row[]) : (res as { rows: Row[] }).rows)[0]!['id']);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') conflict('USERNAME_TAKEN', 'This username is already in use.');
      throw err;
    }
  }

  async changePassword(userId: string, current: string, next: string, keepSession: string): Promise<void> {
    const { username } = await this.summary(userId);
    const wrong = () => fail(HttpStatus.FORBIDDEN, 'WRONG_PASSWORD', 'The current password is not right.');
    const person = (await this.checkPassword(username, current)) ?? wrong();
    const hash = await hashPassword(next);
    await this.db.tx(async (tx) => {
      const { rowCount } = await tx.query('UPDATE users SET password_hash = $2 WHERE id = $1 AND password_hash = $3', [
        userId,
        hash,
        person.passwordHash
      ]);
      if (!rowCount) wrong(); // Changed by somebody else a moment ago
      await this.sessions.endOthers(tx, userId, keepSession);
    });
    await this.audit.record(userId, 'account.password_changed');
  }

  async preferences(userId: string): Promise<UserPreferences> {
    const [r] = await this.db.query('SELECT theme, density FROM preferences WHERE user_id = $1', [userId]);
    return (r as UserPreferences | undefined) ?? { theme: 'system', density: 'comfortable' };
  }

  async savePreferences(userId: string, p: UserPreferences): Promise<UserPreferences> {
    await this.db.query(
      `INSERT INTO preferences (user_id, theme, density) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET theme = EXCLUDED.theme, density = EXCLUDED.density`,
      [userId, p.theme, p.density]
    );
    return p;
  }

  // ── Administration ──

  async list(): Promise<AdminUser[]> {
    const rows = await this.db.query(
      `SELECT u.*, ${USED} AS used, (SELECT MAX(last_seen_at) FROM sessions s WHERE s.user_id = u.id) AS seen
       FROM users u ORDER BY LOWER(u.username)`
    );
    return rows.map((r) => ({
      ...toSummary(r),
      disabled: r['disabled_at'] !== null,
      createdAt: (r['created_at'] as Date).toISOString(),
      lastSeenAt: r['seen'] ? (r['seen'] as Date).toISOString() : null
    }));
  }

  async create(adminId: string, body: unknown): Promise<UserSummary> {
    const { password, ...user } = CreateUserSchema.parse(body);
    const id = await this.insert(this.db, { ...user, passwordHash: await hashPassword(password) });
    await this.audit.record(adminId, 'user.created', user.username);
    return this.summary(id);
  }

  async update(adminId: string, id: string, body: unknown): Promise<UserSummary> {
    const change = UpdateUserSchema.parse(body);
    if (!UUID.test(id)) notFound('This person does not exist.');
    const passwordHash = change.password === undefined ? null : await hashPassword(change.password);
    const username = await this.db.tx(async (tx) => {
      // All administrators are locked, so two of them cannot remove each other at the same moment.
      const admins = await tx.query(`SELECT id FROM users WHERE role = 'admin' AND disabled_at IS NULL ORDER BY id FOR UPDATE`);
      const { rows } = await tx.query('SELECT * FROM users WHERE id = $1 FOR UPDATE', [id]);
      const user = (rows[0] as Row | undefined) ?? notFound('This person does not exist.');
      const losesAdmin = change.role === 'member' || change.disabled === true;
      if (losesAdmin && admins.rows.length === 1 && admins.rows[0]!['id'] === id) {
        conflict('LAST_ADMIN', 'This is the only administrator. Name another one first.');
      }
      await tx.query(
        `UPDATE users SET display_name = COALESCE($2, display_name), role = COALESCE($3, role),
           quota_bytes = CASE WHEN $4 THEN $5::bigint ELSE quota_bytes END,
           disabled_at = CASE WHEN $6::boolean IS NULL THEN disabled_at WHEN $6 THEN COALESCE(disabled_at, NOW()) END,
           password_hash = COALESCE($7, password_hash)
         WHERE id = $1`,
        [
          id,
          change.displayName ?? null,
          change.role ?? null,
          change.quotaBytes !== undefined,
          change.quotaBytes ?? null,
          change.disabled ?? null,
          passwordHash
        ]
      );
      if (change.disabled || passwordHash) await this.sessions.endOthers(tx, id, null);
      return String(user['username']);
    });
    // Names of the changed fields only, never a password.
    await this.audit.record(adminId, 'user.changed', `${username}: ${Object.keys(change).join(', ')}`);
    return this.summary(id);
  }
}
