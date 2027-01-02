import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool, PoolClient } from 'pg';
import { KEY_SETTING, type StoredKeys } from '../modules/backup/backup';
import { LEFTOVERS_ACCEPTED } from '../modules/backup/leftovers';
import { hashPassword, readableCode } from '../common/crypto.util';
import type { Queryable } from '../database/database.service';
import { CLOSED_SETTING } from '../modules/auth/sessions.service';
import { DamagedKeyError, readServerKey, SERVER_KEY_FILE, SERVER_KEY_SETTING, serverKeyId } from '../common/server-key';

/** Something the person can put right. */
export class RescueError extends Error {}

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
  return { password, ...(await inTransaction(pool, (tx) => resetWithin(tx, username, hash))) };
}

async function resetWithin(tx: Queryable, username: string, hash: string): Promise<{ wasDisabled: boolean; removedEmail: string | null }> {
  const { rows } = await tx.query('SELECT id, username, disabled_at, email FROM users WHERE LOWER(username) = LOWER($1) FOR NO KEY UPDATE', [username]);
  const user = rows[0] as { id: string; username: string; disabled_at: Date | null; email: string | null } | undefined;
  if (!user) throw new Error(`There is no account "${username}".`);
  await tx.query('UPDATE users SET password_hash = $2, password_given = TRUE, disabled_at = NULL, email = NULL WHERE id = $1', [user.id, hash]);
  await tx.query('DELETE FROM second_factors WHERE user_id = $1', [user.id]);
  await tx.query('DELETE FROM passkeys WHERE user_id = $1', [user.id]);
  await tx.query('DELETE FROM app_passwords WHERE user_id = $1', [user.id]);
  await tx.query('DELETE FROM device_logins WHERE approved_by = $1', [user.id]);
  await tx.query('DELETE FROM tickets WHERE user_id = $1', [user.id]);
  await tx.query('DELETE FROM sessions WHERE user_id = $1', [user.id]);
  await tx.query(`INSERT INTO audit_events (user_id, action, target) VALUES (NULL, 'account.reset_on_server', $1)`, [user.username]);
  return { wasDisabled: user.disabled_at !== null, removedEmail: user.email };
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
    // The mailboxes stay. Their passwords have to be entered again.
    await tx.query('UPDATE mailboxes SET password = NULL');
    await tx.query(`DELETE FROM settings WHERE key IN ('mail', $1)`, [SERVER_KEY_SETTING]);
    // The recovery key was kept for the nightly run. On paper it still opens its backups, and its number stays taken.
    const backup = await tx.query('SELECT value FROM settings WHERE key = $1 FOR UPDATE', [KEY_SETTING]);
    if (backup.rows[0]) {
      const { current, older } = JSON.parse(String(backup.rows[0]['value'])) as StoredKeys;
      await tx.query('UPDATE settings SET value = $2 WHERE key = $1', [KEY_SETTING, JSON.stringify({ current: null, pending: null, older: current ? [...older, current] : older } satisfies StoredKeys)]);
    }
    await tx.query(`INSERT INTO audit_events (user_id, action, target) VALUES (NULL, 'server.key_replaced', NULL)`);
    // Kept under another name, in case it is still good for something
    await fs.rename(path.join(dataDir, SERVER_KEY_FILE), path.join(dataDir, `${SERVER_KEY_FILE}.replaced`)).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err;
    });
    return { secondFactors: rowCount ?? 0 };
  });
}

export interface PersonWithAccess {
  id: string;
  username: string;
  displayName: string;
  role: string;
  disabled: boolean;
  workspaces: string[];
}

