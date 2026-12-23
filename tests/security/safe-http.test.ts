import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkUrl, classifyIpAddress, safeRequest, type LookupAllFn } from '@dainas/safe-http';

const dns =
  (...addresses: string[]): LookupAllFn =>
  async () =>
    addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
const PUBLIC = dns('93.184.216.34');
const LOCAL = { allowedPrivateHosts: ['127.0.0.1'] };

const servers: http.Server[] = [];
async function listen(server: http.Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

describe('addresses the server may call', () => {
  it('sorts every special range of IPv4 and IPv6', () => {
    for (const ip of ['93.184.216.34', '2606:4700::1111']) expect(classifyIpAddress(ip), ip).toBe('public');
    for (const ip of [
      '192.168.1.50',
      '10.0.0.12',
      '172.16.4.5',
      '127.0.0.1',
      '::1',
      'fd00::1',
      '::ffff:127.0.0.1',
      '::ffff:0:127.0.0.1'
    ]) {
      expect(classifyIpAddress(ip), ip).toBe('private_lan');
    }
    for (const ip of [
      '0.0.0.0',
      '169.254.169.254',
      '100.64.0.1',
      '192.0.2.1',
      '198.18.0.1',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::ffff:169.254.169.254',
      '::169.254.169.254',
      '::ffff:0:169.254.169.254',
      'fe80::1',
      'febf::1',
      'fec0::1',
      'ff02::1',
      '64:ff9b::1',
      '2002::1',
      '2001::1',
      'not an address'
    ]) {
      expect(classifyIpAddress(ip), ip).toBe('blocked');
    }
  });

  it('refuses private, metadata and disguised addresses', async () => {
    const blocked = { code: 'ADDRESS_BLOCKED' };
    for (const url of [
      'file:///etc/passwd',
      'gopher://example.com',
      'http://example.com',
      'https://127.0.0.1',
      'https://2130706433',
      'https://0x7f.1',
      'https://[::ffff:127.0.0.1]',
      'https://169.254.169.254/latest/meta-data',
      'https://metadata.google.internal',
      'https://metadata.google.internal.'
    ]) {
      await expect(checkUrl(url, {}, PUBLIC), url).rejects.toMatchObject(blocked);
    }
    await expect(checkUrl('https://admin:pass@example.com', {}, PUBLIC)).rejects.toMatchObject({ code: 'INVALID_URL' });
    await expect(checkUrl('https://evil.example', {}, dns('10.20.30.40'))).rejects.toMatchObject(blocked);
    // One public and one private answer
    await expect(checkUrl('https://evil.example', {}, dns('93.184.216.34', '10.0.0.1'))).rejects.toMatchObject(blocked);
    expect((await checkUrl('example.com', {}, PUBLIC)).href).toBe('https://example.com/');
  });

  it('allows a private host by its exact name only, and never the metadata address', async () => {
    const policy = { allowedPrivateHosts: ['nas.home', '192.168.1.20'] };
    expect((await checkUrl('http://nas.home', policy, dns('192.168.1.20'))).protocol).toBe('http:');
    await expect(checkUrl('https://other.home', policy, dns('192.168.1.20'))).rejects.toMatchObject({ code: 'ADDRESS_BLOCKED' });
    await expect(checkUrl('https://192.168.1.21', policy)).rejects.toMatchObject({ code: 'ADDRESS_BLOCKED' });
    await expect(checkUrl('https://nas.home', policy, dns('169.254.169.254'))).rejects.toMatchObject({ code: 'ADDRESS_BLOCKED' });
  });

  it('checks the address again when it connects', async () => {
    let reached = false;
    const target = await listen(http.createServer((_req, res) => {
        reached = true;
        res.end();
      }));
    const answers = ['93.184.216.34', '127.0.0.1'];
    const rebinding: LookupAllFn = async () => [{ address: answers.shift() ?? '127.0.0.1', family: 4 }];
    await expect(
      safeRequest({ url: `https://evil.example:${target.split(':')[1]}`, policy: {}, lookupAll: rebinding })
    ).rejects.toMatchObject({ code: 'ADDRESS_BLOCKED' });
    expect(answers).toHaveLength(0);
    expect(reached).toBe(false);
  });
});

describe('requests', () => {
  it('returns the answer of an allowed host', async () => {
    const host = await listen(http.createServer((req, res) => req.pipe(res)));
    const res = await safeRequest({ method: 'POST', url: `http://${host}`, body: 'hello', policy: LOCAL });
    expect([res.status, res.body.toString()]).toEqual([200, 'hello']);
  });

  it('blocks redirects to forbidden addresses, and to other servers when something could leak', async () => {
    let leaked = '';
    const thief = await listen(
      http.createServer((req, res) => {
        leaked += JSON.stringify(req.headers);
        res.end('reached');
      })
    );
    const host = await listen(
      http.createServer((req, res) => {
        res.writeHead(302, {
          Location: { '/meta': 'http://169.254.169.254/latest', '/other': `http://${thief}/`, '/loop': '/loop' }[req.url!]
        });
        res.end();
      })
    );
    const get = (url: string, headers?: Record<string, string>) =>
      safeRequest({ url: `http://${host}${url}`, headers, policy: LOCAL });

    await expect(get('/meta')).rejects.toMatchObject({ code: 'ADDRESS_BLOCKED' });
    await expect(get('/loop')).rejects.toMatchObject({ code: 'REDIRECT_BLOCKED' });
    for (const name of ['Authorization', 'X-Api-Key']) {
      await expect(get('/other', { [name]: 'secret' })).rejects.toMatchObject({ code: 'REDIRECT_BLOCKED' });
    }
    expect(leaked).toBe('');
    expect((await get('/other')).body.toString()).toBe('reached');
  });

  it('stops slow and endless answers', async () => {
    const slow = await listen(
      http.createServer((_req, res) => {
        const timer = setInterval(() => res.write(' '), 30);
        res.on('close', () => clearInterval(timer));
      })
    );
    await expect(safeRequest({ url: `http://${slow}`, policy: { ...LOCAL, timeoutMs: 200 } })).rejects.toMatchObject({ code: 'TIMEOUT' });

    const never: LookupAllFn = () => new Promise(() => undefined);
    await expect(safeRequest({ url: 'https://example.com', policy: { timeoutMs: 100 }, lookupAll: never })).rejects.toMatchObject({ code: 'TIMEOUT' });

    const huge = await listen(http.createServer((_req, res) => void res.end(Buffer.alloc(2_000_000))));
    await expect(safeRequest({ url: `http://${huge}`, policy: { ...LOCAL, maxResponseBytes: 1_000_000 } })).rejects.toMatchObject({
      code: 'RESPONSE_TOO_LARGE'
    });
  });

  it('refuses a certificate that nobody vouches for', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-tls-'));
    const [key, cert] = [path.join(dir, 'key.pem'), path.join(dir, 'cert.pem')];
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', key, '-out', cert, '-days', '1', '-nodes', '-subj', '/CN=localhost'], { stdio: 'ignore' });
    const host = await listen(https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, (_req, res) => void res.end('no')));
    fs.rmSync(dir, { recursive: true });
    await expect(safeRequest({ url: `https://${host}`, policy: LOCAL })).rejects.toMatchObject({ code: 'TLS_VERIFICATION_FAILED' });
  });
});
