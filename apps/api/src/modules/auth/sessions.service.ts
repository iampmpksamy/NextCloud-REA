import { Inject, Injectable } from '@nestjs/common';
import type { DeviceKind, DeviceSummary, UserRole } from '@dainas/shared-types';
import { hashToken, newToken } from '../../common/crypto.util';
import type { CredentialSource } from '../../common/session-credential';
import { Database, type Queryable } from '../../database/database.service';

/** How long a session lasts without being used. */
const LIFETIME = { web: "INTERVAL '7 days'", device: "INTERVAL '90 days'" };
const TOUCH_AFTER = "INTERVAL '5 minutes'";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface ActiveSession {
  sessionId: string;
  userId: string;
  username: string;
  role: UserRole;
  kind: DeviceKind;
}

/** Signed-in browsers and devices. Ending one deletes its row, and with it the only trace of its token. */
@Injectable()
export class SessionsService {
  constructor(@Inject(Database) private readonly db: Database) {}

  async create(tx: Queryable, userId: string, kind: DeviceKind, name: string): Promise<string> {
    const token = newToken(kind === 'web' ? 'sid' : 'dev');
    await tx.query(
      `INSERT INTO sessions (token_hash, user_id, kind, name, expires_at)
       VALUES ($1, $2, $3, $4, NOW() + ${kind === 'web' ? LIFETIME.web : LIFETIME.device})`,
      [hashToken(token), userId, kind, name]
    );
    return token;
  }

  async find(token: string, source: CredentialSource): Promise<ActiveSession | undefined> {
    const [r] = await this.db.query(
      `SELECT s.id, s.kind, s.last_seen_at < NOW() - ${TOUCH_AFTER} AS stale, u.id AS user_id, u.username, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > NOW() AND u.disabled_at IS NULL`,
      [hashToken(token)]
    );
    // A device token is no cookie and a cookie is no device token.
    if (!r || (r['kind'] === 'web') !== (source === 'cookie')) return undefined;
    if (r['stale']) {
      await this.db.query(
        `UPDATE sessions SET last_seen_at = NOW(),
           expires_at = NOW() + CASE kind WHEN 'web' THEN ${LIFETIME.web} ELSE ${LIFETIME.device} END
         WHERE id = $1`,
        [r['id']]
      );
    }
    return {
      sessionId: String(r['id']),
      userId: String(r['user_id']),
      username: String(r['username']),
      role: r['role'] as UserRole,
      kind: r['kind'] as DeviceKind
    };
  }

  async list(current: ActiveSession): Promise<DeviceSummary[]> {
    const rows = await this.db.query(
      'SELECT * FROM sessions WHERE user_id = $1 AND expires_at > NOW() ORDER BY last_seen_at DESC',
      [current.userId]
    );
    return rows.map((r) => ({
      id: String(r['id']),
      kind: r['kind'] as DeviceKind,
      name: String(r['name']),
      current: r['id'] === current.sessionId,
      createdAt: (r['created_at'] as Date).toISOString(),
      lastSeenAt: (r['last_seen_at'] as Date).toISOString()
    }));
  }

  /** Ends one session of this person. Returns its name, or undefined if there is no such session. */
  async end(userId: string, sessionId: string): Promise<string | undefined> {
    if (!UUID.test(sessionId)) return undefined;
    const [r] = await this.db.query('DELETE FROM sessions WHERE id = $1 AND user_id = $2 RETURNING name', [
      sessionId,
      userId
    ]);
    return r && String(r['name']);
  }

  /**
   * Ends every other session, and every device code that was approved but not collected yet.
   * Whoever creates a session locks the person's row too, so none can slip in at the same moment.
   */
  async endOthers(tx: Queryable, userId: string, keep: string | null): Promise<void> {
    await tx.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
    await tx.query('DELETE FROM sessions WHERE user_id = $1 AND id IS DISTINCT FROM $2', [userId, keep]);
    await tx.query('DELETE FROM device_logins WHERE approved_by = $1', [userId]);
  }

  /** Holds off password changes and disabling until the transaction ends. */
  async isEnabled(tx: Queryable, userId: string, passwordHash?: string): Promise<boolean> {
    const { rowCount } = await tx.query(
      `SELECT 1 FROM users WHERE id = $1 AND disabled_at IS NULL AND ($2::text IS NULL OR password_hash = $2) FOR SHARE`,
      [userId, passwordHash ?? null]
    );
    return Boolean(rowCount);
  }

  async cleanUp(): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE expires_at <= NOW()');
    await this.db.query('DELETE FROM device_logins WHERE expires_at <= NOW()');
  }
}
