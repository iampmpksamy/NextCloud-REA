import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';

export const root = path.resolve(import.meta.dirname, '../..');
export const dist = path.join(root, 'dist');
const NGINX = fs.readFileSync(path.join(root, 'infrastructure/docker/nginx.conf'), 'utf8');
export const PAGE_HEADERS = [...NGINX.matchAll(/^ {2}add_header (\S+) "([^"]+)" always;$/gm)].map((m): [string, string] => [m[1]!, m[2]!]);
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json'
};

export interface TestWeb {
  url: string;
  /** Holds matching requests until the returned function is called. The service worker cannot get around this, unlike page.route. */
  hold(address: RegExp): () => void;
  /** Matching requests get an error until the returned function is called. */
  fail(address: RegExp, status?: number): () => void;
  /** Matching requests arrive, but their answers get lost, until the returned function is called. */
  lose(address: RegExp): () => void;
  /** Matching requests wait so long, until the returned function is called. */
  slow(address: RegExp, ms: number): () => void;
  /** Ends the open lines of Talk, as a lost connection does. */
  cut(silently?: boolean): void;
  /** Ends all of these. */
  release(): void;
  close(): Promise<void>;
}

/** Passes an open line on, like nginx. The answer: closes it. */
function passLine(req: http.IncomingMessage, socket: Duplex, head: Buffer, port: number, address: string): (silently?: boolean) => void {
  let line: Duplex | undefined;
  const to = http.request({ port, path: address, headers: req.headers });
  to.on('response', (answer) => socket.end(`HTTP/1.1 ${answer.statusCode} No\r\nConnection: close\r\n\r\n`));
  to.on('error', () => socket.destroy());
  to.on('upgrade', (answer, other, first) => {
    line = other;
    const headers = Object.entries(answer.headers).map(([name, value]) => `${name}: ${String(value)}\r\n`).join('');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headers}\r\n`);
    socket.write(first);
    other.write(head);
    socket.pipe(other).pipe(socket);
    for (const [one, end] of [[socket, other], [other, socket]] as const) one.on('close', () => end.destroy()).on('error', () => end.destroy());
  });
  to.end();
  return (silently) => {
    if (!silently) return void socket.destroy();
    // Both sides believe that it is still open, and nothing arrives any more
    line?.unpipe(socket);
    socket.unpipe(line).resume();
    line?.resume();
  };
}

/** Serves the built pages with the headers of nginx, and passes /api on. Mail and documents go to the part in Rust, as in nginx. */
export function startWeb(apiPort: number, host = '127.0.0.1', port = 0, servicesPort = 0, office = ''): Promise<TestWeb> {
  const opens: Array<() => void> = [];
  const holds: Array<{ url: RegExp; gate: Promise<void> }> = [];
  const fails = new Map<RegExp, number>();
  const losses = new Set<RegExp>();
  const slows = new Map<RegExp, number>();
  const web = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://web');
    if (url.pathname.startsWith('/api/')) {
      const [held, slow] = [holds.filter((h) => h.url.test(req.url ?? '')), [...slows].filter(([address]) => address.test(req.url ?? ''))];
      let body: Buffer | null = null;
      if (held.length || slow.length) {
        // Read before waiting: otherwise nobody notices that the browser has gone
        const parts: Buffer[] = [];
        try {
          for await (const part of req) parts.push(part as Buffer);
        } catch {
          return;
        }
        body = Buffer.concat(parts);
        for (const h of held) await h.gate;
        for (const [, ms] of slow) await new Promise((r) => setTimeout(r, ms));
      }
      if (res.destroyed) return; // The page is gone, as nginx would notice
      const status = [...fails].find(([f]) => f.test(url.pathname))?.[1];
      if (status) {
        res.writeHead(status, { 'Content-Type': 'application/json' }).end('{"code":"INTERNAL","message":"Something went wrong."}');
        return;
      }
      const api = http.request({ port: servicesPort && /^\/api\/v1\/(mail|office|boards|cards|talk)(\/|$)/.test(url.pathname) ? servicesPort : apiPort, path: req.url, method: req.method, headers: req.headers }, (answer) => {
        if ([...losses].some((l) => l.test(url.pathname))) return void answer.resume().on('end', () => res.destroy());
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      api.on('error', () => res.destroy());
      // Like nginx: when the browser goes away, the request to the API ends too
      res.on('close', () => api.destroy());
      if (body) api.end(body);
      else req.pipe(api);
      return;
    }
    let file = path.join(dist, path.normalize(url.pathname));
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html');
    for (const [name, value] of PAGE_HEADERS) res.setHeader(name, value.replaceAll(' $office', office && ` ${office}`));
    res.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
  });
  // Of Talk
  const lines = new Set<(silently?: boolean) => void>();
  web.on('upgrade', (req, socket, head) => {
    if ([...fails.keys()].some((f) => f.test(req.url ?? ''))) return void socket.destroy();
    const cut = passLine(req, socket, head, servicesPort, req.url ?? '/');
    lines.add(cut);
    socket.on('close', () => lines.delete(cut));
  });
  return new Promise((resolve) =>
    web.listen(port, '127.0.0.1', () =>
      resolve({
        url: `http://${host}:${(web.address() as AddressInfo).port}`,
        hold(address) {
          let open: () => void = () => undefined;
          holds.push({ url: address, gate: new Promise((done) => (open = done)) });
          opens.push(open);
          return open;
        },
        lose(address) {
          losses.add(address);
          return () => void losses.delete(address);
        },
        slow(address, ms) {
          slows.set(address, ms);
          return () => void slows.delete(address);
        },
        release() {
          for (const open of opens.splice(0)) open();
          holds.length = 0;
          fails.clear();
          slows.clear();
          losses.clear();
        },
        fail(address, status = 500) {
          fails.set(address, status);
          return () => void fails.delete(address);
        },
        cut(silently) {
          for (const cut of lines) cut(silently);
        },
        close: () => new Promise((done) => {
          for (const cut of lines) cut();
          web.closeAllConnections();
          web.close(() => done());
        })
      })
    )
  );
}

/** The rules of nginx for what may reach the office server, in their order */
const RULES = [...NGINX.slice(NGINX.indexOf('map $request_uri $editor {')).split('\n}')[0]!.matchAll(/^ {2}"?~(\*?)(\S+?)"? ([01]);$/gm)].map((m) => ({ address: new RegExp(m[2]!, m[1] ? 'i' : ''), open: m[3] === '1' }));
export const mayReachOffice = (address: string) => RULES.find((r) => r.address.test(address))?.open ?? false;

/** Stands in front of the office server like nginx: the line of the editor goes to the part in Rust. */
export async function startOfficeFront(office: string, servicesPort: number): Promise<{ url: string; close(): Promise<void> }> {
  const front = http.createServer((req, res) => {
    if (!mayReachOffice(req.url ?? '')) return void res.writeHead(404).end();
    const to = http.request(`${office}${req.url}`, { method: req.method, headers: { ...req.headers, cookie: '' } }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    to.on('error', () => res.destroy());
    req.pipe(to);
  });
  front.on('upgrade', (req, socket, head) => passLine(req, socket, head, servicesPort, (req.url ?? '').replace('/cool/ws', '/office-line')));
  await new Promise<void>((done) => front.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${(front.address() as AddressInfo).port}`,
    close: () => new Promise((done) => {
      front.close(() => done());
      front.closeAllConnections();
    })
  };
}
