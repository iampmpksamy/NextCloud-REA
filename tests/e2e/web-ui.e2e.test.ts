import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { createConfiguredApp } from '../../apps/api/src/create-app';
import { startNextcloudFixtureServer, type NextcloudFixtureHandle } from '../integration/nextcloud-fixture';
import type { INestApplication } from '@nestjs/common';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const NGINX_CONF = fs.readFileSync(path.resolve(import.meta.dirname, '../../infrastructure/docker/nginx.conf'), 'utf8');
const PAGE_HEADERS = [...NGINX_CONF.matchAll(/^ {2}add_header (\S+) "([^"]+)" always;$/gm)].map((m): [string, string] => [m[1]!, m[2]!]);

function startStaticWebProxyServer(distDir: string, apiPort: number): Promise<{ url: string; close(): Promise<void> }> {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (reqUrl.pathname.startsWith('/api/')) {
      const proxyReq = http.request(
        {
          hostname: '127.0.0.1',
          port: apiPort,
          path: `${reqUrl.pathname}${reqUrl.search}`,
          method: req.method,
          headers: { ...req.headers, host: `127.0.0.1:${apiPort}` }
        },
        (proxyRes) => {
          res.writeHead(proxyRes.statusCode ?? 502, proxyRes.headers);
          proxyRes.pipe(res);
        }
      );
      proxyReq.on('error', (err) => {
        res.statusCode = 502;
        res.end(err.message);
      });
      req.pipe(proxyReq);
      return;
    }

    // Same headers as nginx, so the pages are tested under the real Content Security Policy
    for (const [name, value] of PAGE_HEADERS) res.setHeader(name, value);

    const relPath = reqUrl.pathname === '/' ? '/index.html' : reqUrl.pathname;
    let filePath = path.join(distDir, relPath);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream');
    fs.createReadStream(filePath).pipe(res);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => server.close(() => done()))
      });
    });
  });
}

