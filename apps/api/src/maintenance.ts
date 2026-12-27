import { Pool } from 'pg';
import { administrators, closedServer, forgetServerKey, openServer, resetAccount, unknownFiles } from './maintenance/rescue';

const USAGE = `Usage, on the server machine:
  docker compose exec api node apps/api/dist/maintenance.js reset-account <username>
      New password; second factor, passkeys and mail address removed; signed out everywhere.
  docker compose exec api node apps/api/dist/maintenance.js open-server [<administrator>] [--disable name,name]
      After a restore: shows who has access, then lets people in.
  docker compose exec api node apps/api/dist/maintenance.js unknown-files [--delete]
      How many files on the disk the database does not know. --delete: they may go after their week.
  docker compose stop api
  docker compose run --rm api node apps/api/dist/maintenance.js new-server-key
  docker compose up -d
      Only if the file "server-key" is lost for good. Turns off every second factor and the mail server.`;

async function main(): Promise<void> {
  const [command, name, ...more] = process.argv.slice(2);
  const connectionString = process.env['DATABASE_URL']?.trim();
  if (!connectionString && !process.env['PGHOST']) throw new Error('Set DATABASE_URL, or PGHOST and its companions.');
  const pool = new Pool({ ...(connectionString ? { connectionString } : {}), connectionTimeoutMillis: 4000 });
  try {
    if (command === 'reset-account' && name) {
      const { password, wasDisabled, removedEmail } = await resetAccount(pool, name);
      console.log(`New password for ${name}: ${password}`);
      if (wasDisabled) console.log('The account was disabled. It is enabled again.');
      if (removedEmail) console.log(`The mail address ${removedEmail} was removed. Add it again only if it is yours.`);
      console.log('Sign in with it; you choose your own at once. Then turn the second factor on again.');
    } else if (command === 'open-server' && name) {
      const at = more.indexOf('--disable');
      const { password } = await openServer(pool, name, at < 0 ? [] : (more[at + 1] ?? '').split(',').filter(Boolean));
      console.log(`The server is open. New password for ${name}: ${password}`);
      console.log('Everybody else signs in with the old password once and chooses a new one.');
    } else if (command === 'open-server') {
      const closed = await closedServer(pool);
      if (!closed) return console.log('This server is open.');
      console.log(`Restored from the backup of ${closed.backupFrom}. Rights that were withdrawn later are back:\n`);
      for (const p of closed.people) {
        console.log(`  ${p.role === 'admin' ? 'ADMINISTRATOR ' : 'member        '} ${p.username} (${p.displayName})${p.disabled ? ', disabled' : ''}${p.workspaces.length ? `: ${p.workspaces.join(', ')}` : ''}`);
      }
      console.log('\nThen: open-server <your administrator> [--disable name,name]');
    } else if (command === 'unknown-files') {
      const accept = [name, ...more].includes('--delete');
      const { count, since } = await unknownFiles(pool, accept);
      if (!count) console.log('There are none.');
      else {
        console.log(`${count} files, the first found on ${since!.toISOString().slice(0, 10)}.`);
        console.log(accept ? 'Each is deleted when the running server has found it on seven days.' : 'If the database is an older one, stop the server and put the right one back. If they may go: unknown-files --delete');
      }
    } else if (command === 'new-server-key') {
      const dataDir = process.env['DATA_DIR']?.trim();
      if (!dataDir) throw new Error('Set DATA_DIR.');
      const { secondFactors } = await forgetServerKey(pool, dataDir);
      console.log(`Done. The next start makes a new key. Second factors turned off: ${secondFactors}. If backups were set up: make a new recovery key in Administration, Backup, and keep the old one.`);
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
