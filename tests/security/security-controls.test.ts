import http from 'node:http';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  classifyIpAddress,
  NextcloudProvider,
  ProviderNetworkError,
  safeHttpRequest,
  validateAndResolveTarget,
  type LookupAllFn
} from '@dainas/nextcloud-provider';
import { loadApiRuntimeConfig } from '../../apps/api/src/providers/runtime-config';
import { createConfiguredApp } from '../../apps/api/src/create-app';
import request from 'supertest';
import { startNextcloudFixtureServer } from '../integration/nextcloud-fixture';

describe('SSRF, DNS rebinding, TLS verification, redaction, and user isolation', () => {
  it('classifies public, private LAN, and all special-purpose blocked IPv4/IPv6 ranges', () => {
    expect(classifyIpAddress('93.184.216.34')).toBe('public');
    expect(classifyIpAddress('192.168.1.50')).toBe('private_lan');
    expect(classifyIpAddress('10.0.0.12')).toBe('private_lan');
    expect(classifyIpAddress('172.16.4.5')).toBe('private_lan');
    expect(classifyIpAddress('127.0.0.1')).toBe('private_lan');
    expect(classifyIpAddress('::1')).toBe('private_lan');
    expect(classifyIpAddress('::ffff:127.0.0.1')).toBe('private_lan');

    // Blocked special-purpose ranges (metadata, CGNAT, benchmark, NAT64, 6to4, full fe80::/10, fec0::/10, IPv4-compatible)
    expect(classifyIpAddress('169.254.169.254')).toBe('blocked');
    expect(classifyIpAddress('::ffff:169.254.169.254')).toBe('blocked');
    expect(classifyIpAddress('::169.254.169.254')).toBe('blocked');
    expect(classifyIpAddress('::ffff:0:127.0.0.1')).toBe('private_lan');
    expect(classifyIpAddress('::ffff:0:169.254.169.254')).toBe('blocked');
    expect(classifyIpAddress('fe80::1')).toBe('blocked');
    expect(classifyIpAddress('fe90::1')).toBe('blocked');
    expect(classifyIpAddress('febf::1')).toBe('blocked');
    expect(classifyIpAddress('fec0::1')).toBe('blocked');
    expect(classifyIpAddress('64:ff9b::1')).toBe('blocked');
    expect(classifyIpAddress('2002::1')).toBe('blocked');
    expect(classifyIpAddress('198.18.0.1')).toBe('blocked');
    expect(classifyIpAddress('192.0.2.1')).toBe('blocked');
    expect(classifyIpAddress('100.64.0.1')).toBe('blocked');
  });

  it('blocks SSRF targets, credentials-in-URL, forbidden protocols, and metadata hosts', async () => {
    const publicDns: LookupAllFn = async () => [{ address: '93.184.216.34', family: 4 }];

    await expect(
      validateAndResolveTarget('file:///etc/passwd', { allowPrivateLan: false }, publicDns)
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });

    await expect(
      validateAndResolveTarget('https://admin:pass@cloud.example.com', { allowPrivateLan: false }, publicDns)
    ).rejects.toMatchObject({ code: 'INVALID_URL' });

    await expect(
      validateAndResolveTarget('https://169.254.169.254/latest/meta-data', { allowPrivateLan: true }, publicDns)
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });

    await expect(
      validateAndResolveTarget('https://metadata.google.internal', { allowPrivateLan: true }, publicDns)
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });

    const rebindingDns: LookupAllFn = async () => [{ address: '10.20.30.40', family: 4 }];
    await expect(
      validateAndResolveTarget('https://evil.example.com', { allowPrivateLan: false }, rebindingDns)
    ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });
  });

  it('prevents unauthenticated request allowPrivateLan flag from bypassing ALLOW_PRIVATE_LAN_SERVERS=false', async () => {
    const app = await createConfiguredApp({
      config: {
        allowPrivateLanServers: false,
        allowInsecureHttpLan: false,
        sessionEncryptionKey: 'test-session-encryption-key-32bytes!'
      }
    });
    await app.init();

    try {
      const res = await request(app.getHttpServer())
        .post('/api/v1/servers/discover')
        .send({ serverUrl: 'https://127.0.0.1:9999', allowPrivateLan: true })
        .expect(403);
      expect(res.body.code).toBe('SSRF_BLOCKED');
    } finally {
      await app.close();
    }
  });

  it('blocks HTTP redirects to private/metadata IPs and blocks cross-origin authenticated redirects', async () => {
    let targetLeakedAuth = false;
    const secondServer = http.createServer((req, res) => {
      if (req.headers['authorization']) {
        targetLeakedAuth = true;
      }
      res.end('ok');
    });
    await new Promise<void>((resolve) => secondServer.listen(0, '127.0.0.1', resolve));
    const secondPort = (secondServer.address() as AddressInfo).port;

    const firstServer = http.createServer((req, res) => {
      if (req.url === '/status.php') {
        res.statusCode = 302;
        res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/');
        res.end();
        return;
      }
      if (req.url === '/cross-origin') {
        res.statusCode = 302;
        res.setHeader('Location', `http://127.0.0.1:${secondPort}/steal`);
        res.end();
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    await new Promise<void>((resolve) => firstServer.listen(0, '127.0.0.1', resolve));
    const firstPort = (firstServer.address() as AddressInfo).port;
    const provider = new NextcloudProvider();

    try {
      await expect(
        provider.discoverServer(`http://127.0.0.1:${firstPort}`, {
          allowPrivateLan: true,
          allowInsecureHttpLan: true
        })
      ).rejects.toMatchObject({ code: 'SSRF_BLOCKED' });

      await expect(
        safeHttpRequest({
          method: 'GET',
          url: `http://127.0.0.1:${firstPort}/cross-origin`,
          headers: { Authorization: 'Basic YWxpY2U6c2VjcmV0' },
          policy: { allowPrivateLan: true, allowInsecureHttpLan: true }
        })
      ).rejects.toMatchObject({ code: 'REDIRECT_BLOCKED' });
      expect(targetLeakedAuth).toBe(false);
    } finally {
      await new Promise<void>((resolve) => firstServer.close(() => resolve()));
      await new Promise<void>((resolve) => secondServer.close(() => resolve()));
    }
  });

  it('enforces overall deadline timeout against slow trickle responses', async () => {
    const trickleServer = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const iv = setInterval(() => {
        if (!res.writableEnded) {
          res.write(' ');
        }
      }, 40);
      res.on('close', () => clearInterval(iv));
    });

    await new Promise<void>((resolve) => trickleServer.listen(0, '127.0.0.1', resolve));
    const port = (trickleServer.address() as AddressInfo).port;
    const provider = new NextcloudProvider();

    try {
      await expect(
        provider.discoverServer(`http://127.0.0.1:${port}`, {
          allowPrivateLan: true,
          allowInsecureHttpLan: true,
          timeoutMs: 220
        })
      ).rejects.toMatchObject({ code: 'TIMEOUT' });
    } finally {
      await new Promise<void>((resolve) => trickleServer.close(() => resolve()));
    }
  });

  it('fails closed when a server presents an untrusted self-signed TLS certificate', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-tls-'));
    const keyPath = path.join(tmpDir, 'key.pem');
    const certPath = path.join(tmpDir, 'cert.pem');

    const generateCert = (): boolean => {
      const candidates = ['openssl', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'];
      for (const bin of candidates) {
        try {
          execFileSync(bin, [
            'req',
            '-x509',
            '-newkey',
            'rsa:2048',
            '-keyout',
            keyPath,
            '-out',
            certPath,
            '-days',
            '1',
            '-nodes',
            '-subj',
            '/CN=localhost'
          ]);
          return true;
        } catch {
          // Try next openssl path
        }
      }
      return false;
    };

    expect(generateCert()).toBe(true);

    const tlsServer = https.createServer(
      { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) },
      (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ installed: true, version: '35.0.3' }));
      }
    );

    await new Promise<void>((resolve) => tlsServer.listen(0, '127.0.0.1', resolve));
    const port = (tlsServer.address() as AddressInfo).port;
    const provider = new NextcloudProvider();

    try {
      await expect(
        provider.discoverServer(`https://127.0.0.1:${port}`, { allowPrivateLan: true })
      ).rejects.toBeInstanceOf(ProviderNetworkError);

      try {
        await provider.discoverServer(`https://127.0.0.1:${port}`, { allowPrivateLan: true });
      } catch (err) {
        expect((err as ProviderNetworkError).code).toBe('TLS_VERIFICATION_FAILED');
      }
    } finally {
      await new Promise<void>((resolve) => tlsServer.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails closed on unreachable PostgreSQL without silent fallback to memory', async () => {
    const app = await createConfiguredApp({
      config: {
        databaseUrl: 'postgresql://dainas:bad@127.0.0.1:1/dainas_cloud',
        sessionEncryptionKey: 'test-session-encryption-key-32bytes!'
      }
    });
    await app.init();
    try {
      const health = await request(app.getHttpServer()).get('/api/v1/health').expect(503);
      expect(health.body.status).toBe('degraded');
      expect(health.body.database).toEqual({ mode: 'postgres', connected: false });
    } finally {
      await app.close();
    }
  });

  it('enforces two-user isolation across files, preferences, and diagnostics, and rejects weak prod keys / unreachable Postgres', async () => {
    expect(() =>
      loadApiRuntimeConfig({ nodeEnv: 'production', sessionEncryptionKey: 'too-short' })
    ).toThrow(/SESSION_ENCRYPTION_KEY/);
    expect(() =>
      loadApiRuntimeConfig({
        nodeEnv: 'staging',
        sessionEncryptionKey: 'dev-only-replace-with-64-char-random-hex-key-before-deployment!!'
      })
    ).toThrow(/placeholder/);

    const nc = await startNextcloudFixtureServer();
    const app = await createConfiguredApp({
      config: {
        allowPrivateLanServers: true,
        allowInsecureHttpLan: true,
        sessionEncryptionKey: 'test-session-encryption-key-32bytes!'
      }
    });
    await app.init();

    try {
      const server = app.getHttpServer();
      const agentA = request.agent(server);
      const agentB = request.agent(server);

      const signInA = await agentA
        .post('/api/v1/auth/credentials')
        .send({
          serverUrl: nc.baseUrl,
          username: 'alice',
          secret: 'alice-secret-token',
          allowPrivateLan: true
        })
        .expect(201);

      await agentB
        .post('/api/v1/auth/credentials')
        .send({
          serverUrl: nc.baseUrl,
          username: 'bob',
          secret: 'bob-secret-token',
          allowPrivateLan: true
        })
        .expect(201);

      const filesA = await agentA.get('/api/v1/files?path=/').expect(200);
      const filesB = await agentB.get('/api/v1/files?path=/').expect(200);

      expect(filesA.body.items.map((i: { name: string }) => i.name)).toContain('AliceNotes.md');
      expect(filesA.body.items.map((i: { name: string }) => i.name)).not.toContain('BobPrivate.pdf');

      expect(filesB.body.items.map((i: { name: string }) => i.name)).toContain('BobPrivate.pdf');
      expect(filesB.body.items.map((i: { name: string }) => i.name)).not.toContain('AliceNotes.md');

      await agentA
        .put('/api/v1/preferences')
        .set('X-CSRF-Token', signInA.body.csrfToken)
        .send({ theme: 'dark', density: 'compact' }).expect(200);
      const prefsB = await agentB.get('/api/v1/preferences').expect(200);
      expect(prefsB.body.theme).toBe('system');

      // Diagnostics isolation: unauthenticated gets 0 events; Alice only sees Alice's events
      const unauthDiag = await request(server).get('/api/v1/diagnostics').expect(200);
      expect(unauthDiag.body.recentEvents).toEqual([]);

      const diagA = await agentA.get('/api/v1/diagnostics').expect(200);
      expect(diagA.body.recentEvents.length).toBeGreaterThan(0);
      const diagText = JSON.stringify(diagA.body);
      expect(diagText).not.toContain('alice-secret-token');
      expect(diagText).not.toContain('bob-secret-token');
      expect(diagText).not.toContain('bob');
    } finally {
      await app.close();
      await nc.close();
    }
  });
});
