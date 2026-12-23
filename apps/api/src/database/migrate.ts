import { Pool } from 'pg';
import { MIGRATIONS } from './migrations';
import { migrateDown, migrateUp } from './migrator';
import { restoreSnapshot } from './snapshot';

/** Usage: node apps/api/dist/database/migrate.js up | down <id> | restore <file>. Copy the database before "down". */
async function main(): Promise<void> {
  const [command, target] = process.argv.slice(2);
  const connectionString = process.env['DATABASE_URL']?.trim();
  if (!connectionString && !process.env['PGHOST']) throw new Error('Set DATABASE_URL, or PGHOST and its companions.');
  const pool = new Pool({ ...(connectionString ? { connectionString } : {}), connectionTimeoutMillis: 4000 });
  try {
    if (command === 'up') {
      console.log('Applied:', await migrateUp(pool));
    } else if (command === 'down' && /^\d+$/.test(target ?? '') && Number(target) < MIGRATIONS.length) {
      console.log('Reverted:', await migrateDown(pool, Number(target)));
    } else if (command === 'restore' && target) {
      console.log(`Restored ${await restoreSnapshot(pool, target)} rows.`);
    } else {
      throw new Error('Usage: migrate up | down <target id> | restore <file>');
    }
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'Migration failed');
  process.exit(1);
});
