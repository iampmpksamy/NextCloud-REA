import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { Lifecycle } from '../../apps/api/src/app.module';
import { createStorage, PASSWORD, startServer } from '../helpers/test-server';

it('stops quickly, but answers what is still running', async () => {
  // Removing the database takes long on a slow disk, and is no part of stopping
  const storage = await createStorage();
  const server = await startServer({ storage, people: ['admin'] });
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
  await storage.remove();
}, 30_000);

it('does not wait for somebody who stopped in the middle of a request', async () => {
  // Removing the database takes long on a slow disk, and is no part of stopping
  const storage = await createStorage();
  const server = await startServer({ storage, people: ['admin'] });
  await server.app.listen(0, '127.0.0.1');
  server.app.get(Lifecycle).finishWithinMs = 500;
  const { port } = server.app.getHttpServer().address() as AddressInfo;
  const stuck = net.connect(port, '127.0.0.1');
  const gone = new Promise((resolve) => stuck.on('close', resolve).on('error', () => undefined));
  await new Promise((resolve) => stuck.once('connect', resolve));
  stuck.write('POST /api/v1/auth/login HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{');
  await new Promise((r) => setTimeout(r, 100));
  const from = performance.now();
  await server.close();
  await gone;
  const seconds = (performance.now() - from) / 1000;
  expect(seconds).toBeGreaterThan(0.4); // It did get its time
  expect(seconds).toBeLessThan(3);
  await storage.remove();
}, 30_000);
