import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createConfiguredApp } from '../../apps/api/src/create-app';
import { MetadataStoreService } from '../../apps/api/src/database/metadata-store.service';
import { SessionCleanupService } from '../../apps/api/src/modules/auth/auth.module';
import { loadApiRuntimeConfig } from '../../apps/api/src/providers/runtime-config';
import {
  ISSUED_APP_PASSWORD,
  startNextcloudFixtureServer,
  type NextcloudFixtureHandle
} from '../integration/nextcloud-fixture';

const KEY = 'a'.repeat(64);
const base = { allowPrivateLanServers: true, allowInsecureHttpLan: true, sessionEncryptionKey: KEY };

describe('M02 session hardening', () => {
  let nc: NextcloudFixtureHandle;
  let app: INestApplication;

  beforeAll(async () => {
    nc = await startNextcloudFixtureServer();
    app = await createConfiguredApp({ config: { ...base, rateLimitEnabled: false } });
    await app.init();
  });
  afterAll(async () => {
    await app.close();
    await nc.close();
  });

  const signIn = async (username = 'alice', secret = 'alice-secret-token') => {
    const agent = request.agent(app.getHttpServer());
    const res = await agent
      .post('/api/v1/auth/credentials')
      .send({ serverUrl: nc.baseUrl, username, secret, allowPrivateLan: true });
    return { agent, res, csrf: String(res.body.csrfToken) };
  };
  /** App password accepted by the fixture that a test may revoke without affecting the others. */
  const signInWithFlow = async (appPassword: string) => {
    const agent = request.agent(app.getHttpServer());
    const start = await agent
      .post('/api/v1/auth/login-flow/start')
      .send({ serverUrl: nc.baseUrl, allowPrivateLan: true })
      .expect(201);
    nc.approvePendingFlow(String(start.body.loginUrl).split('/').pop()!, 'alice', appPassword);
    const done = await agent
      .post('/api/v1/auth/login-flow/poll')
      .send({ flowId: start.body.flowId })
      .expect(201);
    expect(done.body.status).toBe('authenticated');
    return { agent, csrf: String(done.body.csrfToken) };
  };

  it('never returns the session token to scripts, and stores only its hash', async () => {
    const save = vi.spyOn(app.get(MetadataStoreService), 'saveSession');
    const { agent, res } = await signIn();
    expect(res.status).toBe(201);
    const cookie = String(res.headers['set-cookie']);
    const token = /dainas_sid=([^;]+)/.exec(cookie)![1]!;
    expect(cookie).toMatch(/HttpOnly/i);
    expect(token).toMatch(/^sid_[0-9a-f]{64}$/);

    const status = await agent.get('/api/v1/auth/session').expect(200);
    for (const body of [res.body, status.body]) {
      expect(JSON.stringify(body)).not.toContain(token);
      expect(body.session.sessionId).toBeUndefined();
    }
    const stored = JSON.stringify(save.mock.calls[0]);
    expect(stored).not.toContain(token);
    expect(stored).not.toContain('alice-secret-token');
    save.mockRestore();
  });

  it('refuses an ordinary account password and removes the app password the check created', async () => {
    const { res } = await signIn('carol', 'carol-account-password');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('APP_PASSWORD_REQUIRED');
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(nc.revokedTokens).toContain(ISSUED_APP_PASSWORD);
    expect(nc.revokedTokens).not.toContain('carol-account-password');
  });

  it('stores the Login Flow poll token encrypted', async () => {
    const save = vi.spyOn(app.get(MetadataStoreService), 'savePendingLoginFlow');
    await request(app.getHttpServer())
      .post('/api/v1/auth/login-flow/start')
      .send({ serverUrl: nc.baseUrl, allowPrivateLan: true })
      .expect(201);
    const flow = save.mock.calls[0]![0];
    expect(flow.encryptedPollToken).not.toContain('poll_');
    expect(flow.encryptedPollToken.split('.')).toHaveLength(3);
    save.mockRestore();
  });

  it('requires the token of the same session for every write', async () => {
    const a = await signIn();
    const b = await signIn('bob', 'bob-secret-token');
    const put = (token?: string) => {
      const req = a.agent.put('/api/v1/preferences').send({ theme: 'dark', density: 'compact' });
      return token ? req.set('X-CSRF-Token', token) : req;
    };
    expect((await put().expect(403)).body.code).toBe('CSRF_INVALID');
    await put('0'.repeat(64)).expect(403);
    await put(b.csrf).expect(403);
    await put(a.csrf).expect(200);
    await a.agent.post('/api/v1/auth/logout').expect(403);
    await a.agent.get('/api/v1/files?path=/').expect(200);
  });

  it('refuses writes from other sites, also before sign-in', async () => {
    const { agent, csrf } = await signIn();
    const from = (headers: Record<string, string>) =>
      agent.put('/api/v1/preferences').set('X-CSRF-Token', csrf).set(headers).send({ theme: 'light', density: 'compact' });
    expect((await from({ Origin: 'https://evil.example' }).expect(403)).body.code).toBe('CROSS_SITE_BLOCKED');
    await from({ Origin: 'null' }).expect(403);
    await from({ 'Sec-Fetch-Site': 'cross-site', Origin: 'https://evil.example' }).expect(403);
    await from({ 'Sec-Fetch-Site': 'cross-site' }).expect(403);
    await from({ Origin: 'http://localhost:4200' }).expect(200);
    await from({ 'Sec-Fetch-Site': 'same-origin' }).expect(200);

    await request(app.getHttpServer())
      .post('/api/v1/auth/credentials')
      .set('Origin', 'https://evil.example')
      .send({ serverUrl: nc.baseUrl, username: 'alice', secret: 'alice-secret-token', allowPrivateLan: true })
      .expect(403);
  });

  it('ends the session at once when the server is unreachable, retries the revocation, then erases the secret', async () => {
    const store = app.get(MetadataStoreService);
    const cleanup = app.get(SessionCleanupService);
    const erase = vi.spyOn(store, 'eraseSessionSecret');
    const { agent, csrf } = await signInWithFlow('retry-app-password');

    nc.setRevocationStatusOverride(503);
    const out = await agent.post('/api/v1/auth/logout').set('X-CSRF-Token', csrf).expect(201);
    expect(out.body.revokedUpstream).toBe(false);
    expect(out.body.message).toMatch(/retried automatically/);
    await agent.get('/api/v1/files?path=/').expect(401);
    expect(erase).not.toHaveBeenCalled();

    nc.setRevocationStatusOverride(null);
    await cleanup.run();
    expect(nc.revokedTokens).not.toContain('retry-app-password'); // Not due yet

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 60_000 });
    try {
      await cleanup.run();
    } finally {
      vi.useRealTimers();
    }
    expect(nc.revokedTokens).toContain('retry-app-password');
    expect(erase).toHaveBeenCalledTimes(1);
    expect(await store.claimPendingRevocations()).toEqual([]);
    erase.mockRestore();
  });

  it('revokes the app password of a session that simply expired', async () => {
    await signInWithFlow('expired-app-password');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 13 * 60 * 60_000 });
    try {
      await app.get(SessionCleanupService).run();
    } finally {
      vi.useRealTimers();
    }
    expect(nc.revokedTokens).toContain('expired-app-password');
  });

  it('sends security headers, and no internal detail on unexpected errors', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by']).toBeUndefined();

    const broken = vi
      .spyOn(app.get(MetadataStoreService), 'checkDatabaseHealth')
      .mockRejectedValueOnce(new Error('relation "cloud_sessions" does not exist'));
    const err = await request(app.getHttpServer()).get('/api/v1/health').expect(500);
    expect(JSON.stringify(err.body)).not.toContain('cloud_sessions');
    broken.mockRestore();
  });

  it('limits sign-in attempts per address and per account', async () => {
    const limited = await createConfiguredApp({ config: { ...base, trustProxyHops: 1 } });
    await limited.init();
    try {
      const attempt = (ip: string, username: string) =>
        request(limited.getHttpServer())
          .post('/api/v1/auth/credentials')
          .set('X-Forwarded-For', ip)
          .send({ serverUrl: nc.baseUrl, username, secret: 'wrong', allowPrivateLan: true });

      for (let i = 0; i < 10; i += 1) await attempt('198.51.100.1', `user${i}`).expect(401);
      const blocked = await attempt('198.51.100.1', 'alice').expect(429);
      expect(blocked.body.code).toBe('RATE_LIMITED');
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

      // Many addresses, one account: "alice" was counted once above
      for (let i = 0; i < 19; i += 1) await attempt(`203.0.113.${i}`, 'alice').expect(401);
      await attempt('203.0.113.200', 'ALICE').expect(429);
      await attempt('203.0.113.201', 'bob').expect(401);
    } finally {
      await limited.close();
    }
  });

  it('ignores X-Forwarded-For unless a proxy is configured', async () => {
    const direct = await createConfiguredApp({ config: base });
    await direct.init();
    try {
      let last = 0;
      for (let i = 0; i < 11; i += 1) {
        const res = await request(direct.getHttpServer())
          .post('/api/v1/auth/login-flow/start')
          .set('X-Forwarded-For', `198.51.100.${i}`)
          .send({});
        last = res.status;
      }
      expect(last).toBe(429);
    } finally {
      await direct.close();
    }
  });

  it('refuses unsafe settings on deployed servers', () => {
    const databaseUrl = 'postgresql://x@127.0.0.1/x';
    expect(() => loadApiRuntimeConfig({ nodeEnv: 'staging', sessionEncryptionKey: KEY })).toThrow(/DATABASE_URL/);
    expect(() =>
      loadApiRuntimeConfig({ nodeEnv: 'production', databaseUrl, sessionEncryptionKey: 'long but not random passphrase 12345' })
    ).toThrow(/64 hex/);
    const prod = loadApiRuntimeConfig({ nodeEnv: 'production', databaseUrl, sessionEncryptionKey: KEY });
    expect(prod).toMatchObject({
      sessionCookieSecure: true,
      apiDocsEnabled: false,
      allowPrivateLanServers: false,
      allowInsecureHttpLan: false,
      suggestedReferenceServerUrl: ''
    });
  });

  it('keeps Docker defaults safe', () => {
    const compose = fs.readFileSync(path.resolve(import.meta.dirname, '../../docker-compose.yml'), 'utf8');
    expect(compose).toContain('ALLOW_PRIVATE_LAN_SERVERS: ${ALLOW_PRIVATE_LAN_SERVERS:-false}');
    expect(compose).toContain('ALLOW_INSECURE_HTTP_LAN: ${ALLOW_INSECURE_HTTP_LAN:-false}');
    expect(compose).toContain('SESSION_COOKIE_SECURE: ${SESSION_COOKIE_SECURE:-true}');
  });
});
