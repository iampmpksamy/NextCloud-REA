import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Pool } from 'pg';
import request from 'supertest';
import type { AppConfig } from '../../apps/api/src/config';
import { createConfiguredApp } from '../../apps/api/src/create-app';
import { AuthService } from '../../apps/api/src/modules/auth/auth.controller';

/** A disposable PostgreSQL server where this role may create databases. */
const adminUrl = process.env['TEST_DATABASE_URL']?.trim() ?? '';

export interface TestStorage {
  databaseUrl: string;
  dataDir: string;
  pool: Pool;
  remove(): Promise<void>;
}

/** Own database and data folder, both removed at the end. */
export async function createStorage(): Promise<TestStorage> {
  if (!adminUrl) throw new Error('Set TEST_DATABASE_URL to a disposable PostgreSQL server.');
  const name = `dainas_test_${crypto.randomBytes(6).toString('hex')}`;
  const admin = new Pool({ connectionString: adminUrl, max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  const databaseUrl = Object.assign(new URL(adminUrl), { pathname: `/${name}` }).toString();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dainas-data-'));
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  pool.on('error', () => undefined);
  return {
    databaseUrl,
    dataDir,
    pool,
    async remove() {
      await pool.end();
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  };
}

export const PASSWORD = 'correct horse battery';

export interface Person {
  agent: ReturnType<typeof request.agent>;
  csrf: string;
  id: string;
}

export interface TestServer {
  app: NestExpressApplication;
  storage: TestStorage;
  setupCode: string;
  http(): ReturnType<typeof request>;
  /** `own` replaces a password that somebody else has set. */
  signIn(username: string, password?: string, own?: string): Promise<Person>;
  close(): Promise<void>;
}

/** Starts a server. With `people`, the first one is the administrator and the rest are members. */
export async function startServer(
  options: { config?: Partial<AppConfig>; people?: string[]; storage?: TestStorage } = {}
): Promise<TestServer> {
  const storage = options.storage ?? (await createStorage());
  const app = await createConfiguredApp({
    nodeEnv: 'test',
    databaseUrl: storage.databaseUrl,
    dataDir: storage.dataDir,
    rateLimitEnabled: false,
    apiDocsEnabled: false,
    reservedDiskBytes: 0,
    ...options.config
  });
  await app.init();
  const http = () => request(app.getHttpServer());
  const setupCode = (app.get(AuthService) as unknown as { setupCode: string | null }).setupCode ?? '';

  const signIn = async (username: string, password = PASSWORD, own?: string): Promise<Person> => {
    const agent = request.agent(app.getHttpServer());
    let res = await agent.post('/api/v1/auth/login').send({ username, password }).expect(200);
    if (own) res = await agent.post('/api/v1/auth/first-password').send({ token: res.body.firstPassword.ticket, password: own }).expect(200);
    return { agent, csrf: res.body.csrfToken, id: res.body.user.id };
  };

  const [first, ...others] = options.people ?? [];
  if (first) {
    await http()
      .post('/api/v1/setup')
      .send({ code: setupCode, username: first, displayName: first, password: PASSWORD })
      .expect(201);
    const admin = await signIn(first);
    for (const username of others) {
      await admin.agent
        .post('/api/v1/admin/users')
        .set('X-CSRF-Token', admin.csrf)
        .send({ username, displayName: username, password: PASSWORD })
        .expect(201);
    }
    // As if everybody had replaced the first password
    await storage.pool.query('UPDATE users SET password_given = FALSE');
  }
  return {
    app,
    storage,
    setupCode,
    http,
    signIn,
    async close() {
      const wrong = await storage.pool.query(
        `SELECT s.id, s.used_bytes, x.really FROM spaces s, LATERAL (SELECT COALESCE(SUM(v.size), 0) AS really FROM versions v JOIN nodes n ON n.id = v.node_id WHERE n.space_id = s.id) x WHERE x.really <> s.used_bytes`
      ).catch(() => ({ rows: [] })); // Some tests take the tables away
      await app.close();
      if (!options.storage) await storage.remove();
      if (wrong.rows.length) throw new Error(`The used space is counted wrongly: ${JSON.stringify(wrong.rows)}`);
    }
  };
}