/** Since when the server is closed after a restore, and who could come in. Null: it is open. */
export async function closedServer(q: Queryable): Promise<{ backupFrom: string; people: PersonWithAccess[] } | null> {
  const closed = await q.query('SELECT value FROM settings WHERE key = $1', [CLOSED_SETTING]);
  if (!closed.rows[0]) return null;
  const { rows } = await q.query(
    `SELECT id, username, display_name, role, disabled_at IS NOT NULL AS disabled,
       ARRAY(SELECT s.name || ' (' || m.role || ')' FROM memberships m JOIN spaces s ON s.id = m.space_id
             WHERE m.user_id = u.id AND s.kind <> 'personal' ORDER BY s.name) AS workspaces
     FROM users u ORDER BY role, LOWER(username)`
  );
  return {
    backupFrom: String(closed.rows[0]['value']),
    people: rows.map((r) => ({ id: r.id, username: r.username, displayName: r.display_name, role: r.role, disabled: r.disabled, workspaces: r.workspaces }))
  };
}

export interface Opening {
  administrator: string;
  /** Hash of the new password of this administrator. */
  hash: string;
  /** Somebody else made up the password, so it has to be replaced at the first sign-in. */
  given: boolean;
  disable: string[];
  /** Everybody else chooses a new password with the old one, because it may have become known since. Passkeys and mail addresses go. */
  askEverybody: boolean;
}

/** Lets people in again after a restore. All of it, or nothing. */
export async function openRestored(tx: Queryable, o: Opening): Promise<void> {
  await tx.query('SELECT 1 FROM settings WHERE key = $1 FOR UPDATE', [CLOSED_SETTING]);
  const closed = await closedServer(tx);
  if (!closed) throw new RescueError('This server is open already.');
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  if (o.disable.some((d) => same(d, o.administrator))) throw new RescueError('The administrator who opens the server cannot be disabled.');
  for (const name of [o.administrator, ...o.disable]) {
    if (!closed.people.some((p) => same(p.username, name))) throw new RescueError(`There is no account "${name}".`);
  }
  if (closed.people.find((p) => same(p.username, o.administrator))!.role !== 'admin') throw new RescueError(`"${o.administrator}" is no administrator.`);
  await resetWithin(tx, o.administrator, o.hash);
  if (o.askEverybody) {
    // Passkeys and mail addresses are ways past the password. What somebody removed since the backup is back as well.
    await tx.query('UPDATE users SET password_given = TRUE, email = NULL');
    await tx.query('DELETE FROM passkeys');
  }
  await tx.query('UPDATE users SET password_given = $2 WHERE LOWER(username) = LOWER($1)', [o.administrator, o.given]);
  await tx.query('UPDATE users SET disabled_at = COALESCE(disabled_at, NOW()) WHERE LOWER(username) = ANY($1::text[])', [o.disable.map((d) => d.toLowerCase())]);
  await tx.query(`DELETE FROM settings WHERE key IN ($1, 'restore_browser')`, [CLOSED_SETTING]);
  await tx.query(`INSERT INTO audit_events (user_id, action, target) VALUES (NULL, 'server.opened_after_restore', $1)`, [
    `backup of ${closed.backupFrom}${o.disable.length ? `, disabled: ${o.disable.join(', ')}` : ''}`
  ]);
}

export async function openServer(pool: Pool, administrator: string, disable: string[]): Promise<{ password: string }> {
  const password = readableCode(4);
  const hash = await hashPassword(password);
  await inTransaction(pool, (tx) => openRestored(tx, { administrator, hash, given: true, disable, askEverybody: true }));
  return { password };
}

/** Files that the database does not know. With `accept`, those that the server has found until now may go after their week. */
export async function unknownFiles(pool: Pool, accept: boolean): Promise<{ count: number; since: Date | null }> {
  return inTransaction(pool, async (tx) => {
    const { rows } = await tx.query('SELECT COUNT(*) AS n, MIN(seen_at) AS since FROM leftovers');
    const count = Number(rows[0]!['n']);
    if (accept && count) {
      await tx.query('INSERT INTO settings (key, value) VALUES ($1, NOW()::text) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [LEFTOVERS_ACCEPTED]);
      await tx.query(`INSERT INTO audit_events (user_id, action, target) VALUES (NULL, 'files.unknown_accepted', $1)`, [`${count} files`]);
    }
    return { count, since: (rows[0]!['since'] as Date | null) ?? null };
  });
}
