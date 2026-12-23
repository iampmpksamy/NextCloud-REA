import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { MIGRATIONS, type Migration } from './migrations';

/** Arbitrary constant: lets only one API process migrate at a time. */
const LOCK_KEY = 620_114_002;

async function withLock<T>(pool: Pool, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    try {
      await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )`);
      await client.query('ALTER TABLE schema_migrations ADD COLUMN IF NOT EXISTS fingerprint TEXT');
      return await work(client);
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => undefined);
    }
  } finally {
    client.release();
  }
}

async function appliedIds(client: PoolClient): Promise<number[]> {
  const res = await client.query<{ id: number }>('SELECT id FROM schema_migrations ORDER BY id');
  return res.rows.map((r) => r.id);
}

async function runStep(client: PoolClient, sql: string, record: () => Promise<unknown>): Promise<void> {
  await client.query('BEGIN');
  try {
    await client.query(sql);
    await record();
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  }
}

const fingerprint = (m: Migration) => crypto.createHash('sha256').update(m.up).digest('hex');

/** A development version may have created other tables under the same number. */
async function assertSameHistory(client: PoolClient, migrations: readonly Migration[]): Promise<void> {
  const { rows } = await client.query<{ id: number; fingerprint: string | null }>('SELECT id, fingerprint FROM schema_migrations');
  const other = rows.find((r) => migrations.some((m) => m.id === r.id && fingerprint(m) !== r.fingerprint));
  if (other) {
    throw new Error(
      `FATAL: This database was made by a development version (step ${other.id} differs). Use a new, empty database. Nothing was changed.`
    );
  }
}

export interface UpgradeHooks {
  /** Before an existing database is changed. If it fails, nothing is changed. */
  before?: (client: PoolClient, version: number) => Promise<void>;
  /** When nothing is left to do, also if a start before this one did the work. */
  done?: () => Promise<void>;
}

/** Applies every missing migration. Refuses a database that is newer than this code. */
export function migrateUp(
  pool: Pool,
  migrations: readonly Migration[] = MIGRATIONS,
  hooks: UpgradeHooks = {}
): Promise<number[]> {
  return withLock(pool, async (client) => {
    const done = await appliedIds(client);
    const newest = migrations.at(-1)?.id ?? 0;
    if (done.some((id) => id > newest)) {
      throw new Error(`Database schema is newer (${Math.max(...done)}) than this API supports (${newest}).`);
    }
    await assertSameHistory(client, migrations);
    const applied: number[] = [];
    if (done.length && migrations.some((m) => !done.includes(m.id))) await hooks.before?.(client, Math.max(...done));
    for (const m of migrations) {
      if (done.includes(m.id)) continue;
      await runStep(client, m.up, () =>
        client.query('INSERT INTO schema_migrations (id, name, fingerprint) VALUES ($1, $2, $3)', [m.id, m.name, fingerprint(m)])
      );
      applied.push(m.id);
    }
    await hooks.done?.();
    return applied;
  });
}

/** Reverts migrations above the target, newest first. */
export function migrateDown(
  pool: Pool,
  targetId: number,
  migrations: readonly Migration[] = MIGRATIONS
): Promise<number[]> {
  return withLock(pool, async (client) => {
    const done = await appliedIds(client);
    const reverted: number[] = [];
    for (const m of [...migrations].reverse()) {
      if (m.id <= targetId || !done.includes(m.id)) continue;
      await runStep(client, m.down, () => client.query('DELETE FROM schema_migrations WHERE id = $1', [m.id]));
      reverted.push(m.id);
    }
    return reverted;
  });
}
