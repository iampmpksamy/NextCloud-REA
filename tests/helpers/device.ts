import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { DeviceLoginStarted, FileItem, FolderListing } from '@dainas/shared-types';
import { call } from './machine';
import type { Person, TestServer } from './test-server';

/** Built with `npm run build:sync`. It can be ended at chosen places, which the delivered program cannot. */
export const PROGRAM = process.env['DAINAS_SYNC'] ?? path.resolve(import.meta.dirname, '../../crates/target/debug/dainas-sync');

/** The program is the one for Windows. DAINAS_SYNC_WINDOWS: it runs in Wine. */
export const WINDOWS = process.platform === 'win32' || Boolean(process.env['DAINAS_SYNC_WINDOWS']);
const below = (...names: string[]) => path.join(...names).replaceAll(path.sep, '/');

export interface Ended {
  code: number | null;
  signal: NodeJS.Signals | null;
  out: string;
}

/** Stands between the devices and the server, and can lose what passes. */
export interface Line {
  url: string;
  /** Asked for every request. `before`: it never arrives. `after`: it is done, but the answer is lost. */
  trouble: (req: http.IncomingMessage) => 'before' | 'after' | 'half' | null;
  requests: string[];
  close(): Promise<void>;
}

export async function startLine(server: TestServer): Promise<Line> {
  await server.app.listen(0, '127.0.0.1');
  const { port } = server.app.getHttpServer().address() as AddressInfo;
  const line = { trouble: () => null, requests: [] as string[] } as unknown as Line;
  const web = http.createServer((req, res) => {
    line.requests.push(`${req.method} ${(req.url ?? '').replace(/^\/api\/v1/, '').replace(/[?].*/, '')}`);
    const what = line.trouble(req);
    if (what === 'before') return void res.destroy();
    const onward = http.request({ port, path: req.url, method: req.method, headers: req.headers }, (answer) => {
      if (what === 'after') return void answer.resume().on('end', () => res.destroy());
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      if (what === 'half') {
        answer.once('data', (part: Buffer) => {
          res.write(part.subarray(0, part.length >> 1), () => res.destroy());
          onward.destroy();
        });
        return;
      }
      answer.pipe(res);
      // Refused before everything was sent: take the rest off the line, or the next request of this connection waits
      // behind it until the connection is cut
      if (!req.readableEnded) {
        req.unpipe(onward);
        req.resume();
        answer.on('end', () => onward.destroy());
      }
    });
    onward.on('error', () => res.headersSent || res.destroy());
    if (what === 'half' && req.method === 'PUT') {
      let left = 500_000;
      req.on('data', (part: Buffer) => {
        left -= part.length;
        if (left > 0) onward.write(part);
        else {
          onward.destroy();
          res.destroy();
        }
      });
      req.on('end', () => onward.end());
    } else req.pipe(onward);
    // The device has gone in the middle: what stands between tells the server
    req.on('close', () => req.complete || onward.destroy());
  });
  await new Promise<void>((done) => web.listen(0, '127.0.0.1', done));
  line.url = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  line.close = () => new Promise((done) => {
    web.closeAllConnections();
    web.close(() => done());
  });
  return line;
}

/** As the program does it: a code, approved in the browser. */
export async function deviceToken(server: TestServer, person: Person, name: string): Promise<string> {
  const login = (await server.http().post('/api/v1/devices/login').send({ kind: 'linux', name }).expect(201)).body as DeviceLoginStarted;
  await call(person, 'post', `/devices/login/${login.userCode}/approve`).expect(204);
  return (await server.http().post('/api/v1/devices/login/poll').send({ pollToken: login.pollToken }).expect(200)).body.deviceToken as string;
}

export class Device {
  readonly started: ChildProcess[] = [];
  private constructor(
    readonly name: string,
    readonly folder: string,
    readonly token: string
  ) {}

  static async connect(server: TestServer, line: Line, person: Person, name: string, more: string[] = [], folder?: string): Promise<Device> {
    const token = await deviceToken(server, person, name);
    const device = new Device(name, folder ?? (await fs.mkdtemp(path.join(os.tmpdir(), `dainas-sync-${name}-`))), token);
    const done = await device.start(['connect', line.url, device.folder, '--name', name, '--token-given', ...more]);
    if (done.code !== 0) throw new Error(done.out);
    return device;
  }

