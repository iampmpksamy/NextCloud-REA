import { Pool } from 'pg';
import { MIGRATIONS } from './migrations';
import { migrateDown, migrateUp } from './migrator';

/** Usage: node apps/api/dist/database/migrate.js up | down <id>. Back up the database before "down". */
async function main(): Promise<void> {
  const [command, target] = process.argv.slice(2);
  const connectionString = process.env['DATABASE_URL']?.trim();
  if (!connectionString) throw new Error('DATABASE_URL is not set.');
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 4000 });
  try {
    if (command === 'up') {
      console.log('Applied:', await migrateUp(pool));
    } else if (command === 'down' && /^\d+$/.test(target ?? '') && Number(target) < MIGRATIONS.length) {
      console.log('Reverted:', await migrateDown(pool, Number(target)));
    } else {
      throw new Error('Usage: migrate up | down <target id>');
    }
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'Migration failed');
  process.exit(1);
});
