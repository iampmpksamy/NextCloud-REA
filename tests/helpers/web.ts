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

/** Serves the built pages with the headers of nginx, and passes /api on. */
export function startWeb(apiPort: number, host = '127.0.0.1', port = 0): Promise<{ url: string; close(): Promise<void> }> {
  const web = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://web');
    if (url.pathname.startsWith('/api/')) {
      const api = http.request({ port: apiPort, path: req.url, method: req.method, headers: req.headers }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      api.on('error', () => res.destroy());
      req.pipe(api);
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
        close: () => new Promise((done) => {
          web.closeAllConnections();
          web.close(() => done());
        })
      })
    )
  );
}
