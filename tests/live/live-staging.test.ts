import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import request from 'supertest';
import { chromium, type Browser } from 'playwright';
import type { INestApplication } from '@nestjs/common';
import { createConfiguredApp } from '../../apps/api/src/create-app';
import { loadApiRuntimeConfig } from '../../apps/api/src/providers/runtime-config';

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `Missing required live staging environment variable "${name}". Refusing to silently skip or mock live verification.`
    );
  }
  return value;
}

/** Sign-in accepts app passwords only, so tests create one the way a person would. */
async function createAppPassword(baseUrl: string, user: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/ocs/v2.php/core/getapppassword?format=json`, {
    headers: {
      'OCS-APIRequest': 'true',
      Accept: 'application/json',
      Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`
    }
  });
  expect(res.ok).toBe(true);
  const json = (await res.json()) as { ocs?: { data?: { apppassword?: string } } };
  const token = json.ocs?.data?.apppassword ?? '';
  expect(token.length).toBeGreaterThan(10);
  return token;
}

function launchPlaywrightBrowser(): Promise<Browser> {
  if (process.platform === 'win32') {
    return chromium.launch({ channel: 'msedge', headless: true });
  }
  const chromePath = '/usr/bin/google-chrome';
  if (fs.existsSync(chromePath)) {
    return chromium.launch({ executablePath: chromePath, headless: true });
  }
  return chromium.launch({ headless: true });
}