  start(args: string[], env: Record<string, string> = {}, seen?: (child: ChildProcess) => void): Promise<Ended> {
    const child = spawn(PROGRAM, args, { env: { PATH: process.env['PATH']!, HOME: '/nowhere', ...(process.env['SystemRoot'] ? { SystemRoot: process.env['SystemRoot'] } : {}), ...env } });
    this.started.push(child);
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += String(d)));
    child.stderr.on('data', (d: Buffer) => (out += String(d)));
    child.stdin.on('error', () => undefined);
    child.stdin.end(this.token);
    seen?.(child);
    // Waits for something that never comes: say so with its last words, before the time of the test is over
    const late = args.includes('--once') ? setTimeout(() => {
      out += '\nSTUCK';
      child.kill('SIGTERM');
    }, 45_000) : undefined;
    return new Promise((done, wrong) => {
      child.on('error', wrong);
      child.on('close', () => clearTimeout(late));
      // Windows knows no signals: there the program says where it was ended
      child.on('close', (code, signal) => done({ code, signal: WINDOWS && code && out.includes('fault: ') ? 'SIGABRT' : signal, out }));
    });
  }

  /** Until both sides are in step, or somebody has to look at something. */
  sync(more: string[] = [], env: Record<string, string> = {}, seen?: (child: ChildProcess) => void): Promise<Ended> {
    return this.start(['run', this.folder, '--once', '--token-stdin', '--settle-ms', '40', ...more], env, seen);
  }

  async ok(...more: string[]): Promise<string> {
    const done = await this.sync(more);
    if (done.code !== 0) throw new Error(`${this.name}: ${done.code ?? done.signal}\n${done.out}`);
    return done.out;
  }

  path(...names: string[]): string {
    return path.join(this.folder, ...names);
  }

  async write(name: string, text: string | Buffer): Promise<void> {
    await fs.mkdir(path.dirname(this.path(name)), { recursive: true });
    await fs.writeFile(this.path(name), text);
  }

  read(name: string): Promise<string> {
    return fs.readFile(this.path(name), 'utf8');
  }

  /** Every file with its content, every folder with a "/" at the end. Without the part of the program. */
  async tree(folder = '', hidden = false): Promise<Record<string, string>> {
    const all: Record<string, string> = {};
    for (const e of await fs.readdir(this.path(folder), { withFileTypes: true })) {
      const name = below(folder, e.name);
      if (name === '.dainas-sync' && !hidden) continue;
      if (e.isDirectory()) Object.assign(all, { [`${name}/`]: '' }, await this.tree(name, hidden));
      else if (e.isFile()) all[name] = await this.read(name);
    }
    return all;
  }

  /** Contents of everything that was taken away here. */
  async trash(): Promise<string[]> {
    const all = await this.tree(path.join('.dainas-sync', 'trash'), true);
    return Object.entries(all).filter(([name]) => !name.endsWith('/')).map(([, text]) => text).sort();
  }

  async remove(): Promise<void> {
    for (const child of this.started) child.kill('SIGKILL');
    await fs.rm(this.folder, { recursive: true, force: true });
  }
}

/** The same picture of what the server shows to this person, of everything or of one folder. */
export async function onServer(p: Person, space = '', folder = ''): Promise<Record<string, string>> {
  const all: Record<string, string> = {};
  const look = async (query: string, above: string): Promise<void> => {
    for (const i of ((await call(p, 'get', `/files?${query}`).expect(200)).body as FolderListing).items) {
      const name = below(above, i.name);
      if (i.kind === 'folder') {
        all[`${name}/`] = '';
        await look(`folder=${i.id}`, name);
      } else all[name] = await contentOf(p, i);
    }
  };
  await look(folder ? `folder=${folder}` : space && `space=${space}`, '');
  return all;
}

export async function contentOf(p: Person, i: Pick<FileItem, 'id'>): Promise<string> {
  const res = await call(p, 'get', `/files/${i.id}/content`)
    .buffer(true)
    .parse((r, done) => {
      const parts: Buffer[] = [];
      r.on('data', (d: Buffer) => parts.push(Buffer.from(d)));
      r.on('end', () => done(null, Buffer.concat(parts)));
    })
    .expect(200);
  return (res.body as Buffer).toString('utf8');
}
