import type { Queryable } from '../../database/database.service';

/**
 * Beside the running server there can be two more states of it, each in its own schema of the same
 * database: a copy restored from a backup, and the server as it was before a copy replaced it.
 * Content on disk is stored once for all of them, so it is deleted only when none names it.
 */
export type Side = 'copy' | 'replaced';
export const SCHEMA: Record<Side, string> = { copy: 'restored_copy', replaced: 'replaced_server' };

/** For everything that adds, moves or deletes the content with this checksum. Ends with the transaction. */
export async function lockHash(tx: Queryable, hash: string): Promise<void> {
  await tx.query('SELECT pg_advisory_xact_lock($1::bit(64)::bigint)', [BigInt(`0x${hash.slice(0, 16)}`).toString(2).padStart(64, '0')]);
}

/** Of these, what neither the running server nor another state of it names, and no upload that is being finished. */
export async function namedNowhere(q: Queryable, hashes: string[]): Promise<string[]> {
  const places = ['public'];
  for (const side of ['copy', 'replaced'] as const) {
    const there = await q.query('SELECT to_regclass($1) IS NOT NULL AS yes', [`${SCHEMA[side]}.blobs`]);
    if (there.rows[0]!['yes']) places.push(SCHEMA[side]);
  }
  const { rows } = await q.query(
    `SELECT h.hash FROM unnest($1::text[]) AS h(hash)
     WHERE NOT EXISTS (SELECT 1 FROM uploads u WHERE u.sealed_hash = h.hash AND u.result IS NULL)
       ${places.map((p) => `AND NOT EXISTS (SELECT 1 FROM ${p}.blobs b WHERE b.hash = h.hash)`).join(' ')}`,
    [hashes]
  );
  return rows.map((r) => String(r['hash']));
}

/** Call it while holding BACKUP_LOCK, also shared: without it a schema could appear or go in between. */
export async function neededElsewhere(tx: Queryable, hash: string, except?: Side): Promise<boolean> {
  for (const side of ['copy', 'replaced'] as const) {
    if (side === except) continue;
    const there = await tx.query('SELECT to_regclass($1) IS NOT NULL AS yes', [`${SCHEMA[side]}.blobs`]);
    if (!there.rows[0]!['yes']) continue;
    if ((await tx.query(`SELECT 1 FROM ${SCHEMA[side]}.blobs WHERE hash = $1`, [hash])).rowCount) return true;
  }
  return false;
}