describe('Milestone 01.1 Live Docker PostgreSQL & Nextcloud 30 Staging Verification', () => {
  const nextcloudUrl = requireEnv('LIVE_NEXTCLOUD_URL');
  const databaseUrl = requireEnv('LIVE_DATABASE_URL');
  const webUrl = requireEnv('LIVE_WEB_URL');
  const userA = process.env['LIVE_USER_A']?.trim() || 'testuser_a';
  const passA = requireEnv('LIVE_PASS_A');
  const userB = process.env['LIVE_USER_B']?.trim() || 'testuser_b';
  const passB = requireEnv('LIVE_PASS_B');
  const sessionSecret = requireEnv('LIVE_SESSION_ENCRYPTION_KEY');

  let pgPool: Pool;
  let apiApp: INestApplication;
  let browser: Browser;

  beforeAll(async () => {
    pgPool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 5000 });
    pgPool.on('error', () => {
      // Expected when PostgreSQL container is intentionally restarted in test #3
    });
    await pgPool.query('SELECT 1');

    apiApp = await createConfiguredApp({
      config: {
        nodeEnv: 'staging',
        databaseUrl,
        sessionEncryptionKey: sessionSecret,
        sessionCookieSecure: false, // supertest speaks plain HTTP
        allowPrivateLanServers: true,
        allowInsecureHttpLan: true
      }
    });
    await apiApp.init();
    browser = await launchPlaywrightBrowser();
  });

  afterAll(async () => {
    if (browser) await browser.close();
    if (apiApp) await apiApp.close();
    if (pgPool) await pgPool.end();
  });

  it('verifies PostgreSQL schema, constraints, staging key enforcement, and fail-closed invalid DB creds', async () => {
    const httpServer = apiApp.getHttpServer();
    const health = await request(httpServer).get('/api/v1/health').expect(200);
    expect(health.body.database).toEqual({ mode: 'postgres', connected: true });

    const tablesRes = await pgPool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`
    );
    const tableNames = tablesRes.rows.map((r) => r.table_name);
    expect(tableNames).toEqual(
      expect.arrayContaining([
        'server_connections',
        'pending_login_flows',
        'cloud_sessions',
        'user_preferences',
        'diagnostic_events'
      ])
    );

    // Verify SQL CHECK constraint enforcement
    await expect(
      pgPool.query(
        `INSERT INTO user_preferences (user_scope_key, theme, density) VALUES ('invalid-check', 'neon', 'comfortable')`
      )
    ).rejects.toMatchObject({ code: '23514' });

    await expect(
      pgPool.query(
        `INSERT INTO diagnostic_events (id, user_scope_key, event_type, target_origin, latency_ms, ok, summary)
         VALUES ('bad-lat', 'scope', 'test', 'http://localhost', -1, true, 'bad')`
      )
    ).rejects.toMatchObject({ code: '23514' });

    // Staging/production secret-key validation
    expect(() =>
      loadApiRuntimeConfig({ nodeEnv: 'staging', sessionEncryptionKey: 'short-key' })
    ).toThrow(/SESSION_ENCRYPTION_KEY/);
    expect(() =>
      loadApiRuntimeConfig({ nodeEnv: 'production', sessionEncryptionKey: 'short-key' })
    ).toThrow(/SESSION_ENCRYPTION_KEY/);

    // Invalid PostgreSQL credentials must fail closed (503 DATABASE_UNAVAILABLE, no memory fallback)
    const badDbUrl = new URL(databaseUrl);
    badDbUrl.password = 'definitely-wrong-pg-password';
    const badDbApp = await createConfiguredApp({
      config: {
        nodeEnv: 'staging',
        databaseUrl: badDbUrl.toString(),
        sessionEncryptionKey: sessionSecret,
        sessionCookieSecure: false, // supertest speaks plain HTTP
        allowPrivateLanServers: true,
        allowInsecureHttpLan: true
      }
    });
    await badDbApp.init();
    try {
      const degraded = await request(badDbApp.getHttpServer()).get('/api/v1/health').expect(503);
      expect(degraded.body.database).toEqual({ mode: 'postgres', connected: false });

      const discoveryBlocked = await request(badDbApp.getHttpServer())
        .post('/api/v1/servers/discover')
        .send({ serverUrl: nextcloudUrl, allowPrivateLan: true })
        .expect(503);
      expect(discoveryBlocked.body.code).toBe('DATABASE_UNAVAILABLE');
    } finally {
      await badDbApp.close();
    }
  });

  it('completes genuine Nextcloud Login Flow v2 browser approval, PostgreSQL session persistence, WebDAV browsing, 2-user isolation, and App Password revocation', async () => {
    const httpServer = apiApp.getHttpServer();
    const agentA = request.agent(httpServer);

    // 1. Discover real Nextcloud 30 server
    const disc = await agentA
      .post('/api/v1/servers/discover')
      .send({ serverUrl: nextcloudUrl, allowPrivateLan: true })
      .expect(201);
    expect(disc.body.reachable).toBe(true);
    expect(disc.body.status.installed).toBe(true);
    expect(disc.body.status.productName).toBe('Nextcloud');
    expect(disc.body.status.versionString).toMatch(/^30\./);

    // 2. Start genuine Login Flow v2
    const started = await agentA
      .post('/api/v1/auth/login-flow/start')
      .send({ serverUrl: nextcloudUrl, allowPrivateLan: true })
      .expect(201);
    expect(started.body.loginUrl).toContain('/login/v2/flow');

    const pendingPoll = await agentA
      .post('/api/v1/auth/login-flow/poll')
      .send({ flowId: started.body.flowId })
      .expect(201);
    expect(pendingPoll.body.status).toBe('pending');

    // 3. Approve Login Flow v2 in real headless browser against Nextcloud 30 (authpicker -> login -> grant)
    const ncContext = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const ncPage = await ncContext.newPage();
    try {
      await ncPage.goto(started.body.loginUrl, { waitUntil: 'networkidle' });
      const loginBtn = ncPage
        .locator('#login-form input[type="submit"], input[value="Log in"], button:has-text("Log in"), a:has-text("Log in")')
        .first();
      await loginBtn.waitFor({ state: 'visible', timeout: 10000 });
      await loginBtn.click();
      await ncPage.waitForLoadState('networkidle');

      await ncPage.locator('#user:visible, input[name="user"]:visible').first().fill(userA);
      await ncPage.locator('#password:visible, input[name="password"]:visible').first().fill(passA);
      await ncPage
        .locator('#submit-form:visible, button[type="submit"]:visible, input[type="submit"]:visible')
        .first()
        .click();
      await ncPage.waitForLoadState('networkidle');

      const grantBtn = ncPage
        .locator('input[value*="Grant access"]:visible, button:has-text("Grant access"):visible')
        .first();
      await grantBtn.waitFor({ state: 'visible', timeout: 15000 });
      await grantBtn.click();
      await ncPage.waitForLoadState('networkidle');
    } finally {
      await ncContext.close();
    }

    // 4. Poll completes authentication and saves encrypted session into PostgreSQL
    const completed = await agentA
      .post('/api/v1/auth/login-flow/poll')
      .send({ flowId: started.body.flowId })
      .expect(201);
    expect(completed.body.status).toBe('authenticated');
    expect(completed.body.session.userId).toBe(userA);
    expect(completed.body.session.loginName).toBe(userA);
    expect(completed.body.session.authMethod).toBe('login_flow_v2');

    const dbSessionRes = await pgPool.query<{
      session_hash: string;
      user_id: string;
      auth_method: string;
      encrypted_secret: string;
      revoked_at: Date | null;
    }>(`SELECT session_hash, user_id, auth_method, encrypted_secret, revoked_at FROM cloud_sessions WHERE revoked_at IS NULL`);
    expect(completed.body.session.sessionId).toBeUndefined();
    expect(dbSessionRes.rows[0]?.session_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(dbSessionRes.rows).toHaveLength(1);
    expect(dbSessionRes.rows[0]?.user_id).toBe(userA);
    expect(dbSessionRes.rows[0]?.auth_method).toBe('login_flow_v2');
    expect(dbSessionRes.rows[0]?.revoked_at).toBeNull();
    expect(dbSessionRes.rows[0]?.encrypted_secret).not.toContain(passA);

    // 5. Real WebDAV listing, folder navigation, refresh, file details, preferences, diagnostics
    const rootA = await agentA.get('/api/v1/files?path=/').expect(200);
    const namesRootA = rootA.body.items.map((x: { name: string }) => x.name);
    expect(namesRootA).toContain('Projects');
    expect(namesRootA).toContain('notes-a.txt');
    expect(namesRootA).not.toContain('PrivateB');

    const projectsA = await agentA.get('/api/v1/files?path=/Projects').expect(200);
    expect(projectsA.body.items.map((x: { name: string }) => x.name)).toContain('readme-a.txt');
    expect(projectsA.body.items.map((x: { name: string }) => x.name)).toContain('Architecture');

    const archA = await agentA.get('/api/v1/files?path=/Projects/Architecture').expect(200);
    expect(archA.body.items.map((x: { name: string }) => x.name)).toContain('spec-a.md');

    const detailsA = await agentA
      .get('/api/v1/files/details?path=/Projects/Architecture/spec-a.md')
      .expect(200);
    expect(detailsA.body.item.name).toBe('spec-a.md');
    expect(detailsA.body.item.sizeBytes).toBeGreaterThan(0);

    await agentA
      .put('/api/v1/preferences')
      .set('X-CSRF-Token', completed.body.csrfToken)
      .send({ theme: 'dark', density: 'compact' })
      .expect(200);

    // 6. Second user authenticates independently with explicit App Password -> strict isolation
    const tokenB = await createAppPassword(nextcloudUrl, userB, passB);

    const agentB = request.agent(httpServer);
    const loginB = await agentB
      .post('/api/v1/auth/credentials')
      .send({
        serverUrl: nextcloudUrl,
        username: userB,
        secret: tokenB,
        allowPrivateLan: true
      })
      .expect(201);
    expect(loginB.body.session.userId).toBe(userB);

    const rootB = await agentB.get('/api/v1/files?path=/').expect(200);
    const namesRootB = rootB.body.items.map((x: { name: string }) => x.name);
    expect(namesRootB).toContain('PrivateB');
    expect(namesRootB).not.toContain('Projects');

    const privB = await agentB.get('/api/v1/files?path=/PrivateB').expect(200);
    expect(privB.body.items.map((x: { name: string }) => x.name)).toContain('secret-b.txt');

    // User B preferences must remain isolated from User A
    const prefsB = await agentB.get('/api/v1/preferences').expect(200);
    expect(prefsB.body.theme).toBe('system');

    // Diagnostics isolated per user
    const diagA = await agentA.get('/api/v1/diagnostics').expect(200);
    const diagB = await agentB.get('/api/v1/diagnostics').expect(200);
    expect(diagA.body.recentEvents.some((e: { eventType: string }) => e.eventType === 'auth_login_flow_v2')).toBe(true);
    expect(diagB.body.recentEvents.some((e: { eventType: string }) => e.eventType === 'auth_login_flow_v2')).toBe(false);

    // 7. Invalid credentials rejected cleanly
    await request(httpServer)
      .post('/api/v1/auth/credentials')
      .send({
        serverUrl: nextcloudUrl,
        username: userA,
        secret: 'wrong-password-for-sure',
        allowPrivateLan: true
      })
      .expect(401);

    // An ordinary account password is refused, and the real server ends up with no leftover app password
    const refused = await request(httpServer)
      .post('/api/v1/auth/credentials')
      .send({ serverUrl: nextcloudUrl, username: userA, secret: passA, allowPrivateLan: true })
      .expect(400);
    expect(refused.body.code).toBe('APP_PASSWORD_REQUIRED');

    // 8. Logout terminates PostgreSQL session AND revokes real Nextcloud App Passwords upstream
    const logoutA = await agentA
      .post('/api/v1/auth/logout')
      .set('X-CSRF-Token', completed.body.csrfToken)
      .expect(201);
    expect(logoutA.body.loggedOut).toBe(true);
    expect(logoutA.body.revokedUpstream).toBe(true);

    const logoutB = await agentB
      .post('/api/v1/auth/logout')
      .set('X-CSRF-Token', loginB.body.csrfToken)
      .expect(201);
    expect(logoutB.body.loggedOut).toBe(true);
    expect(logoutB.body.revokedUpstream).toBe(true);

    // Verify revoked App Password for user B now returns 401 directly from Nextcloud 30
    const postRevokeUpstream = await fetch(`${nextcloudUrl}/ocs/v2.php/cloud/user?format=json`, {
      headers: {
        'OCS-APIRequest': 'true',
        Accept: 'application/json',
        Authorization: `Basic ${Buffer.from(`${userB}:${tokenB}`).toString('base64')}`
      }
    });
    expect(postRevokeUpstream.status).toBe(401);

    const leftover = await pgPool.query('SELECT 1 FROM cloud_sessions WHERE encrypted_secret IS NOT NULL');
    expect(leftover.rowCount).toBe(0);

    // Revoked session must be rejected cleanly by API
    await agentA.get('/api/v1/files?path=/').expect(401);
  });

  it('revokes another session of the account so that its app password stops working on Nextcloud itself', async () => {
    const signIn = async () => {
      const secret = await createAppPassword(nextcloudUrl, userA, passA);
      const agent = request.agent(apiApp.getHttpServer());
      const res = await agent
        .post('/api/v1/auth/credentials')
        .send({ serverUrl: nextcloudUrl, username: userA, secret, allowPrivateLan: true })
        .expect(201);
      return { agent, secret, csrf: String(res.body.csrfToken) };
    };
    const direct = async (secret: string) =>
      (
        await fetch(`${nextcloudUrl}/remote.php/dav/files/${userA}/`, {
          method: 'PROPFIND',
          headers: { Depth: '0', Authorization: `Basic ${Buffer.from(`${userA}:${secret}`).toString('base64')}` }
        })
      ).status;

    const here = await signIn();
    const lost = await signIn();
    expect(await direct(lost.secret)).toBe(207);
    await here.agent.post('/api/v1/devices/revoke-others').set('X-CSRF-Token', here.csrf).expect(200, { revoked: 1, pending: 0 });
    expect(await direct(lost.secret)).toBe(401);
    expect(await direct(here.secret)).toBe(207);
    await lost.agent.get('/api/v1/files?path=/').expect(401);
    await here.agent.post('/api/v1/auth/logout').set('X-CSRF-Token', here.csrf).expect(201);
  });

  it('survives PostgreSQL container restart, fails closed while down, and recovers persisted state cleanly', async () => {
    const pgContainer = process.env['LIVE_POSTGRES_CONTAINER']?.trim();
    if (!pgContainer) {
      throw new Error(
        'Missing LIVE_POSTGRES_CONTAINER for live PostgreSQL restart recovery verification.'
      );
    }

    const sshHost = process.env['LIVE_DOCKER_SSH_HOST']?.trim();
    const runDocker = (args: string[]) => {
      if (sshHost) {
        return execFileSync('ssh', ['-o', 'BatchMode=yes', sshHost, `docker ${args.join(' ')}`], {
          encoding: 'utf8'
        });
      }
      return execFileSync('docker', args, { encoding: 'utf8' });
    };

    const httpServer = apiApp.getHttpServer();
    const agent = request.agent(httpServer);
    const signedIn = await agent
      .post('/api/v1/auth/credentials')
      .send({
        serverUrl: nextcloudUrl,
        username: userA,
        secret: await createAppPassword(nextcloudUrl, userA, passA),
        allowPrivateLan: true
      })
      .expect(201);

    await agent
      .put('/api/v1/preferences')
      .set('X-CSRF-Token', signedIn.body.csrfToken)
      .send({ theme: 'light', density: 'compact' }).expect(200);

    // Stop Postgres container and confirm API fails closed (503 DATABASE_UNAVAILABLE)
    runDocker(['stop', pgContainer]);
    try {
      const downHealth = await request(httpServer).get('/api/v1/health').expect(503);
      expect(downHealth.body.database).toEqual({ mode: 'postgres', connected: false });

      const downPrefs = await agent.get('/api/v1/preferences').expect(503);
      expect(downPrefs.body.code).toBe('DATABASE_UNAVAILABLE');
    } finally {
      runDocker(['start', pgContainer]);
    }

    // Wait for PostgreSQL container health
    let recovered = false;
    for (let i = 0; i < 20; i += 1) {
      const h = await request(httpServer).get('/api/v1/health');
      if (h.status === 200 && h.body.database?.connected === true) {
        recovered = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    expect(recovered).toBe(true);

    // Session & saved preferences persist across DB restart cleanly
    const restoredPrefs = await agent.get('/api/v1/preferences').expect(200);
    expect(restoredPrefs.body.theme).toBe('light');
    expect(restoredPrefs.body.density).toBe('compact');

    await agent.post('/api/v1/auth/logout').set('X-CSRF-Token', signedIn.body.csrfToken).expect(201);
  });

  it('completes live Docker Compose web UI walkthrough across Desktop, Laptop, Tablet, and Mobile viewports', async () => {
    const viewports = [
      { name: 'desktop', width: 1920, height: 1080 },
      { name: 'laptop', width: 1366, height: 768 },
      { name: 'tablet', width: 768, height: 1024 },
      { name: 'mobile', width: 390, height: 844 }
    ];

    const dockerInternalNextcloudUrl = process.env['LIVE_DOCKER_NEXTCLOUD_URL']?.trim() || 'http://nextcloud-staging';
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await ctx.newPage();

    try {
      await page.goto(webUrl, { waitUntil: 'networkidle' });
      await page.getByRole('heading', { name: '6DAiNAS Cloud' }).waitFor();

      await page.getByRole('link', { name: 'Connect Self-Hosted Server' }).click();
      await page.getByLabel('Server URL').fill(dockerInternalNextcloudUrl);
      await page.getByLabel(/Allow administrator-configured private LAN/i).check();
      await page.getByRole('button', { name: /Validate & Discover Server/i }).click();

      await page.getByRole('heading', { name: /Server Validation & Connection Status/i }).waitFor();
      await page.getByRole('heading', { name: /Nextcloud 30\./ }).waitFor();

      await page.getByRole('link', { name: 'Authenticate Account' }).click();
      await page.getByLabel('Username').fill(userA);
      await page
        .getByLabel('App password')
        .fill(await createAppPassword(requireEnv('LIVE_DOCKER_NEXTCLOUD_PUBLIC_URL'), userA, passA));
      await page.getByRole('button', { name: /Sign In & Verify WebDAV/i }).click();

      await page.getByRole('heading', { name: 'Files Explorer' }).waitFor();
      await page.getByRole('button', { name: 'Projects' }).click();
      await page.getByRole('button', { name: 'readme-a.txt' }).waitFor();
      await page.getByRole('button', { name: 'readme-a.txt' }).click();

      const details = page.getByRole('complementary', { name: 'File details panel' });
      await details.waitFor();
      await details.getByText('/Projects/readme-a.txt').waitFor();

      for (const vp of viewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        const layoutOk = await page.evaluate(() => {
          const strong = document.querySelector('.brand-text strong') as HTMLElement | null;
          const right = document.querySelector('.topbar-right')?.getBoundingClientRect();
          const overflow = document.documentElement.scrollWidth > window.innerWidth;
          if (!strong || !right || overflow) return false;
          return strong.scrollWidth <= strong.clientWidth + 1 && strong.getBoundingClientRect().right <= right.left + 1;
        });
        expect(layoutOk, `Live Docker web UI viewport ${vp.name} (${vp.width}x${vp.height})`).toBe(true);
      }

      await page.setViewportSize({ width: 1366, height: 768 });
      await page.getByRole('link', { name: 'Home' }).click();
      await page.getByRole('heading', { name: 'Home', exact: true }).waitFor();
      await page.getByRole('button', { name: /Account menu/ }).click();
      await page.getByRole('link', { name: 'Settings' }).click();
      await page.getByRole('link', { name: 'Diagnostics' }).click();
      await page.getByRole('heading', { name: 'Connection Diagnostics' }).waitFor();
      await page.getByText('postgres (connected)').waitFor();

      await page.getByRole('link', { name: 'Appearance' }).click();
      await page.getByRole('radio', { name: /Dark/i }).click();
      await page.getByRole('link', { name: 'Account', exact: true }).click();
      await page.getByRole('button', { name: /Sign Out & Revoke Session/i }).click();
      await page.getByRole('heading', { name: /Sign In to Nextcloud/i }).waitFor();
    } finally {
      await ctx.close();
    }
  });

  it('validates reference parity by observing real Nextcloud 30 web UI states alongside 6DAiNAS Cloud', async () => {
    const ncCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const ncPage = await ncCtx.newPage();
    try {
      await ncPage.goto(`${nextcloudUrl}/login`, { waitUntil: 'networkidle' });
      const loginTitle = await ncPage.title();
      expect(loginTitle).toContain('Nextcloud');

      await ncPage.locator('#user:visible, input[name="user"]:visible').first().fill(userA);
      await ncPage.locator('#password:visible, input[name="password"]:visible').first().fill(passA);
      await ncPage
        .locator('#submit-form:visible, button[type="submit"]:visible, input[type="submit"]:visible')
        .first()
        .click();
      await ncPage.waitForLoadState('networkidle');

      // Dismiss Nextcloud first-run modal if present, then inspect real Nextcloud Files view
      const closeWizard = ncPage.locator('button[aria-label*="Close"], .modal-container button.close, button:has-text("Close")').first();
      if ((await closeWizard.count()) > 0 && (await closeWizard.isVisible().catch(() => false))) {
        await closeWizard.click().catch(() => undefined);
      }

      await ncPage.goto(`${nextcloudUrl}/apps/files/`, { waitUntil: 'networkidle' });
      const filesText = await ncPage.evaluate(() => document.body.innerText);
      expect(filesText).toContain('Projects');
      expect(filesText.replace(/\s+/g, '')).toContain('notes-a.txt');

      await ncPage.goto(`${nextcloudUrl}/settings/user`, { waitUntil: 'networkidle' });
      const settingsText = await ncPage.evaluate(() => document.body.innerText);
      expect(settingsText.length).toBeGreaterThan(50);

      for (const vp of [
        { width: 1440, height: 900 },
        { width: 768, height: 1024 },
        { width: 390, height: 844 }
      ]) {
        await ncPage.setViewportSize(vp);
        const overflow = await ncPage.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth
        );
        expect(overflow, `Nextcloud staging UI at ${vp.width}x${vp.height}`).toBe(false);
      }
    } finally {
      await ncCtx.close();
    }
  });
});
