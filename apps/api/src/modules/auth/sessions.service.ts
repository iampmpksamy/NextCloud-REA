import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { DeviceKind, DeviceSummary, UserRole } from '@dainas/shared-types';
import { hashToken, newToken } from '../../common/crypto.util';
import { fail } from '../../common/errors';
import type { CredentialSource } from '../../common/session-credential';
import { ServerKey } from '../../common/server-key';
import { Database, type Queryable } from '../../database/database.service';

/** Set by a restore. Until it is gone, nobody gets a session: rights may have been withdrawn since the backup. */
export const CLOSED_SETTING = 'closed_after_restore';
/** How long a session lasts without being used. */
const LIFETIME = { web: "INTERVAL '7 days'", device: "INTERVAL '90 days'" };
/** How long a sign-in counts as proof for risky actions. */
const RECENT = "INTERVAL '10 minutes'";
const TOUCH_AFTER = "INTERVAL '5 minutes'";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export interface ActiveSession {
  sessionId: string;
  userId: string;
  username: string;
  role: UserRole;
  kind: DeviceKind;
  /** The person proved who they are within the last minutes. */
  recent: boolean;
}

export interface BrowserSession {
  id: string;
  userId: string;
  username: string;
  displayName: string;
  alive: boolean;
  /** The one whose token was given. */
  front: boolean;
}

