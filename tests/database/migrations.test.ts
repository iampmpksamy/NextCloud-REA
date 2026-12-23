import crypto from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MetadataStoreService, hashSessionToken } from '../../apps/api/src/database/metadata-store.service';
import { MIGRATIONS } from '../../apps/api/src/database/migrations';
import { migrateDown, migrateUp } from '../../apps/api/src/database/migrator';
import { loadApiRuntimeConfig } from '../../apps/api/src/providers/runtime-config';

/** Needs a PostgreSQL 17 server where this role may create databases. Uses its own, dropped afterwards. */
const adminUrl = process.env['TEST_DATABASE_URL']?.trim();
if (!adminUrl) throw new Error('Set TEST_DATABASE_URL to a disposable PostgreSQL server.');

describe('Database migrations on PostgreSQL', () => {
  const name = `dainas_test_${crypto.randomBytes(5).toString('hex')}`;
  const url = Object.assign(new URL(adminUrl), { pathname: `/${name}` }).toString();
  const admin = new Pool({ connectionString: adminUrl });
  let db: Pool;

  beforeAll(async () => {
    await admin.query(`CREATE DATABASE ${name}`);
    db = new Pool({ connectionString: url });
  });
  afterAll(async () => {
    await db.end();
    await admin.query(`DROP DATABASE ${name}`);
    await admin.end();
  });
  beforeEach(async () => {
    await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  });

  const insertOld = (id: string, method: string, revoked: boolean) =>
    db.query(
      `INSERT INTO cloud_sessions (session_id, server_url, server_product_name, server_version, user_id, login_name,
         display_name, auth_method, encrypted_secret, created_at, expires_at, revoked_at)
       VALUES ($1, 'https://c.example', 'Nextcloud', '30', 'u', 'u', 'U', $2, 'iv.tag.data', NOW(), NOW() + INTERVAL '1 hour', $3)`,
      [id, method, revoked ? new Date() : null]
    );

  it('adopts a v0.1.0 database, hashes live sessions and erases secrets of ended ones', async () => {
    await db.query(MIGRATIONS[0]!.up); // As v0.1.0 left it: tables, no migration history
    await insertOld('sid_live', 'login_flow_v2', false);
    await insertOld('sid_ended', 'app_password', true);
    await insertOld('sid_basic', 'basic', false);
    await db.query(`INSERT INTO pending_login_flows VALUES ('f', 's', 'l', 'p', 'plain-token', false, NOW())`);
    await db.query(`INSERT INTO user_preferences (user_scope_key, theme) VALUES ('k', 'dark')`);

    expect(await migrateUp(db)).toEqual([1, 2, 3]);
    const rows = await db.query(`SELECT session_hash, encrypted_secret FROM cloud_sessions ORDER BY revoked_at NULLS FIRST`);
    expect(rows.rows).toEqual([
      { session_hash: hashSessionToken('sid_live'), encrypted_secret: 'iv.tag.data' },
      { session_hash: hashSessionToken('sid_ended'), encrypted_secret: null }
    ]);
    expect((await db.query('SELECT 1 FROM pending_login_flows')).rowCount).toBe(0);
    expect((await db.query('SELECT theme FROM user_preferences')).rows).toEqual([{ theme: 'dark' }]);
    expect(await migrateUp(db)).toEqual([]);
  });

  it('goes down and up again, and ends with the same schema', async () => {
    const shape = async () =>
      (
        await db.query(
          `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
           WHERE table_schema = 'public' ORDER BY table_name, column_name`
        )
      ).rows;
    await migrateUp(db);
    const before = await shape();
    expect(await migrateDown(db, 1)).toEqual([3, 2]);
    await insertOld('sid_again', 'basic', false); // The v0.1.0 code works again
    expect(await migrateUp(db)).toEqual([2, 3]);
    expect(await shape()).toEqual(before);
    expect(await migrateDown(db, 0)).toEqual([3, 2, 1]);
  });

  it('rolls a failing migration back completely', async () => {
    const broken = [...MIGRATIONS, { id: 4, name: 'broken', up: 'CREATE TABLE half (id INT); SELECT * FROM nowhere;', down: '' }];
    await expect(migrateUp(db, broken)).rejects.toThrow(/nowhere/);
    expect((await db.query(`SELECT to_regclass('half') AS t`)).rows).toEqual([{ t: null }]);
    expect((await db.query('SELECT id FROM schema_migrations ORDER BY id')).rows).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
  });

  it('refuses a database from a newer version, and survives parallel starts', async () => {
    const results = await Promise.all([migrateUp(db), migrateUp(db), migrateUp(db)]);
    expect(results.flat().sort()).toEqual([1, 2, 3]);
    await db.query(`INSERT INTO schema_migrations (id, name) VALUES (99, 'future')`);
    await expect(migrateUp(db)).rejects.toThrow(/newer/);
  });

  it('stores, ends, retries and purges sessions in PostgreSQL', async () => {
    const store = new MetadataStoreService(loadApiRuntimeConfig({ nodeEnv: 'test', databaseUrl: url }));
    await store.onModuleInit();
    try {
      const session = {
        id: crypto.randomUUID(),
        deviceKind: 'web' as const,
        deviceName: 'Firefox on Linux',
        browserHash: hashSessionToken('brw_token'),
        lastSeenAt: new Date().toISOString(),
        sessionHash: hashSessionToken('sid_token'),
        serverUrl: 'https://c.example',
        serverProductName: 'Nextcloud',
        serverVersion: '30',
        userId: 'u',
        loginName: 'u',
        displayName: 'U',
        email: null,
        quotaUsedBytes: null,
        quotaTotalBytes: null,
        authMethod: 'app_password' as const,
        encryptedSecret: 'iv.tag.data',
        allowPrivateLan: false,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 3_600_000).toISOString()
      };
      await store.saveSession(session);
      expect((await store.getSession('sid_token', 'cookie'))?.userId).toBe('u');
      expect(await store.getSession(session.sessionHash, 'cookie')).toBeUndefined(); // A leaked hash is no session
      expect(await store.getSession('sid_token', 'bearer')).toBeUndefined();
      expect(await store.claimPendingRevocations()).toEqual([]);

      // Switching account: only from the same browser, and the old token stops working
      expect(await store.rotateSessionToken(session.id, hashSessionToken('other browser'), 'sid_new')).toBeUndefined();
      expect((await store.rotateSessionToken(session.id, session.browserHash, 'sid_new'))?.id).toBe(session.id);
      expect(await store.getSession('sid_token', 'cookie')).toBeUndefined();
      await store.rotateSessionToken(session.id, session.browserHash, 'sid_token');
      expect(await store.listBrowserSessions(session.browserHash)).toHaveLength(1);
      expect(await store.listAccountSessions({ serverUrl: 'https://c.example', userId: 'somebody else' })).toEqual([]);

      // Use is recorded at most every five minutes
      await db.query(`UPDATE cloud_sessions SET last_seen_at = NOW() - INTERVAL '1 hour'`);
      await store.getSession('sid_token', 'cookie');
      const seen = await db.query(`SELECT last_seen_at > NOW() - INTERVAL '1 minute' AS recent FROM cloud_sessions`);
      expect(seen.rows).toEqual([{ recent: true }]);

      await store.endSession(session.sessionHash);
      expect(await store.getSession('sid_token', 'cookie')).toBeUndefined();
      expect(await store.claimPendingRevocations()).toEqual([]);
      await db.query(`UPDATE cloud_sessions SET next_revocation_at = NOW()`);
      const claimed = await Promise.all([store.claimPendingRevocations(), store.claimPendingRevocations()]);
      expect(claimed.flat()).toHaveLength(1);
      expect(claimed.flat()[0]).toMatchObject({ attempts: 1, session: { encryptedSecret: 'iv.tag.data' } });

      await store.eraseSessionSecret(session.sessionHash);
      expect((await db.query('SELECT encrypted_secret FROM cloud_sessions')).rows).toEqual([{ encrypted_secret: null }]);
      await store.purgeExpired();
      expect((await db.query('SELECT 1 FROM cloud_sessions')).rowCount).toBe(1);
      await db.query(`UPDATE cloud_sessions SET created_at = NOW() - INTERVAL '40 days', revoked_at = NOW() - INTERVAL '31 days'`);
      await store.purgeExpired();
      expect((await db.query('SELECT 1 FROM cloud_sessions')).rowCount).toBe(0);
    } finally {
      await store.onModuleDestroy();
    }
  });
});
