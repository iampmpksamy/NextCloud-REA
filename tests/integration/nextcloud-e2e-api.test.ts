import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createConfiguredApp } from '../../apps/api/src/create-app';
import { startNextcloudFixtureServer, type NextcloudFixtureHandle } from './nextcloud-fixture';
import type { INestApplication } from '@nestjs/common';

describe('6DAiNAS Cloud API Integration against Nextcloud protocol fixture', () => {
  let nc: NextcloudFixtureHandle;
  let app: INestApplication;

  beforeAll(async () => {
    nc = await startNextcloudFixtureServer();
    app = await createConfiguredApp({
      config: {
        allowPrivateLanServers: true,
        allowInsecureHttpLan: true,
        sessionEncryptionKey: 'integration-test-encryption-key-32ch'
      }
    });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await nc.close();
  });

  it('exposes health, roadmap, and M08 disabled AI contract', async () => {
    const httpServer = app.getHttpServer();
    const health = await request(httpServer).get('/api/v1/health').expect(200);
    expect(health.body.status).toBe('ok');

    const ai = await request(httpServer).get('/api/v1/ai/capabilities').expect(200);
    expect(ai.body.milestone).toBe('M08');
    expect(ai.body.enabled).toBe(false);
  });

  it('handles server discovery, invalid non-Nextcloud server, and network failure without fake fallback', async () => {
    const httpServer = app.getHttpServer();
    const disc = await request(httpServer)
      .post('/api/v1/servers/discover')
      .send({ serverUrl: nc.baseUrl, allowPrivateLan: true })
      .expect(201);

    expect(disc.body.status.productName).toBe('Nextcloud');
    expect(disc.body.status.versionString).toBe('35.0.3');
    expect(disc.body.capabilities.webdavRoot).toBe('remote.php/webdav');

    // Non-Nextcloud HTML server should fail cleanly
    const plainHtmlServer = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end('<html><body>Not Nextcloud</body></html>');
    });
    await new Promise<void>((resolve) => plainHtmlServer.listen(0, '127.0.0.1', resolve));
    const badPort = (plainHtmlServer.address() as AddressInfo).port;
    try {
      const bad = await request(httpServer)
        .post('/api/v1/servers/discover')
        .send({ serverUrl: `http://127.0.0.1:${badPort}`, allowPrivateLan: true })
        .expect(502);
      expect(bad.body.code).toBe('UPSTREAM_ERROR');
    } finally {
      await new Promise<void>((resolve) => plainHtmlServer.close(() => resolve()));
    }
  });

  it('completes Login Flow v2, lists WebDAV folders, inspects file details, and revokes App Password on logout', async () => {
    const agent = request.agent(app.getHttpServer());

    const start = await agent
      .post('/api/v1/auth/login-flow/start')
      .send({ serverUrl: nc.baseUrl, allowPrivateLan: true })
      .expect(201);
    expect(start.body.flowId).toMatch(/^flow_/);
    const loginToken = String(start.body.loginUrl).split('/').pop()!;

    // Pending before approval
    const pending = await agent
      .post('/api/v1/auth/login-flow/poll')
      .send({ flowId: start.body.flowId })
      .expect(201);
    expect(pending.body.status).toBe('pending');

    // Simulate user approving Login Flow v2 in Nextcloud browser UI
    const mintedAppPassword = 'nc-app-password-72char-fixture-token';
    nc.approvePendingFlow(loginToken, 'alice', mintedAppPassword);

    const completed = await agent
      .post('/api/v1/auth/login-flow/poll')
      .send({ flowId: start.body.flowId })
      .expect(201);
    expect(completed.body.status).toBe('authenticated');
    expect(completed.body.session.loginName).toBe('alice');

    // Browse root -> /Documents -> /Documents/Projects -> file details
    const rootListing = await agent.get('/api/v1/files?path=/').expect(200);
    expect(rootListing.body.readOnly).toBe(true);
    expect(rootListing.body.items.map((x: { name: string }) => x.name)).toEqual([
      'Documents',
      'AliceNotes.md'
    ]);

    const docsListing = await agent.get('/api/v1/files?path=/Documents').expect(200);
    expect(docsListing.body.breadcrumbs).toEqual([
      { name: 'All Files', path: '/' },
      { name: 'Documents', path: '/Documents' }
    ]);
    expect(docsListing.body.items.map((x: { name: string }) => x.name)).toEqual([
      'Projects',
      'Roadmap-M01.pdf'
    ]);

    const details = await agent
      .get('/api/v1/files/details?path=/Documents/Roadmap-M01.pdf')
      .expect(200);
    expect(details.body.item).toMatchObject({
      name: 'Roadmap-M01.pdf',
      sizeBytes: 48200,
      mimeType: 'application/pdf',
      etag: 'file-road-1'
    });

    // Logout must terminate session AND revoke upstream App Password
    const logout = await agent
      .post('/api/v1/auth/logout')
      .set('X-CSRF-Token', completed.body.csrfToken)
      .expect(201);
    expect(logout.body.loggedOut).toBe(true);
    expect(logout.body.revokedUpstream).toBe(true);
    expect(nc.revokedTokens).toContain(mintedAppPassword);

    // Subsequent file access must be rejected
    await agent.get('/api/v1/files?path=/').expect(401);
  });

  it('rejects invalid credentials with 401, denies unauthenticated WebDAV calls, handles distinct loginName vs userId, and rejects repeated path params', async () => {
    const httpServer = app.getHttpServer();
    await request(httpServer).get('/api/v1/files?path=/').expect(401);

    const badLogin = await request(httpServer)
      .post('/api/v1/auth/credentials')
      .send({
        serverUrl: nc.baseUrl,
        username: 'alice',
        secret: 'wrong-password',
        allowPrivateLan: true
      })
      .expect(401);
    expect(badLogin.body.code).toBe('UNAUTHORIZED');

    // Distinct email loginName ("eve@example.com") vs canonical WebDAV userId ("eve-uid-42")
    const eveAgent = request.agent(httpServer);
    const eveSession = await eveAgent
      .post('/api/v1/auth/credentials')
      .send({
        serverUrl: nc.baseUrl,
        username: 'eve@example.com',
        secret: 'eve-secret-token',
        allowPrivateLan: true
      })
      .expect(201);
    expect(eveSession.body.session.loginName).toBe('eve@example.com');
    expect(eveSession.body.session.userId).toBe('eve-uid-42');

    const eveFiles = await eveAgent.get('/api/v1/files?path=/').expect(200);
    expect(eveFiles.body.items.map((x: { name: string }) => x.name)).toEqual(['LdapWorkspace.txt']);

    // Repeated ?path= query param must return clean 400 VALIDATION_ERROR instead of 500
    const badQuery = await eveAgent.get('/api/v1/files?path=/a&path=/b').expect(400);
    expect(badQuery.body.code).toBe('VALIDATION_ERROR');
  });

  it('rejects session creation when WebDAV PROPFIND fails (500) and blocks Login Flow v2 cross-origin server hijacking', async () => {
    const httpServer = app.getHttpServer();

    // Regression test for Defect #7: non-401/403 WebDAV failure must NOT establish a session
    nc.setPropfindStatusOverride(500);
    try {
      const agent = request.agent(httpServer);
      const res = await agent
        .post('/api/v1/auth/credentials')
        .send({
          serverUrl: nc.baseUrl,
          username: 'alice',
          secret: 'alice-secret-token',
          allowPrivateLan: true
        })
        .expect(502);
      expect(res.body.code).toBe('UPSTREAM_ERROR');
      expect(res.headers['set-cookie']).toBeUndefined();
    } finally {
      nc.setPropfindStatusOverride(null);
    }

    // Regression test for Defect #8: Login Flow v2 poll returning cross-origin server URL must be blocked
    const start = await request(httpServer)
      .post('/api/v1/auth/login-flow/start')
      .send({ serverUrl: nc.baseUrl, allowPrivateLan: true })
      .expect(201);
    const loginToken = String(start.body.loginUrl).split('/').pop()!;
    nc.approvePendingFlow(
      loginToken,
      'alice',
      'hijack-app-password-token',
      'https://evil.example.com'
    );

    const hijackPoll = await request(httpServer)
      .post('/api/v1/auth/login-flow/poll')
      .send({ flowId: start.body.flowId })
      .expect(403);
    expect(hijackPoll.body.code).toBe('SSRF_BLOCKED');
  });
});
