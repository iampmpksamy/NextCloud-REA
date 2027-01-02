import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import {
  ChangePasswordSchema,
  CreateUserSchema,
  RecoverUserSchema,
  RemoveUserSchema,
  UpdateAccountSchema,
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

  /** The name as it is written in the account, if there is one. */
  async knownName(typed: string): Promise<string | undefined> {
    if (!UsernameSchema.safeParse(typed).success) return undefined;
    const [r] = await this.db.query('SELECT username FROM users WHERE LOWER(username) = LOWER($1)', [typed]);
    return r && String(r['username']);
  }

  async exists(q: Queryable | Database = this.db): Promise<boolean> {
    const res: unknown = await (q as Queryable).query('SELECT 1 FROM users LIMIT 1');
    return (Array.isArray(res) ? res : (res as { rows: unknown[] }).rows).length > 0;
  }

  /** The person and the space for their files. */
  async insert(
    tx: Queryable,
    user: { username: string; displayName: string; passwordHash: string; role: string; quotaBytes: number | null; given?: boolean }
  ): Promise<string> {
    try {
      const { rows } = await tx.query(
        'INSERT INTO users (username, display_name, password_hash, role, password_given) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [user.username, user.displayName, user.passwordHash, user.role, user.given ?? false]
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
    const { current, next, removePasskeys, removeAppPasswords, removeEmail } = ChangePasswordSchema.parse(body);
    const { userId, username } = session;
    const wrong = () => fail(HttpStatus.FORBIDDEN, 'WRONG_PASSWORD', 'The current password is not right.');
    const person = (await this.checkPassword(username, current)) ?? wrong();
    const hash = await hashPassword(next);
    const email = await this.db.tx(async (tx) => {
      await this.sessions.hold(tx, session);
      const { rows } = await tx.query('SELECT email FROM users WHERE id = $1', [userId]);
      const { rowCount } = await tx.query('UPDATE users SET password_hash = $2, password_given = FALSE WHERE id = $1 AND password_hash = $3', [
        userId,
        hash,
        person.passwordHash
      ]);
      if (!rowCount) wrong(); // Changed by somebody else a moment ago
      if (removePasskeys) await tx.query('DELETE FROM passkeys WHERE user_id = $1', [userId]);
      if (removeAppPasswords) await tx.query('DELETE FROM app_passwords WHERE user_id = $1', [userId]);
      if (removeEmail) await tx.query('UPDATE users SET email = NULL WHERE id = $1', [userId]);
      await this.sessions.endOthers(tx, userId, session.sessionId);
      await this.sessions.unlockCodes(tx, userId);
      await this.audit.record(userId, 'account.password_changed', undefined, tx);
      return rows[0]!['email'] as string | null;
    });
    this.mail.tellAddress(email, 'Password changed', 'Your password was changed in Settings.');
  }

  async preferences(userId: string): Promise<UserPreferences> {
    const [r] = await this.db.query('SELECT theme, density, region, files_view AS "filesView" FROM preferences WHERE user_id = $1', [userId]);
    return (r as UserPreferences | undefined) ?? { theme: 'system', density: 'comfortable', region: 'system', filesView: 'list' };
  }

  async savePreferences(userId: string, p: UserPreferences): Promise<UserPreferences> {
    await this.db.query(
      `INSERT INTO preferences (user_id, theme, density, region, files_view) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id) DO UPDATE SET theme = EXCLUDED.theme, density = EXCLUDED.density, region = EXCLUDED.region, files_view = EXCLUDED.files_view`,
      [userId, p.theme, p.density, p.region, p.filesView]
    );
    return p;
  }

  // ── Administration ──

  async list(): Promise<AdminUser[]> {
    const rows = await this.db.query(
      `${PERSON}, EXISTS (SELECT 1 FROM second_factors f WHERE f.user_id = u.id) AS factor,
         ARRAY(SELECT w.name FROM memberships m JOIN spaces w ON w.id = m.space_id
               WHERE m.user_id = u.id AND w.kind <> 'personal' ORDER BY LOWER(w.name)) AS workspaces,
         (SELECT MAX(last_seen_at) FROM sessions x WHERE x.user_id = u.id) AS seen
       ${FROM_PERSON} ORDER BY LOWER(u.username)`
    );
    return rows.map((r) => ({
      ...toSummary(r),
      email: (r['email'] as string | null) ?? null,
      secondFactor: Boolean(r['factor']),
      workspaces: r['workspaces'] as string[],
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
      const created = await this.insert(tx, { ...user, passwordHash, given: true });
      await this.audit.record(admin.userId, 'user.created', user.username, tx);
      return created;
    });
    return this.summary(id);
  }

  /**
   * All administrators are locked, so two of them cannot remove each other at the same moment.
   * NO KEY: whoever saves a file holds a space and refers to a person; a full lock could block both forever.
   */
  private async holdPerson(tx: Queryable, admin: ActiveSession, id: string): Promise<{ user: Row; onlyAdmin: boolean }> {
    if (!UUID.test(id)) notFound('This person does not exist.');
    const admins = await tx.query(`SELECT id FROM users WHERE role = 'admin' AND disabled_at IS NULL ORDER BY id FOR NO KEY UPDATE`);
    await this.sessions.holdAdmin(tx, admin);
    const { rows } = await tx.query('SELECT * FROM users WHERE id = $1 FOR NO KEY UPDATE', [id]);
    const user = (rows[0] as Row | undefined) ?? notFound('This person does not exist.');
    return { user, onlyAdmin: admins.rows.length === 1 && admins.rows[0]!['id'] === id };
  }

  async update(admin: ActiveSession, id: string, body: unknown): Promise<UserSummary> {
    const change = UpdateUserSchema.parse(body);
    await this.db.tx(async (tx) => {
      const { user, onlyAdmin } = await this.holdPerson(tx, admin, id);
      if (onlyAdmin && (change.role === 'member' || change.disabled === true)) {
        conflict('LAST_ADMIN', 'This is the only administrator. Name another one first.');
      }
      await tx.query(
        `UPDATE users SET display_name = COALESCE($2, display_name), role = COALESCE($3, role),
           disabled_at = CASE WHEN $4::boolean IS NULL THEN disabled_at WHEN $4 THEN COALESCE(disabled_at, NOW()) END
         WHERE id = $1`,
        [id, change.displayName ?? null, change.role ?? null, change.disabled ?? null]
      );
      if (change.quotaBytes !== undefined) {
        await tx.query('UPDATE spaces SET quota_bytes = $2 WHERE person_id = $1', [id, change.quotaBytes]);
      }
      if (change.disabled) await this.sessions.endOthers(tx, id, null);
      const changes = Object.keys(change).map((k) => (k === 'role' ? `role ${change.role}` : k === 'disabled' ? (change.disabled ? 'disabled' : 'enabled') : k));
      await this.audit.record(admin.userId, 'user.changed', `${String(user['username'])}: ${changes.join(', ')}`, tx);
    });
    return this.summary(id);
  }

  /**
   * The only way for an administrator into the account of somebody else. It is logged, and the person
   * is told. A lost phone may hold a passkey or an app password too, so both ways remove them.
   */
  async recover(admin: ActiveSession, id: string, body: unknown): Promise<void> {
    const input = RecoverUserSchema.parse(body);
    if (id === admin.userId) conflict('USE_SETTINGS', 'Use Settings for your own account.');
    const newPassword = 'password' in input;
    const hash = newPassword ? await hashPassword(input.password) : null;
    const email = await this.db.tx(async (tx) => {
      const { user } = await this.holdPerson(tx, admin, id);
      if (newPassword) {
        // A stranger who had the account may have added a mail address to come back with.
        await tx.query('UPDATE users SET password_hash = $2, password_given = TRUE, email = NULL WHERE id = $1', [id, hash]);
        await this.sessions.unlockCodes(tx, id);
      } else {
        await tx.query('DELETE FROM second_factors WHERE user_id = $1', [id]);
      }
      await tx.query('DELETE FROM passkeys WHERE user_id = $1', [id]);
      await tx.query('DELETE FROM app_passwords WHERE user_id = $1', [id]);
      await this.sessions.endOthers(tx, id, null);
      await this.audit.record(admin.userId, newPassword ? 'user.password_set' : 'user.second_factor_off', String(user['username']), tx);
      return user['email'] as string | null;
    });
    if (newPassword) {
      this.mail.tellAddress(
        email,
        'New password',
        'An administrator set a new password for your account. You replace it when you sign in. Passkeys, app passwords and this mail address were removed from the account. You can add them again in Settings. This is the last message to this address until then, also if an administrator turns off your second factor.'
      );
    } else {
      this.mail.tellAddress(
        email,
        'Second factor turned off',
        'An administrator turned off the second factor of your account and removed its passkeys and app passwords. You can set them up again in Settings.'
      );
    }
  }

  async remove(admin: ActiveSession, id: string, body: unknown): Promise<void> {
    const input = RemoveUserSchema.parse(body);
    if (id === admin.userId) conflict('OWN_ACCOUNT', 'You cannot remove yourself. Another administrator can do it.');
    let tell = (): void => undefined;
    const work = async (tx: Queryable) => {
      const { user } = await this.holdPerson(tx, admin, id);
      const username = String(user['username']);
      if (input.files === 'delete' && input.confirm.toLowerCase() !== username.toLowerCase()) {
        fail(HttpStatus.BAD_REQUEST, 'NOT_CONFIRMED', `Type ${username} to delete the files for good.`);
      }
      await this.sessions.endOthers(tx, id, null);
      await this.spaces.releasePerson(tx, id);
      if (input.files === 'give') tell = await this.spaces.givePersonal(tx, id, String(user['display_name']), input.to, admin.userId, input.quotaBytes);
      else await this.spaces.deletePersonal(tx, id);
      await tx.query('DELETE FROM users WHERE id = $1', [id]);
      // Nobody is left who could read them
      await tx.query('DELETE FROM talk_rooms r WHERE NOT EXISTS (SELECT 1 FROM talk_members m WHERE m.room_id = r.id)');
      await this.audit.record(admin.userId, 'user.removed', `${username}: files ${input.files === 'give' ? `given to ${input.to}` : 'deleted'}`, tx);
      return user['email'] as string | null;
    };
    // An upload of this person that starts at the same moment takes the same locks the other way round.
    // The database then ends one of the two; nothing has happened yet, so the removal starts again.
    const attempt = (left: number): Promise<string | null> =>
      this.db.tx(work).catch((err: { code?: string }) => {
        if (err.code === '40P01' && left > 0) return attempt(left - 1);
        throw err;
      });
    const email = await attempt(5);
    tell();
    this.mail.tellAddress(email, 'Account removed', 'An administrator removed your account.');
  }

  /** The new password after one that came from somebody else. */
  async replaceGiven(tx: Queryable, userId: string, givenHash: string, hash: string): Promise<boolean> {
    const { rowCount } = await tx.query(
      `UPDATE users SET password_hash = $3, password_given = FALSE
       WHERE id = $1 AND password_hash = $2 AND password_given AND disabled_at IS NULL`,
      [userId, givenHash, hash]
    );
    if (!rowCount) return false;
    await this.sessions.endOthers(tx, userId, null);
    await this.audit.record(userId, 'account.password_changed', undefined, tx);
    return true;
  }

  async rename(userId: string, body: unknown): Promise<UserSummary> {
    const { displayName } = UpdateAccountSchema.parse(body);
    await this.db.tx(async (tx) => {
      const { rows } = await tx.query('SELECT display_name FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
      if (!rows[0] || rows[0]['display_name'] === displayName) return;
      await tx.query('UPDATE users SET display_name = $2 WHERE id = $1', [userId, displayName]);
      await this.audit.record(userId, 'account.name_changed', `${String(rows[0]['display_name'])} to ${displayName}`, tx);
    });
    return this.summary(userId);
  }
}
