import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { hashPassword, readableCode } from '../common/crypto.util';
import { CLOSED_SETTING } from '../modules/auth/sessions.service';
import { DamagedKeyError, readServerKey, SERVER_KEY_FILE, SERVER_KEY_SETTING, serverKeyId } from '../common/server-key';

async function inTransaction<T>(pool: Pool, work: (tx: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function administrators(pool: Pool): Promise<string[]> {
  const { rows } = await pool.query<{ username: string }>(`SELECT username FROM users WHERE role = 'admin' ORDER BY LOWER(username)`);
  return rows.map((r) => r.username);
}

/** Opens an account again when nobody else can. Returns the new password. */
export async function resetAccount(pool: Pool, username: string): Promise<{ password: string; wasDisabled: boolean; removedEmail: string | null }> {
  const password = readableCode(4);
  const hash = await hashPassword(password);
  return inTransaction(pool, async (tx) => {
    const { rows } = await tx.query('SELECT id, username, disabled_at, email FROM users WHERE LOWER(username) = LOWER($1) FOR NO KEY UPDATE', [username]);
    const user = rows[0] as { id: string; username: string; disabled_at: Date | null; email: string | null } | undefined;
    if (!user) throw new Error(`There is no account "${username}".`);
    await tx.query('UPDATE users SET password_hash = $2, password_given = TRUE, disabled_at = NULL, email = NULL WHERE id = $1', [user.id, hash]);
    await tx.query('DELETE FROM second_factors WHERE user_id = $1', [user.id]);
    await tx.query('DELETE FROM passkeys WHERE user_id = $1', [user.id]);
    await tx.query('DELETE FROM device_logins WHERE approved_by = $1', [user.id]);
    await tx.query('DELETE FROM tickets WHERE user_id = $1', [user.id]);
    await tx.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
    await tx.query(`INSERT INTO audit_events (user_id, action, target) VALUES (NULL, 'account.reset_on_server', $1)`, [user.username]);
    return { password, wasDisabled: user.disabled_at !== null, removedEmail: user.email };
  });
}

/** For a lost key file. What it protected cannot be read any more, so it is removed. */
export async function forgetServerKey(pool: Pool, dataDir: string): Promise<{ secondFactors: number }> {
  // Only a missing or damaged key is lost. A disk that cannot be read is another problem.
  const key = await readServerKey(dataDir).catch((err: unknown) => {
    if (err instanceof DamagedKeyError) return undefined;
    throw err;
  });
  const folderId = await fs.readFile(path.join(dataDir, 'instance-id'), 'utf8').catch(() => '');
  return inTransaction(pool, async (tx) => {
    const instance = await tx.query(`SELECT value FROM settings WHERE key = 'instance_id'`);
    if (!folderId.trim() || instance.rows[0]?.['value'] !== folderId.trim()) {
      throw new Error(`The folder ${dataDir} does not belong to this database. Nothing was changed.`);
    }
    const { rows } = await tx.query('SELECT value FROM settings WHERE key = $1 FOR UPDATE', [SERVER_KEY_SETTING]);
    if (key && rows[0]?.['value'] === serverKeyId(key)) throw new Error('The server key is there and fits. Nothing was changed.');
    const { rowCount } = await tx.query('DELETE FROM second_factors');
    await tx.query('DELETE FROM tickets');
    await tx.query(`DELETE FROM settings WHERE key IN ('mail', $1)`, [SERVER_KEY_SETTING]);
    await tx.query(`INSERT INTO audit_events (user_id, action, target) VALUES (NULL, 'server.key_replaced', NULL)`);
    // Kept under another name, in case it is still good for something
    await fs.rename(path.join(dataDir, SERVER_KEY_FILE), path.join(dataDir, `${SERVER_KEY_FILE}.replaced`)).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err;
    });
    return { secondFactors: rowCount ?? 0 };
  });
}

export interface PersonWithAccess {
  username: string;
  displayName: string;
  role: string;
  disabled: boolean;
  workspaces: string[];
}

/** Since when the server is closed after a restore, and who could come in. Null: it is open. */
export async function closedServer(pool: Pool): Promise<{ backupFrom: string; people: PersonWithAccess[] } | null> {
  const closed = await pool.query<{ value: string }>('SELECT value FROM settings WHERE key = $1', [CLOSED_SETTING]);
  if (!closed.rows[0]) return null;
  const { rows } = await pool.query(
    `SELECT username, display_name, role, disabled_at IS NOT NULL AS disabled,
       ARRAY(SELECT s.name || ' (' || m.role || ')' FROM memberships m JOIN spaces s ON s.id = m.space_id
             WHERE m.user_id = u.id AND s.kind <> 'personal' ORDER BY s.name) AS workspaces
     FROM users u ORDER BY role, LOWER(username)`
  );
  return {
    backupFrom: closed.rows[0].value,
    people: rows.map((r) => ({ username: r.username, displayName: r.display_name, role: r.role, disabled: r.disabled, workspaces: r.workspaces }))
  };
}

/**
 * Lets people in again after a restore. One administrator gets a new password; everybody else has to
 * choose a new one with the old password, because it may have become known since.
 */
export async function openServer(pool: Pool, administrator: string, disable: string[]): Promise<{ password: string }> {
  if (disable.some((d) => d.toLowerCase() === administrator.toLowerCase())) throw new Error('The administrator who opens the server cannot be disabled.');
  const closed = await closedServer(pool);
  if (!closed) throw new Error('This server is open already.');
  const known = new Map(closed.people.map((p) => [p.username.toLowerCase(), p]));
  for (const name of [administrator, ...disable]) if (!known.has(name.toLowerCase())) throw new Error(`There is no account "${name}".`);
  if (known.get(administrator.toLowerCase())!.role !== 'admin') throw new Error(`"${administrator}" is no administrator.`);
  const { password } = await resetAccount(pool, administrator);
  await inTransaction(pool, async (tx) => {
    await tx.query('UPDATE users SET password_given = TRUE');
    await tx.query('UPDATE users SET disabled_at = COALESCE(disabled_at, NOW()) WHERE LOWER(username) = ANY($1::text[])', [disable.map((d) => d.toLowerCase())]);
    // Last, so that nobody comes in before
    await tx.query('DELETE FROM settings WHERE key = $1', [CLOSED_SETTING]);
    await tx.query(`INSERT INTO audit_events (user_id, action, target) VALUES (NULL, 'server.opened_after_restore', $1)`, [
      `backup of ${closed.backupFrom}${disable.length ? `, disabled: ${disable.join(', ')}` : ''}`
    ]);
  });
  return { password };
}
