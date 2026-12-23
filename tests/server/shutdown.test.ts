import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { PASSWORD, startServer } from '../helpers/test-server';

it('stops quickly, but answers what is still running', async () => {
  const server = await startServer({ people: ['admin'] });
  await server.app.listen(0, '127.0.0.1');
  const { port } = server.app.getHttpServer().address() as AddressInfo;
  const agent = new http.Agent({ keepAlive: true });
  // Checking a password takes a moment, so the server is asked to stop in the middle of it
  const answer = new Promise<number>((resolve, reject) => {
    const body = JSON.stringify({ username: 'admin', password: PASSWORD });
    const req = http.request(
      { agent, port, host: '127.0.0.1', path: '/api/v1/auth/login', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode!));
      }
    );
    req.on('error', reject);
    req.end(body);
  });
  await new Promise((r) => setTimeout(r, 30));
  const from = performance.now();
  const closing = server.close();
  expect(await answer).toBe(200);
  await closing;
  agent.destroy();
  expect((performance.now() - from) / 1000).toBeLessThan(3);
}, 30_000);
