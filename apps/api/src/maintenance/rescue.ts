import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { hashPassword, readableCode } from '../common/crypto.util';
import { readServerKey, SERVER_KEY_FILE, SERVER_KEY_SETTING, serverKeyId } from '../common/server-key';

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
export async function resetAccount(pool: Pool, username: string): Promise<{ password: string; wasDisabled: boolean }> {
  const password = readableCode(4);
  const hash = await hashPassword(password);
  return inTransaction(pool, async (tx) => {
    const { rows } = await tx.query('SELECT id, username, disabled_at FROM users WHERE LOWER(username) = LOWER($1) FOR NO KEY UPDATE', [username]);
    const user = rows[0] as { id: string; username: string; disabled_at: Date | null } | undefined;
    if (!user) throw new Error(`There is no account "${username}".`);
    await tx.query('UPDATE users SET password_hash = $2, disabled_at = NULL WHERE id = $1', [user.id, hash]);
    await tx.query('DELETE FROM second_factors WHERE user_id = $1', [user.id]);
    await tx.query('DELETE FROM passkeys WHERE user_id = $1', [user.id]);
    await tx.query('DELETE FROM device_logins WHERE approved_by = $1', [user.id]);
    await tx.query('DELETE FROM tickets WHERE user_id = $1', [user.id]);
    await tx.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
    await tx.query(`INSERT INTO audit_events (user_id, action, target) VALUES (NULL, 'account.reset_on_server', $1)`, [user.username]);
    return { password, wasDisabled: user.disabled_at !== null };
  });
}

/** For a lost key file. What it protected cannot be read any more, so it is removed. */
export async function forgetServerKey(pool: Pool, dataDir: string): Promise<{ secondFactors: number }> {
  const key = await readServerKey(dataDir).catch(() => undefined);
  return inTransaction(pool, async (tx) => {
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
