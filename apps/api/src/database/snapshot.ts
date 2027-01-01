import crypto from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import type { Pool, PoolClient } from 'pg';
import { readServerKey, SERVER_KEY_FILE, serverKeyId } from '../common/server-key';
import { MIGRATIONS, type Migration } from './migrations';
import { migrateUp, type UpgradeHooks } from './migrator';

/**
 * A copy of all rows, taken before the schema changes. It is no backup: it has no files, and it lies
 * on the same disk. It undoes an upgrade that went wrong, as long as no file was deleted for good since.
 *
 * Format: gzip, one JSON value per line. {"dainas":1,"version":n}, then {"table":"…"} followed by its
 * rows, and {"end":true,"rows":n} as proof that the copy is complete.
 */
const FOLDER = 'before-upgrades';
const KEEP = 5;
/** Marks the copy of an upgrade that has not succeeded yet. */
const PENDING = '.pending';
const BATCH = 2000;
/** Can be made again from the files, or means nothing half an hour later. Without them a backup is much smaller. */
const DERIVED = ['leftovers', 'locks', 'pictures', 'texts'];
const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Tables of the schema this connection works in, in an order in which rows can be inserted. Deferred references do not matter here. */
export async function tablesInOrder(client: PoolClient): Promise<string[]> {
  const { rows: tables } = await client.query<{ name: string }>(
    `SELECT relname AS name FROM pg_class WHERE relnamespace = current_schema()::regnamespace AND relkind = 'r'
       AND relname <> 'schema_migrations' ORDER BY relname`
  );
  const { rows: refs } = await client.query<{ child: string; parent: string }>(
    `SELECT c.relname AS child, p.relname AS parent FROM pg_constraint k
       JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class p ON p.oid = k.confrelid
     WHERE k.contype = 'f' AND NOT k.condeferrable AND k.conrelid <> k.confrelid AND c.relnamespace = current_schema()::regnamespace`
  );
  const ordered: string[] = [];
  let left = tables.map((t) => t.name);
  while (left.length) {
    const next = left.filter((t) => !refs.some((r) => r.child === t && left.includes(r.parent)));
    if (!next.length) throw new Error(`Tables refer to each other in a circle: ${left.join(', ')}`);
    ordered.push(...next);
    left = left.filter((t) => !next.includes(t));
  }
  return ordered;
}

/** All rows as text. Needs a transaction that sees one moment in time. */
export async function* snapshotLines(client: PoolClient, version: number): AsyncGenerator<string> {
  yield `${JSON.stringify({ dainas: 1, version })}\n`;
  let count = 0;
  for (const table of (await tablesInOrder(client)).filter((t) => !DERIVED.includes(t))) {
    yield `${JSON.stringify({ table })}\n`;
    await client.query(`DECLARE snapshot_rows NO SCROLL CURSOR FOR SELECT row_to_json(t)::text AS row FROM ${quote(table)} t`);
    for (;;) {
      const { rows } = await client.query<{ row: string }>(`FETCH ${BATCH} FROM snapshot_rows`);
      if (!rows.length) break;
      count += rows.length;
      yield rows.map((r) => `${r.row}\n`).join('');
    }
    await client.query('CLOSE snapshot_rows');
  }
  yield `${JSON.stringify({ end: true, rows: count })}\n`;
}

export async function writeSnapshot(client: PoolClient, dataDir: string, version: number): Promise<string> {
  const dir = path.join(dataDir, FOLDER);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `${stamp}-version-${version}-${crypto.randomBytes(3).toString('hex')}.jsonl.gz`);
  // One moment in time, even while another process still writes.
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await pipeline(Readable.from(snapshotLines(client, version)), createGzip(), createWriteStream(`${file}.part`, { mode: 0o600, flush: true }));
  } catch (err) {
    await fs.rm(`${file}.part`, { force: true });
    throw err;
  } finally {
    await client.query('ROLLBACK');
  }
  await fs.rename(`${file}.part`, file);
  const old = (await fs.readdir(dir)).filter((f) => f.endsWith('.jsonl.gz')).sort();
  for (const name of old.slice(0, -KEEP)) await fs.rm(path.join(dir, name), { force: true });
  return file;
}

/**
 * One copy per upgrade. If an upgrade fails half way and the server starts again and again, the
 * copy from before the first attempt is the one that counts, so no other is made.
 */
export function copyBeforeUpgrade(dataDir: string, say: (text: string) => void): UpgradeHooks {
  const dir = path.join(dataDir, FOLDER);
  const pending = async () => (await fs.readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith(PENDING));
  return {
    before: async (client, version) => {
      const [first] = await pending();
      if (first) return say(`Trying the upgrade again. The copy from before it is ${path.join(dir, first)}`);
      const file = await writeSnapshot(client, dataDir, version);
      // Without its key, the secrets in the copy could not be read.
      const key = await readServerKey(dataDir);
      if (key) {
        await fs.copyFile(path.join(dataDir, SERVER_KEY_FILE), path.join(dir, `${SERVER_KEY_FILE}-${serverKeyId(key)}`));
      }
      await fs.rename(file, `${file}${PENDING}`);
      say(`Upgrading the database. A copy of it is in ${file}`);
    },
    done: async () => {
      for (const name of await pending()) await fs.rename(path.join(dir, name), path.join(dir, name.slice(0, -PENDING.length)));
    }
  };
}

