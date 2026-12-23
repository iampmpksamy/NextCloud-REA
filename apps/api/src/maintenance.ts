import { Pool } from 'pg';
import { administrators, forgetServerKey, resetAccount } from './maintenance/rescue';

const USAGE = `Usage, on the server machine:
  docker compose exec api node apps/api/dist/maintenance.js reset-account <username>
      New password, second factor and passkeys off, signed out everywhere.
  docker compose run --rm api node apps/api/dist/maintenance.js new-server-key
      Only if the file "server-key" is lost for good. Turns off every second factor and the mail server.`;

async function main(): Promise<void> {
  const [command, name] = process.argv.slice(2);
  const connectionString = process.env['DATABASE_URL']?.trim();
  if (!connectionString && !process.env['PGHOST']) throw new Error('Set DATABASE_URL, or PGHOST and its companions.');
  const pool = new Pool({ ...(connectionString ? { connectionString } : {}), connectionTimeoutMillis: 4000 });
  try {
    if (command === 'reset-account' && name) {
      const { password, wasDisabled } = await resetAccount(pool, name);
      console.log(`New password for ${name}: ${password}`);
      if (wasDisabled) console.log('The account was disabled. It is enabled again.');
      console.log('Sign in and change it at once. Then turn the second factor on again.');
    } else if (command === 'new-server-key') {
      const dataDir = process.env['DATA_DIR']?.trim();
      if (!dataDir) throw new Error('Set DATA_DIR.');
      const { secondFactors } = await forgetServerKey(pool, dataDir);
      console.log(`Done. The next start makes a new key. Second factors turned off: ${secondFactors}.`);
    } else {
      console.log(USAGE);
      if (command === 'reset-account') console.log(`\nAdministrators: ${(await administrators(pool)).join(', ') || 'none'}`);
      process.exitCode = 2;
    }
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'The command failed.');
  process.exit(1);
});
