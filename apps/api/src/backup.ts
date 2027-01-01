import { createInterface } from 'node:readline/promises';
import { Pool } from 'pg';
import { Backup } from './modules/backup/backup';
import { inWords, placeFromEnv } from './modules/backup/place-from-env';
import { listBackups } from './modules/backup/repository';

const USAGE = `Usage: docker compose exec worker node apps/api/dist/backup.js <command>
(docker compose run --rm worker … for "restore")
  use-disk [--same-disk] [--continue]
                           Remember the disk under BACKUP_FOLDER, or the S3 storage, as the place for backups.
                           --continue: the old machine is gone, go on with its backups
  new-key                  Make a recovery key. It is shown once
  confirm-key <last group> Prove that you have saved it
  create                   Back up now, while the server runs
  list                     Show the backups on the disk
  remove <name>            Remove one backup, and what only it needed
  check [name]             Read every file of a backup again and compare it. Without a name: the newest
  restore [name] [--without-damaged]
                           Bring everything back onto an empty server. Asks for the recovery key`;

/** Not as an argument: those can be read by other programs on the machine. */
async function askForKey(): Promise<string> {
  const given = process.env['RECOVERY_KEY']?.trim();
  if (given) return given;
  const ask = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await ask.question('Recovery key: ');
  } finally {
    ask.close();
  }
}

async function main(): Promise<void> {
  const flags = process.argv.slice(2).filter((w) => w.startsWith('--'));
  const words = process.argv.slice(2).filter((w) => !w.startsWith('--'));
  const withoutDamaged = flags.includes('--without-damaged');
  const [command, argument] = words;
  const connectionString = process.env['DATABASE_URL']?.trim();
  if (!connectionString && !process.env['PGHOST']) throw new Error('Set DATABASE_URL, or PGHOST and its companions.');
  const dataDir = process.env['DATA_DIR']?.trim();
  if (!dataDir) throw new Error('Set DATA_DIR.');
  const place = placeFromEnv(process.env, (process.env['ALLOWED_PRIVATE_HOSTS'] ?? '').split(',').map((h) => h.trim()).filter(Boolean));
  const pool = new Pool({ ...(connectionString ? { connectionString } : {}), connectionTimeoutMillis: 4000 });
  pool.on('error', () => undefined);
  const backup = new Backup(pool, dataDir, place);
  const newest = async () => {
    const [first] = await listBackups(place);
    if (!first) throw new Error(`There is no backup in ${place.label}.`);
    return first.name;
  };
  try {
    switch (command) {
      case 'use-disk':
        await backup.useTarget(flags.includes('--same-disk'), flags.includes('--continue'));
        console.log(`Backups go to ${place.label} from now on.`);
        break;
      case 'new-key': {
        const { number, key } = await backup.newKey();
        console.log(`Recovery key number ${number}:\n\n  ${key}\n`);
        console.log('Write it down and keep it away from this server. Without it, nobody can read the backups, and nobody can help you.');
        console.log(`Then run: confirm-key ${'x'.repeat(4)}   with the last group of the key`);
        if (number > 1) console.log(`Older backups still need their own key.`);
        break;
      }
      case 'confirm-key':
        await backup.confirmKey(argument ?? '');
        console.log('The key is confirmed. Backups can start.');
        break;
      case 'create': {
        const { name, report } = await backup.create(console.log);
        console.log(`Backup ${name}: ${report.files} files, ${(report.bytes / 1e6).toFixed(1)} MB, ${report.copied} new, ${report.seconds} s.`);
        if (report.unreadable.length) {
          console.log(`NOT COMPLETE. ${report.unreadable.length} files could not be read on the server:\n${report.unreadable.join('\n')}`);
          process.exitCode = 3;
        }
        break;
      }
      case 'list':
        for (const b of await listBackups(place)) console.log(`${b.name}   key ${b.keyNumber}   server ${b.server}`);
        break;
      case 'remove':
        await backup.remove([argument ?? '']);
        console.log('Removed.');
        break;
      case 'check': {
        const name = argument ?? (await newest());
        const { files, damaged, listDamaged } = await backup.check(name, process.env['RECOVERY_KEY']);
        if (listDamaged) {
          console.log(`WORTHLESS: the list of ${name} is damaged. It cannot be restored.`);
          process.exitCode = 3;
          break;
        }
        console.log(damaged.length ? `DAMAGED: ${damaged.length} of ${files} files in ${name}. The next backup copies them again.` : `${name} is complete: ${files} files compared.`);
        if (damaged.length) process.exitCode = 3;
        break;
      }
      case 'restore': {
        const name = argument ?? (await newest());
        const { files, rows, missing, head } = await backup.restore(name, await askForKey(), console.log, { withoutDamaged });
        console.log(`Restored ${files} files and ${rows} rows, as of ${head.createdAt}.`);
        if (missing.length) console.log(`${missing.length} files are missing because the backup is damaged. Opening them gives an error.`);
        console.log('Nobody can sign in yet: people may have lost rights since that day. Start the server, then see who has access and open it:');
        console.log('  docker compose exec api node apps/api/dist/maintenance.js open-server');
        break;
      }
      default:
        console.log(USAGE);
        process.exitCode = 2;
    }
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? inWords(process.env['BACKUP_S3_BUCKET'] ? 's3' : 'disk', err.message) : 'The command failed.');
  process.exit(1);
});
