import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';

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
  /** Ends all of these. */
  release(): void;
  close(): Promise<void>;
}

/** Serves the built pages with the headers of nginx, and passes /api on. Mail goes to the part in Rust, as in nginx. */
export function startWeb(apiPort: number, host = '127.0.0.1', port = 0, mailPort = 0): Promise<TestWeb> {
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
      const api = http.request({ port: mailPort && url.pathname.startsWith('/api/v1/mail/') ? mailPort : apiPort, path: req.url, method: req.method, headers: req.headers }, (answer) => {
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
    for (const [name, value] of PAGE_HEADERS) res.setHeader(name, value);
    res.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream');
    fs.createReadStream(file).pipe(res);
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
        close: () => new Promise((done) => {
          web.closeAllConnections();
          web.close(() => done());
        })
      })
    )
  );
}