/** For the state that a restored server starts in. Runs in the transaction that brings the rows. */
export type AfterRestore = (client: PoolClient) => Promise<void>;

/** Puts a copy into an empty database, with the schema it had then. */
export async function restoreSnapshot(pool: Pool, file: string, migrations: readonly Migration[] = MIGRATIONS): Promise<number> {
  const { rows: found } = await pool.query(`SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' LIMIT 1`);
  if (found.length) throw new Error('This database is not empty. Restore into a new, empty one.');

  const reader = readline.createInterface({ input: createReadStream(file).pipe(createGunzip()), crlfDelay: Infinity });
  try {
    return await restoreRows(pool, reader[Symbol.asyncIterator](), migrations, async (client) => {
      // The server makes a new one when it starts. Devices that saw more than this copy then compare everything.
      await client.query(`DELETE FROM settings WHERE key = 'generation'`);
    });
  } finally {
    reader.close();
  }
}

/** The lines of `snapshotLines` into an empty database. All rows or none. */
export async function restoreRows(
  pool: Pool,
  input: AsyncIterator<string>,
  migrations: readonly Migration[] = MIGRATIONS,
  after?: AfterRestore,
  /** Requests may have written something into the new, empty tables. It must not get in the way. */
  clear = false
): Promise<number> {
  const head = JSON.parse((await input.next()).value ?? 'null') as { dainas?: number; version?: number } | null;
  if (head?.dainas !== 1 || !head.version) throw new Error('This file is no copy of a 6DAiNAS database.');
  if (head.version > migrations.length) throw new Error('This copy was made by a newer version. Install that version first.');
  await migrateUp(pool, migrations.filter((m) => m.id <= head.version!));

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (clear) {
      const all = (await tablesInOrder(client)).map(quote).join(', ');
      await client.query(`LOCK TABLE ${all} IN ACCESS EXCLUSIVE MODE`);
      if ((await client.query('SELECT 1 FROM users LIMIT 1')).rowCount) throw new Error('Somebody has set up this server meanwhile. Nothing was restored.');
      await client.query(`TRUNCATE ${all}`);
    }
    await client.query('CREATE TEMP TABLE incoming (row JSON) ON COMMIT DROP');
    let table: string | null = null;
    let batch: string[] = [];
    let count = 0;
    let complete = false;
    const flush = async () => {
      if (batch.length) await client.query('INSERT INTO incoming SELECT unnest($1::text[])::json', [batch]);
      batch = [];
    };
    const finishTable = async () => {
      await flush();
      if (table) {
        const t = quote(table);
        // One statement per table, so that rows may refer to each other.
        await client.query(`INSERT INTO ${t} OVERRIDING SYSTEM VALUE SELECT r.* FROM incoming, json_populate_record(NULL::${t}, row) r`);
        const { rows: ids } = await client.query<{ name: string }>(
          `SELECT attname AS name FROM pg_attribute WHERE attrelid = $1::regclass AND attidentity <> ''`,
          [t]
        );
        for (const { name } of ids) {
          await client.query(
            `SELECT setval(pg_get_serial_sequence($1, $2), COALESCE(MAX(${quote(name)}), 0) + 1, false) FROM ${t}`,
            [t, name]
          );
        }
      }
      await client.query('TRUNCATE incoming');
    };
    for (let line = await input.next(); !line.done; line = await input.next()) {
      const mark = /^\{"(?:table|end)":/.test(line.value) ? (JSON.parse(line.value) as { table?: string; end?: true; rows?: number }) : null;
      if (mark?.end) {
        await finishTable();
        complete = mark.rows === count;
        break;
      }
      if (mark && Object.keys(mark).length === 1) {
        await finishTable();
        table = mark.table!;
      } else {
        batch.push(line.value);
        count += 1;
        if (batch.length >= BATCH) await flush();
      }
    }
    if (!complete) throw new Error('This copy is not complete. Nothing was restored.');
    // Somebody may have been signed out since: nobody stays signed in.
    await client.query('DELETE FROM device_logins');
    await client.query('DELETE FROM tickets');
    await client.query('DELETE FROM sessions');
    if ((await tablesInOrder(client)).includes('app_passwords')) await client.query('DELETE FROM app_passwords'); // Older copies have none
    // What was beside that server is not part of a copy of its database
    await client.query(`DELETE FROM settings WHERE key IN ('restored_copy', 'replaced_server', 'restore_tested')`);
    await after?.(client);
    await client.query('COMMIT');
    return count;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
