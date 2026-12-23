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

/** Applies every missing migration. Refuses a database that is newer than this code. */
export function migrateUp(
  pool: Pool,
  migrations: readonly Migration[] = MIGRATIONS,
  /** Called before an existing database is changed. If it fails, nothing is changed. */
  beforeUpgrade?: (client: PoolClient, version: number) => Promise<void>
): Promise<number[]> {
  return withLock(pool, async (client) => {
    const done = await appliedIds(client);
    const newest = migrations.at(-1)?.id ?? 0;
    if (done.some((id) => id > newest)) {
      throw new Error(`Database schema is newer (${Math.max(...done)}) than this API supports (${newest}).`);
    }
    const applied: number[] = [];
    if (done.length && migrations.some((m) => !done.includes(m.id))) await beforeUpgrade?.(client, Math.max(...done));
    for (const m of migrations) {
      if (done.includes(m.id)) continue;
      await runStep(client, m.up, () =>
        client.query('INSERT INTO schema_migrations (id, name) VALUES ($1, $2)', [m.id, m.name])
      );
      applied.push(m.id);
    }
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
