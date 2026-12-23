import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  ChangePasswordSchema,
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
import { type ActiveSession, SessionsService } from '../auth/sessions.service';
import { MailService } from '../mail/mail.service';
import { SpacesService, USED_BY_SPACE } from '../spaces/spaces.service';
import { AuditService } from '../system/audit.service';

type Row = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** A person with the limit of the personal space. */
const PERSON = `SELECT u.*, s.quota_bytes, ${USED_BY_SPACE} AS used`;
const FROM_PERSON = 'FROM users u JOIN spaces s ON s.person_id = u.id';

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
    @Inject(SpacesService) private readonly spaces: SpacesService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  async summary(userId: string): Promise<UserSummary> {
    const [r] = await this.db.query(`${PERSON} ${FROM_PERSON} WHERE u.id = $1`, [userId]);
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

  /** The person and the space for their files. */
  async insert(
    tx: Queryable,
    user: { username: string; displayName: string; passwordHash: string; role: string; quotaBytes: number | null }
  ): Promise<string> {
    try {
      const { rows } = await tx.query(
        'INSERT INTO users (username, display_name, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id',
        [user.username, user.displayName, user.passwordHash, user.role]
      );
      const id = String(rows[0]!['id']);
      await this.spaces.createPersonal(tx, id, user.quotaBytes);
      return id;
    } catch (err) {
      if ((err as { code?: string }).code === '23505') conflict('USERNAME_TAKEN', 'This username is already in use.');
      throw err;
    }
  }

  async changePassword(session: ActiveSession, body: unknown): Promise<void> {
    const { current, next, removePasskeys, removeEmail } = ChangePasswordSchema.parse(body);
    const { userId, username } = session;
    const wrong = () => fail(HttpStatus.FORBIDDEN, 'WRONG_PASSWORD', 'The current password is not right.');
    const person = (await this.checkPassword(username, current)) ?? wrong();
    const hash = await hashPassword(next);
    const email = await this.db.tx(async (tx) => {
      await this.sessions.hold(tx, session);
      const { rows } = await tx.query('SELECT email FROM users WHERE id = $1', [userId]);
      const { rowCount } = await tx.query('UPDATE users SET password_hash = $2 WHERE id = $1 AND password_hash = $3', [
        userId,
        hash,
        person.passwordHash
      ]);
      if (!rowCount) wrong(); // Changed by somebody else a moment ago
      if (removePasskeys) await tx.query('DELETE FROM passkeys WHERE user_id = $1', [userId]);
      if (removeEmail) await tx.query('UPDATE users SET email = NULL WHERE id = $1', [userId]);
      await this.sessions.endOthers(tx, userId, session.sessionId);
      await this.sessions.unlockCodes(tx, userId);
      await this.audit.record(userId, 'account.password_changed', undefined, tx);
      return rows[0]!['email'] as string | null;
    });
    this.mail.tellAddress(email, 'Password changed', 'Your password was changed in Settings.');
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
      `${PERSON}, (SELECT MAX(last_seen_at) FROM sessions x WHERE x.user_id = u.id) AS seen
       ${FROM_PERSON} ORDER BY LOWER(u.username)`
    );
    return rows.map((r) => ({
      ...toSummary(r),
      disabled: r['disabled_at'] !== null,
      createdAt: (r['created_at'] as Date).toISOString(),
      lastSeenAt: r['seen'] ? (r['seen'] as Date).toISOString() : null
    }));
  }

  async create(admin: ActiveSession, body: unknown): Promise<UserSummary> {
    const { password, ...user } = CreateUserSchema.parse(body);
    const passwordHash = await hashPassword(password);
    const id = await this.db.tx(async (tx) => {
      await this.sessions.holdAdmin(tx, admin);
      const created = await this.insert(tx, { ...user, passwordHash });
      await this.audit.record(admin.userId, 'user.created', user.username, tx);
      return created;
    });
    return this.summary(id);
  }

  async update(admin: ActiveSession, id: string, body: unknown): Promise<UserSummary> {
    const change = UpdateUserSchema.parse(body);
    if (!UUID.test(id)) notFound('This person does not exist.');
    const passwordHash = change.password === undefined ? null : await hashPassword(change.password);
    const email = await this.db.tx(async (tx) => {
      // All administrators are locked, so two of them cannot remove each other at the same moment.
      // NO KEY: whoever saves a file holds a space and refers to a person; a full lock could block both forever.
      const admins = await tx.query(`SELECT id FROM users WHERE role = 'admin' AND disabled_at IS NULL ORDER BY id FOR NO KEY UPDATE`);
      await this.sessions.holdAdmin(tx, admin);
      const { rows } = await tx.query('SELECT * FROM users WHERE id = $1 FOR NO KEY UPDATE', [id]);
      const user = (rows[0] as Row | undefined) ?? notFound('This person does not exist.');
      const losesAdmin = change.role === 'member' || change.disabled === true;
      if (losesAdmin && admins.rows.length === 1 && admins.rows[0]!['id'] === id) {
        conflict('LAST_ADMIN', 'This is the only administrator. Name another one first.');
      }
      await tx.query(
        `UPDATE users SET display_name = COALESCE($2, display_name), role = COALESCE($3, role),
           disabled_at = CASE WHEN $4::boolean IS NULL THEN disabled_at WHEN $4 THEN COALESCE(disabled_at, NOW()) END,
           password_hash = COALESCE($5, password_hash)
         WHERE id = $1`,
        [id, change.displayName ?? null, change.role ?? null, change.disabled ?? null, passwordHash]
      );
      if (change.quotaBytes !== undefined) {
        await tx.query('UPDATE spaces SET quota_bytes = $2 WHERE person_id = $1', [id, change.quotaBytes]);
      }
      if (passwordHash) {
        // A stranger who had the account may have added a passkey, or a mail address to come back with.
        await tx.query('DELETE FROM passkeys WHERE user_id = $1', [id]);
        await tx.query('UPDATE users SET email = NULL WHERE id = $1', [id]);
        await this.sessions.unlockCodes(tx, id);
      }
      if (change.disabled || passwordHash) await this.sessions.endOthers(tx, id, null);
      // Names of the changed fields only, never a password.
      await this.audit.record(admin.userId, 'user.changed', `${String(user['username'])}: ${Object.keys(change).join(', ')}`, tx);
      return user['email'] as string | null;
    });
    if (passwordHash) {
      this.mail.tellAddress(
        email,
        'New password',
        'An administrator set a new password for your account. Passkeys and this mail address were removed from it. You can add them again in Settings.'
      );
    }
    return this.summary(id);
  }
}