/** Signed-in browsers and devices. Ending one deletes its row, and with it the only trace of its token. */
@Injectable()
export class SessionsService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(ServerKey) private readonly key: ServerKey
  ) {}

  async create(tx: Queryable, userId: string, kind: DeviceKind, name: string, browserId: string | null = null): Promise<string> {
    const { rowCount } = await tx.query('SELECT 1 FROM settings WHERE key = $1', [CLOSED_SETTING]);
    if (rowCount) {
      fail(HttpStatus.SERVICE_UNAVAILABLE, 'NOT_OPENED', 'This server was restored from a backup. An administrator has to open it on the server machine first.');
    }
    const token = newToken(kind === 'web' ? 'sid' : 'dev');
    await tx.query(
      `INSERT INTO sessions (token_hash, user_id, kind, name, browser_id, expires_at)
       VALUES ($1, $2, $3, $4, $5, NOW() + ${kind === 'web' ? LIFETIME.web : LIFETIME.device})`,
      [hashToken(token), userId, kind, name, browserId]
    );
    return token;
  }

  /** `quietly`: a page that is only open asks for news. A forgotten one must not keep the session alive. */
  async find(token: string, source: CredentialSource, quietly = false): Promise<ActiveSession | undefined> {
    const [r] = await this.db.query(
      `SELECT s.id, s.kind, s.last_seen_at < NOW() - ${TOUCH_AFTER} AS stale,
         s.confirmed_at > NOW() - ${RECENT} AS recent, u.id AS user_id, u.username, u.role
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND NOT s.parked AND s.expires_at > NOW() AND u.disabled_at IS NULL`,
      [hashToken(token)]
    );
    // A device token is no cookie and a cookie is no device token.
    if (!r || (r['kind'] === 'web') !== (source === 'cookie')) return undefined;
    if (r['stale'] && !quietly) {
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
      kind: r['kind'] as DeviceKind,
      recent: Boolean(r['recent'])
    };
  }

  /**
   * For a document that is open in the office server. The part in Rust names the session, sealed with the key of the
   * server and only for some minutes. So saving goes on while another account of the browser is in front, and the
   * token of the session is in no address. It ends with the session.
   */
  async findForOffice(sealed: string): Promise<ActiveSession | undefined> {
    let said: { session?: unknown; until?: unknown };
    try {
      said = JSON.parse(this.key.open('office-session', sealed)) as typeof said;
    } catch {
      return undefined;
    }
    if (typeof said.session !== 'string' || !UUID.test(said.session) || !(Number(said.until) > Date.now() / 1000)) return undefined;
    const [r] = await this.db.query(
      `SELECT s.id, s.kind, u.id AS user_id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = $1 AND s.kind = 'web' AND s.expires_at > NOW() AND u.disabled_at IS NULL`,
      [said.session]
    );
    return r && { sessionId: String(r['id']), userId: String(r['user_id']), username: String(r['username']), role: r['role'] as UserRole, kind: 'web', recent: false };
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

  /**
   * All sessions of the browser that holds this token, locked. Also found with the token of a parked
   * session: signing out must work while a switch to another account is on its way.
   */
  async holdBrowser(tx: Queryable, token: string): Promise<{ browserId: string; sessions: BrowserSession[] } | null> {
    const { rows } = await tx.query(`SELECT browser_id FROM sessions WHERE token_hash = $1 AND kind = 'web'`, [hashToken(token)]);
    const browserId = rows[0]?.['browser_id'] as string | undefined;
    if (!browserId) return null;
    // An account that is being added at this moment has no row yet that could be locked. So one at a time per browser.
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 7))', [browserId]);
    const all = await tx.query(
      `SELECT s.id, s.user_id, s.parked, s.token_hash = $2 AS mine, u.username, u.display_name,
         s.expires_at > NOW() AND u.disabled_at IS NULL AS alive
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.browser_id = $1 ORDER BY s.id FOR UPDATE OF s`,
      [browserId, hashToken(token)]
    );
    return {
      browserId,
      sessions: all.rows.map((r) => ({
        id: String(r['id']),
        userId: String(r['user_id']),
        username: String(r['username']),
        displayName: String(r['display_name']),
        alive: Boolean(r['alive']),
        front: Boolean(r['mine']) && !r['parked']
      }))
    };
  }

  async drop(tx: Queryable, ids: string[]): Promise<void> {
    await tx.query('DELETE FROM sessions WHERE id = ANY($1::uuid[])', [ids]);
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
    await tx.query('DELETE FROM tickets WHERE user_id = $1', [userId]);
  }

  /** After a new password: whoever guessed codes with the old one cannot go on. */
  async unlockCodes(tx: Queryable, userId: string): Promise<void> {
    await tx.query('UPDATE second_factors SET failures = 0, failing_since = NULL, locks = 0, locked_until = NULL WHERE user_id = $1', [userId]);
  }

  /**
   * For changes to the account: holds the person, then makes sure that the session was not ended while
   * the request was running. Otherwise a stranger could still finish a change after being thrown out.
   */
  async hold(tx: Queryable, session: ActiveSession): Promise<void> {
    await tx.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [session.userId]);
    const { rowCount } = await tx.query('SELECT 1 FROM sessions WHERE id = $1', [session.sessionId]);
    if (!rowCount) fail(HttpStatus.UNAUTHORIZED, 'SESSION_REQUIRED', 'Sign in to continue.');
  }

  /** Holds off password changes and disabling until the transaction ends. */
  async isEnabled(tx: Queryable, userId: string, passwordHash?: string): Promise<boolean> {
    const { rowCount } = await tx.query(
      `SELECT 1 FROM users WHERE id = $1 AND disabled_at IS NULL AND ($2::text IS NULL OR password_hash = $2) FOR SHARE`,
      [userId, passwordHash ?? null]
    );
    return Boolean(rowCount);
  }

  /** The same for administrators, who may have lost that role a moment ago. */
  async holdAdmin(tx: Queryable, session: ActiveSession): Promise<void> {
    await this.hold(tx, session);
    const { rowCount } = await tx.query(`SELECT 1 FROM users WHERE id = $1 AND role = 'admin' AND disabled_at IS NULL`, [session.userId]);
    if (!rowCount) fail(HttpStatus.FORBIDDEN, 'ADMIN_ONLY', 'Only administrators can do this.');
  }

  async cleanUp(): Promise<void> {
    await this.db.query('DELETE FROM sessions WHERE expires_at <= NOW()');
    // The account in front has ended, so nobody can switch back to these.
    await this.db.query(
      `DELETE FROM sessions s WHERE parked AND NOT EXISTS (SELECT 1 FROM sessions f WHERE f.browser_id = s.browser_id AND NOT f.parked)`
    );
    await this.db.query('DELETE FROM device_logins WHERE expires_at <= NOW()');
  }
}