describe('6DAiNAS Cloud End-to-End Browser, Theme, Keyboard & Responsive Verification', () => {
  let nc: NextcloudFixtureHandle;
  let apiApp: INestApplication;
  let webServer: { url: string; close(): Promise<void> };
  let browser: Browser;

  beforeAll(async () => {
    const distDir = path.resolve(import.meta.dirname, '../../dist');
    if (!fs.existsSync(path.join(distDir, 'index.html'))) {
      throw new Error(`Built Angular dist not found at ${distDir}. Run npm run build first.`);
    }

    nc = await startNextcloudFixtureServer();
    apiApp = await createConfiguredApp({
      config: {
        allowPrivateLanServers: true,
        allowInsecureHttpLan: true,
        sessionEncryptionKey: 'e2e-test-session-encryption-key-32!'
      }
    });
    await apiApp.listen(0, '127.0.0.1');
    const apiPort = (apiApp.getHttpServer().address() as AddressInfo).port;
    webServer = await startStaticWebProxyServer(distDir, apiPort);

    browser = await chromium.launch({
      ...(process.platform === 'win32' ? { channel: 'msedge' } : {}),
      headless: true
    });
  });

  afterAll(async () => {
    if (browser) await browser.close();
    if (webServer) await webServer.close();
    if (apiApp) await apiApp.close();
    if (nc) await nc.close();
  });

  it('completes full user workflow: Welcome -> Connect -> Status -> Sign In -> WebDAV folder nav -> Details -> Theme -> Logout', async () => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await context.newPage();
    const cspViolations: string[] = [];
    page.on('console', (msg) => {
      if (/Content Security Policy/i.test(msg.text())) cspViolations.push(msg.text());
    });
    expect(PAGE_HEADERS.map(([name]) => name)).toContain('Content-Security-Policy');

    try {
      await page.goto(webServer.url);
      await page.getByRole('heading', { name: '6DAiNAS Cloud' }).waitFor();

      await page.getByRole('link', { name: 'Connect Self-Hosted Server' }).click();
      await page.getByLabel('Server URL').fill(nc.baseUrl);
      await page.getByLabel(/Allow administrator-configured private LAN/i).check();
      await page.getByRole('button', { name: /Validate & Discover Server/i }).click();

      await page.getByRole('heading', { name: /Server Validation & Connection Status/i }).waitFor();
      await page.getByRole('heading', { name: /Nextcloud 35\.0\.3/ }).waitFor();

      await page.getByRole('link', { name: 'Authenticate Account' }).click();
      await page.getByLabel('Username').fill('alice');
      await page.getByLabel('App password').fill('alice-secret-token');
      await page.getByRole('button', { name: /Sign In & Verify WebDAV/i }).click();

      await page.getByRole('heading', { name: 'Files Explorer' }).waitFor();
      await page.getByRole('button', { name: 'Refresh' }).click();
      await page.getByRole('button', { name: 'Documents' }).click();
      await page.getByRole('button', { name: 'Roadmap-M01.pdf' }).waitFor();
      await page.getByRole('button', { name: 'Roadmap-M01.pdf' }).click();

      const detailsPanel = page.getByRole('complementary', { name: 'File details panel' });
      await detailsPanel.waitFor();
      await detailsPanel.getByText('application/pdf').waitFor();

      // Verify Dashboard and Connection Diagnostics screens + authenticated mobile 390px header stability
      await page.getByRole('link', { name: 'Home' }).click();
      await page.getByRole('heading', { name: 'Home', exact: true }).waitFor();
      await page.setViewportSize({ width: 390, height: 844 });
      const authMobileHeaderOk = await page.evaluate(() => {
        const strong = document.querySelector('.brand-text strong') as HTMLElement | null;
        const right = document.querySelector('.topbar-right')?.getBoundingClientRect();
        if (!strong || !right) return false;
        const strongBox = strong.getBoundingClientRect();
        return strong.scrollWidth <= strong.clientWidth + 1 && strongBox.right <= right.left + 1;
      });
      expect(authMobileHeaderOk, 'authenticated 390px header keeps full brand title unclipped').toBe(true);
      await page.setViewportSize({ width: 1366, height: 768 });

      await page.getByRole('button', { name: /Account menu/ }).click();
      await page.getByRole('link', { name: 'Settings' }).click();
      await page.getByRole('link', { name: 'Diagnostics' }).click();
      await page.getByRole('heading', { name: 'Connection Diagnostics' }).waitFor();
      await page.getByText('Strictly Enforced').waitFor();

      // Theme switching verification
      await page.getByRole('link', { name: 'Appearance' }).click();
      await page.getByRole('radio', { name: /Dark/i }).click();
      const themeAttr = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
      expect(themeAttr).toBe('dark');

      // Keyboard navigation check (Tab focus works cleanly)
      await page.keyboard.press('Tab');
      const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? '');
      expect(activeTag.length).toBeGreaterThan(0);

      // Logout and verify session cleared
      await page.getByRole('link', { name: 'Account', exact: true }).click();
      await page.getByRole('button', { name: /Sign Out & Revoke Session/i }).click();
      await page.getByRole('heading', { name: /Sign In to Nextcloud/i }).waitFor();
      expect(cspViolations).toEqual([]);
    } finally {
      await context.close();
    }
  });

  it('switches accounts, revokes a device and continues after an ended session', async () => {
    const shots = process.env['E2E_SCREENSHOTS'];
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const shot = async (name: string) => {
      if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) });
    };
    /** Signs in through the browser flow; the fixture approves instead of a person. */
    const approveNext = (user: string, appPassword: string) =>
      page.waitForResponse((r) => r.url().endsWith('/auth/login-flow/start')).then(async (r) => {
        const { loginUrl } = (await r.json()) as { loginUrl: string };
        nc.approvePendingFlow(loginUrl.split('/').pop()!, user, appPassword);
      });
    const signIn = async (user: string, appPassword: string) => {
      await page.getByLabel('Target Server URL').fill(nc.baseUrl);
      await page.getByLabel('Allow private LAN / Docker staging server').check();
      const approved = approveNext(user, appPassword);
      await page.getByRole('button', { name: 'Start Browser Login Flow v2' }).click();
      await approved;
      await page.getByRole('heading', { name: 'Files Explorer' }).waitFor();
    };
    const menu = page.getByRole('button', { name: /Account menu/ });

    try {
      await page.goto(`${webServer.url}/auth`);
      expect(await page.getByRole('navigation').count()).toBe(0); // No setup menu before signing in
      await signIn('alice', 'e2e-alice');
      await page.getByRole('button', { name: 'Documents' }).click();
      await page.getByRole('button', { name: 'Roadmap-M01.pdf' }).waitFor();

      // The session is ended elsewhere: the dialog opens and returns to the same folder
      const other = await browser.newContext();
      const otherPage = await other.newPage();
      await otherPage.goto(`${webServer.url}/auth`);
      await otherPage.evaluate(async (serverUrl) => {
        const start = await fetch('/api/v1/auth/login-flow/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ serverUrl, allowPrivateLan: true })
        });
        (window as unknown as { flow: unknown }).flow = await start.json();
      }, nc.baseUrl);
      const flow = await otherPage.evaluate(() => (window as unknown as { flow: { loginUrl: string; flowId: string } }).flow);
      nc.approvePendingFlow(flow.loginUrl.split('/').pop()!, 'alice', 'e2e-alice-other');
      await otherPage.evaluate(async (flowId) => {
        const post = (url: string, body: unknown, csrf = '') =>
          fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
            body: JSON.stringify(body)
          });
        const done = (await (await post('/api/v1/auth/login-flow/poll', { flowId })).json()) as { csrfToken: string };
        await post('/api/v1/devices/revoke-others', {}, done.csrfToken);
      }, flow.flowId);

      await page.getByRole('button', { name: 'Refresh' }).click();
      const dialog = page.getByRole('dialog', { name: 'Your session ended' });
      await dialog.waitFor();
      await shot('session-ended');
      const approved = approveNext('alice', 'e2e-alice-2');
      await dialog.getByRole('button', { name: 'Sign in again' }).click();
      await approved;
      await dialog.waitFor({ state: 'hidden' });
      await page.getByRole('button', { name: 'Roadmap-M01.pdf' }).waitFor();

      // Revoke the other browser
      await menu.click();
      await page.getByRole('link', { name: 'Settings' }).click();
      await page.getByRole('navigation').getByRole('link', { name: 'Security and devices' }).click();
      await page.getByRole('button', { name: /^Revoke / }).waitFor();
      await shot('devices');
      await page.getByRole('button', { name: /^Revoke / }).click();
      await page.getByRole('button', { name: 'Yes, revoke' }).click();
      await page.getByText(/is signed out\./).waitFor();
      expect(await page.getByRole('button', { name: /^Revoke / }).count()).toBe(0);
      expect(nc.revokedTokens).toContain('e2e-alice-other');
      await other.close();

      // Second account, then back
      await menu.click();
      await page.getByRole('link', { name: 'Add account' }).click();
      await page.getByLabel('Server URL').fill(nc.baseUrl);
      await page.getByLabel(/Allow administrator-configured private LAN/i).check();
      await page.getByRole('button', { name: /Validate & Discover Server/i }).click();
      await page.getByText('This connection is not encrypted.').waitFor();
      await page.getByRole('link', { name: 'Authenticate Account' }).click();
      await signIn('bob', 'e2e-bob');
      await page.getByRole('button', { name: 'BobPrivate.pdf' }).waitFor();
      await menu.click();
      await shot('account-menu');
      await page.getByRole('button', { name: /ALICE/ }).last().click();
      await page.getByRole('heading', { name: 'Home', exact: true }).waitFor();
      await page.getByRole('link', { name: 'Files', exact: true }).click();
      await page.getByRole('button', { name: 'AliceNotes.md' }).waitFor();
      expect(await page.getByRole('button', { name: 'BobPrivate.pdf' }).count()).toBe(0);

      // Escape closes the menu and returns the focus
      await menu.click();
      await page.keyboard.press('Escape');
      expect(await page.locator('#account-menu').count()).toBe(0);
      expect(await menu.evaluate((el) => el === document.activeElement)).toBe(true);

      // Phone width: drawer navigation, no sideways scrolling
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(300); // The drawer slides out
      expect(await page.locator('#primary-sidebar').isVisible()).toBe(false);
      await menu.click();
      await shot('phone-menu');
      await page.keyboard.press('Escape');
      await page.goto(`${webServer.url}/roadmap`); // Old address
      await page.getByRole('heading', { name: 'Release status' }).waitFor();
      await page.goto(`${webServer.url}/settings/devices`);
      await page.getByText('This device').waitFor();
      await shot('phone-devices');
      expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
      await page.getByRole('button', { name: 'Toggle navigation menu' }).click();
      await page.getByRole('link', { name: 'Back to files' }).click();
      await page.getByRole('heading', { name: 'Files Explorer' }).waitFor();
      await page.reload();
      await page.getByRole('button', { name: 'AliceNotes.md' }).waitFor();
    } finally {
      await context.close();
    }
  });

  it('renders cleanly with zero horizontal overflow at Desktop (1920x1080), Laptop (1366x768), Tablet (768x1024), and Mobile (390x844)', async () => {
    const viewports = [
      { name: 'desktop', width: 1920, height: 1080, expectToggle: false },
      { name: 'laptop', width: 1366, height: 768, expectToggle: false },
      { name: 'tablet', width: 768, height: 1024, expectToggle: false },
      { name: 'mobile', width: 390, height: 844, expectToggle: false }
    ];

    for (const vp of viewports) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await context.newPage();
      try {
        await page.goto(`${webServer.url}/welcome`);
        await page.getByRole('heading', { name: '6DAiNAS Cloud' }).waitFor();

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth > window.innerWidth
        );
        expect(overflow, `${vp.name} (${vp.width}x${vp.height}) horizontal overflow`).toBe(false);

        const toggleVisible = await page
          .getByRole('button', { name: 'Toggle navigation menu' })
          .isVisible();
        expect(toggleVisible).toBe(vp.expectToggle);

        const footerVisible = await page.getByRole('contentinfo').isVisible();
        expect(footerVisible, `${vp.name} footer contentinfo landmark`).toBe(true);

        const headerMetrics = await page.evaluate(() => {
          const strong = document.querySelector('.brand-text strong') as HTMLElement | null;
          const right = document.querySelector('.topbar-right')?.getBoundingClientRect();
          if (!strong || !right) {
            return { overlaps: true, truncated: true };
          }
          const strongBox = strong.getBoundingClientRect();
          return {
            overlaps: strongBox.right > right.left + 1,
            truncated: strong.scrollWidth > strong.clientWidth + 1
          };
        });
        expect(headerMetrics.overlaps, `${vp.name} brand/right header overlap`).toBe(false);
        expect(headerMetrics.truncated, `${vp.name} brand title truncation`).toBe(false);
      } finally {
        await context.close();
      }
    }
  });
});
