import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, type Migration } from '../../apps/api/src/database/migrations';
import { migrateUp } from '../../apps/api/src/database/migrator';
import { copyBeforeUpgrade, restoreSnapshot, writeSnapshot } from '../../apps/api/src/database/snapshot';
import { createStorage, startServer, type TestStorage } from '../helpers/test-server';

const next: Migration = {
  id: MIGRATIONS.length + 1,
  name: 'harmful',
  up: 'DELETE FROM preferences; UPDATE nodes SET name = \'broken\'; ALTER TABLE users ADD COLUMN extra TEXT;',
  down: ''
};
const content = async (pool: Pool) => {
  const { rows } = await pool.query<{ t: string }>(
    `SELECT relname AS t FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname <> 'schema_migrations' ORDER BY 1`
  );
  const all: Record<string, unknown> = {};
  for (const { t } of rows) all[t] = (await pool.query(`SELECT row_to_json(x)::text AS r FROM ${t} x ORDER BY 1`)).rows;
  return all;
};

describe('Upgrades', () => {
  it('copies the database first, and the copy brings back exactly what was there', async () => {
    const server = await startServer({ people: ['admin', 'tom'] });
    const spare: TestStorage = await createStorage();
    try {
      const { pool, dataDir } = server.storage;
      const tom = await server.signIn('tom');
      const write = (url: string, body: object) => tom.agent.post(`/api/v1${url}`).set('X-CSRF-Token', tom.csrf).send(body);
      // Rows that refer to each other, odd characters, and numbers beyond the reach of JavaScript
      let parentId: string | null = null;
      for (const name of ['a', 'b "quoted" {"table":"users"}', 'ü😀\u2028']) {
        parentId = (await write('/files/folders', { parentId, name }).expect(201)).body.id as string;
      }
      await pool.query(`UPDATE spaces SET quota_bytes = 9007199254740993`);
      await pool.query(`INSERT INTO audit_events (action, target) SELECT 'bulk', '\\ {"end":true} ' || n FROM generate_series(1, 4500) n`);
      const before = await content(pool);

      let file = '';
      await migrateUp(pool, [...MIGRATIONS, next], {
        before: async (client, version) => {
          expect(version).toBe(MIGRATIONS.length);
          file = await writeSnapshot(client, dataDir, version);
        }
      });
      expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
      expect(await content(pool)).not.toEqual(before);

      await restoreSnapshot(spare.pool, file);
      // Everything except the sessions: somebody may have been signed out since
      expect(before['sessions']).toHaveLength(3); // Setup, and one sign-in each
      // And without the generation: the server gets a new one, so that devices compare everything
      const settings = (before['settings'] as Array<{ r: string }>).filter(({ r }) => !r.includes('"generation"'));
      expect(before['settings']).toHaveLength(settings.length + 1);
      expect(await content(spare.pool)).toEqual({ ...before, settings, sessions: [], device_logins: [] });
      // New rows continue after the old numbers
      const last = Number((await pool.query('SELECT MAX(id) AS id FROM audit_events')).rows[0].id);
      const added = await spare.pool.query(`INSERT INTO audit_events (action) VALUES ('x') RETURNING id`);
      expect(Number(added.rows[0].id)).toBe(last + 1);
      await expect(restoreSnapshot(spare.pool, file)).rejects.toThrow(/not empty/);
    } finally {
      await server.close();
      await spare.remove();
    }
  });

  it('keeps the copy from before the first attempt, however often a failing upgrade starts again', async () => {
    const server = await startServer({ people: ['admin'] });
    try {
      const { pool, dataDir } = server.storage;
      const dir = path.join(dataDir, 'before-upgrades');
      const hooks = copyBeforeUpgrade(dataDir, () => undefined);
      const broken: Migration = { id: next.id + 1, name: 'broken', up: 'SELECT * FROM nowhere', down: '' };
      for (let start = 0; start < 7; start += 1) {
        await expect(migrateUp(pool, [...MIGRATIONS, next, broken], hooks)).rejects.toThrow(/nowhere/);
      }
      const copies = async () => (await fs.readdir(dir)).filter((f) => !f.startsWith('server-key-'));
      // Its key lies beside it: without it, the secrets in the copy could not be read
      const keys = (await fs.readdir(dir)).filter((f) => f.startsWith('server-key-'));
      expect(keys).toHaveLength(1);
      expect(await fs.readFile(path.join(dir, keys[0]!), 'utf8')).toBe(await fs.readFile(path.join(dataDir, 'server-key'), 'utf8'));
      const [copy, ...others] = await copies();
      expect(others).toEqual([]);
      expect(copy).toMatch(new RegExp(`version-${MIGRATIONS.length}-.*\\.pending$`));

      await migrateUp(pool, [...MIGRATIONS, next, { ...broken, up: 'SELECT 1' }], hooks);
      expect(await copies()).toEqual([copy!.replace('.pending', '')]);
      // The next upgrade makes its own copy
      await migrateUp(pool, [...MIGRATIONS, next, { ...broken, up: 'SELECT 1' }, { ...broken, id: broken.id + 1, up: 'SELECT 2' }], hooks);
      expect(await copies()).toHaveLength(2);
    } finally {
      await server.close();
    }
  });

  it('refuses a database whose tables were made by another version of the same step', async () => {
    const storage = await createStorage();
    try {
      await migrateUp(storage.pool);
      await storage.pool.query('UPDATE schema_migrations SET fingerprint = NULL');
      await expect(startServer({ storage })).rejects.toThrow(/development version/);
    } finally {
      await storage.remove();
    }
  });

  it('changes nothing when the copy fails, and refuses an incomplete copy', async () => {
    const [server, spare] = await Promise.all([startServer({ people: ['admin'] }), createStorage()]);
    try {
      const { pool, dataDir } = server.storage;
      await expect(migrateUp(pool, [...MIGRATIONS, next], { before: () => Promise.reject(new Error('disk full')) })).rejects.toThrow('disk full');
      expect((await pool.query(`SELECT COUNT(*) AS n FROM schema_migrations`)).rows[0].n).toBe(String(MIGRATIONS.length));

      const client = await pool.connect();
      const files: string[] = [];
      for (let i = 0; i < 6; i += 1) files.push(await writeSnapshot(client, dataDir, MIGRATIONS.length));
      client.release();
      expect(await fs.readdir(path.join(dataDir, 'before-upgrades'))).toHaveLength(5); // The oldest one goes

      const lines = gunzipSync(await fs.readFile(files.at(-1)!)).toString().split('\n');
      const cut = path.join(dataDir, 'cut.jsonl.gz');
      await fs.writeFile(cut, gzipSync(lines.slice(0, -3).join('\n')));
      await expect(restoreSnapshot(spare.pool, cut)).rejects.toThrow(/not complete/);
      expect((await spare.pool.query('SELECT 1 FROM users')).rowCount).toBe(0);
    } finally {
      await server.close();
      await spare.remove();
    }
  });
});
