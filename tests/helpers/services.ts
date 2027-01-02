import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { TestServer } from './test-server';
import { root } from './web';

const program = path.join(process.env['CARGO_TARGET_DIR'] ?? path.join(root, 'crates/target'), 'debug/dainas-server');

export interface TestServices {
  port: number;
  url: string;
  /** Everything it wrote so far */
  log(): string;
  process: ChildProcess;
  close(): Promise<void>;
}

/** The part of the server that is written in Rust, beside a running API. Built with `npm run build:services`. */
export async function startServices(server: TestServer, options: { certificates?: string[]; allowed?: string[]; pictures?: string[]; port?: number; talkCheckMs?: number; talkRingsMs?: number; talkAwayMs?: number; turn?: { urls: string; secret: string }; office?: { url: string; address: string; callback?: string; checkMs?: number } } = {}): Promise<TestServices> {
  if (!fs.existsSync(program)) throw new Error('Run "npm run build:services" first.');
  const http = server.app.getHttpServer() as { listening: boolean; address(): AddressInfo };
  if (!http.listening) await server.app.listen(0, '127.0.0.1');
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'dainas-services-'));
  const trusted = path.join(folder, 'trusted.pem');
  fs.writeFileSync(trusted, (options.certificates ?? []).join('\n'));
  const port = options.port ?? (await freePort());
  const child = spawn(program, {
    env: {
      SERVICES_PORT: String(port),
      API_URL: `http://127.0.0.1:${http.address().port}`,
      DATABASE_URL: server.storage.databaseUrl,
      DATA_DIR: server.storage.dataDir,
      ALLOWED_PRIVATE_HOSTS: (options.allowed ?? ['localhost']).join(','),
      TEST_PICTURE_HOSTS: (options.pictures ?? ['localhost']).join(','),
      ...(options.office ? { OFFICE_URL: options.office.url, OFFICE_ADDRESS: options.office.address, OFFICE_CALLBACK: options.office.callback ?? `http://127.0.0.1:${port}`, TEST_OFFICE_CHECK_MS: String(options.office.checkMs ?? 1000) } : {}),
      TEST_TALK_CHECK_MS: String(options.talkCheckMs ?? 1000),
      ...(options.talkRingsMs ? { TEST_TALK_RINGS_MS: String(options.talkRingsMs) } : {}),
      ...(options.talkAwayMs ? { TEST_TALK_AWAY_MS: String(options.talkAwayMs) } : {}),
      ...(options.turn ? { TALK_TURN_URLS: options.turn.urls, TALK_TURN_SECRET: options.turn.secret } : {}),
      // Instead of those of the system, so that nothing else is trusted
      ...(options.certificates ? { SSL_CERT_FILE: trusted } : {})
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout!.on('data', (d: Buffer) => (log += d.toString()));
  child.stderr!.on('data', (d: Buffer) => (log += d.toString()));
  const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (await fetch(`${url}/health`).then((r) => r.ok, () => false)) break;
    if (child.exitCode !== null || i > 200) throw new Error(`The services did not start: ${log}`);
    await new Promise((r) => setTimeout(r, 50));
  }
  return {
    port,
    url,
    log: () => log,
    process: child,
    async close() {
      child.kill('SIGTERM');
      await ended;
      fs.rmSync(folder, { recursive: true, force: true });
    }
  };
}

async function freePort(): Promise<number> {
  const net = await import('node:net');
  return new Promise((resolve) => {
    const probe = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}
