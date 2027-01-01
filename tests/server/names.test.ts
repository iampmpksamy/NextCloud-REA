import cases from '../../crates/sync-contracts/name-cases.json';
import { splitConflictName } from '@dainas/shared-types';
import { expect, it } from 'vitest';
import { MIGRATIONS } from '../../apps/api/src/database/migrations';
import { nameKey } from '../../apps/api/src/modules/files/files.service';
import { call, names, put } from '../helpers/machine';
import { startServer } from '../helpers/test-server';

it('knows which names are one name on Windows, by the same list as the sync program', () => {
  for (const [a, b] of cases.sameKey) expect(nameKey(a!), `${a} | ${b}`).toBe(nameKey(b!));
  for (const [a, b] of cases.otherKey) expect(nameKey(a!), `${a} | ${b}`).not.toBe(nameKey(b!));
});

it('knows the names of second versions by the same list as the sync program', () => {
  for (const [name, parts] of cases.secondVersion as Array<[string, [string, string] | null]>) {
    expect(splitConflictName(name), name).toEqual(parts && { name: parts[0], device: parts[1] });
  }
});

it('does not let two of them lie side by side, and gives numbers to those from before', async () => {
  const server = await startServer({ people: ['admin', 'tom'] });
  try {
    const tom = await server.signIn('tom');
    const { pool } = server.storage;
    const folder = (name: string) => call(tom, 'post', '/files/folders', { parentId: null, name });
    await put(tom, 'report.txt', 'one');
    expect((await folder('Report.txt. ').expect(409)).body.code).toBe('NAME_TAKEN');
    await folder('...').expect(201);
    await folder('a:b').expect(201); // Allowed: the app for Windows finds a way

    // As they were stored by 0.3.0
    const up = MIGRATIONS.find((m) => m.name === 'names_for_every_system')!;
    await pool.query(up.down);
    const { rows: [space] } = await pool.query('SELECT id, revision FROM spaces WHERE person_id = $1', [tom.id]);
    const old = (name: string, more = '') =>
      pool.query(`INSERT INTO nodes (space_id, name, name_key, kind, revision, created_at ${more && ', trashed_at'}) VALUES ($1, $2::text, lower($2::text), 'folder', 1, clock_timestamp() ${more})`, [space.id, name]);
    for (const n of ['report.txt.', 'report.txt ', 'Single.', 'report.txt (2)', `${'x'.repeat(253)}`, `${'x'.repeat(253)}. `]) await old(n);
    await old('report.txt..', ', NOW()');
    await pool.query(up.up);
    const all = await names(tom);
    expect(all).toEqual(['...', 'a:b', 'report.txt', 'report.txt (2)', 'report.txt (3)', 'report.txt (4)', 'Single.', 'x'.repeat(253), `${'x'.repeat(251)} (2)`].sort());
    // Devices hear of the new names
    const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM nodes WHERE revision > $1 AND name ~ '[(][0-9][)]$'`, [space.revision]);
    expect(rows[0].n).toBe(3);
    const { rows: keys } = await pool.query('SELECT name, name_key FROM nodes WHERE purged_at IS NULL');
    for (const k of keys) expect(k.name_key).toBe(nameKey(k.name));
  } finally {
    await server.close();
  }
});
