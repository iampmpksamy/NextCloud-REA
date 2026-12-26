import { Pool } from 'pg';
import { refuseNetworkFolder } from '../common/network-folder';
import { MIGRATIONS } from './migrations';
import { migrateDown, migrateUp } from './migrator';
import { copyBeforeUpgrade, restoreSnapshot, writeSnapshot } from './snapshot';

/** Usage: node apps/api/dist/database/migrate.js up | down <id> | restore <file>. Both ways copy the database into DATA_DIR first. */
function dataDir(): string {
  const dir = process.env['DATA_DIR']?.trim();
  if (!dir) throw new Error('Set DATA_DIR, so that the database can be copied there first.');
  return dir;
}

async function main(): Promise<void> {
  const [command, target] = process.argv.slice(2);
  const connectionString = process.env['DATABASE_URL']?.trim();
  if (!connectionString && !process.env['PGHOST']) throw new Error('Set DATABASE_URL, or PGHOST and its companions.');
  const pool = new Pool({ ...(connectionString ? { connectionString } : {}), connectionTimeoutMillis: 4000 });
  try {
    if (command === 'up') {
      await refuseNetworkFolder(dataDir());
      console.log('Applied:', await migrateUp(pool, MIGRATIONS, copyBeforeUpgrade(dataDir(), console.log)));
    } else if (command === 'down' && /^\d+$/.test(target ?? '') && Number(target) < MIGRATIONS.length) {
      const client = await pool.connect();
      console.log('Copy:', await writeSnapshot(client, dataDir(), MIGRATIONS.length).finally(() => client.release()));
      console.log('Reverted:', await migrateDown(pool, Number(target)));
    } else if (command === 'restore' && target) {
      console.log(`Restored ${await restoreSnapshot(pool, target)} rows. Everybody has to sign in again.`);
      console.log('Passwords, roles and disabled accounts are those of the copy. Check them before you let people in.');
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
