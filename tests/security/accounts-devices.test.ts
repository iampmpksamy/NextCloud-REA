import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createConfiguredApp } from '../../apps/api/src/create-app';
import { SessionCleanupService } from '../../apps/api/src/modules/auth/auth.module';
import { startNextcloudFixtureServer, type NextcloudFixtureHandle } from '../integration/nextcloud-fixture';

type Agent = ReturnType<typeof request.agent>;
interface Listed {
  id: string;
  name: string;
  current: boolean;
  state: string;
  loginName: string;
}

describe('M02 accounts and devices', () => {
  let nc: NextcloudFixtureHandle;
  let app: INestApplication;

  beforeAll(async () => {
    nc = await startNextcloudFixtureServer();
    app = await createConfiguredApp({
      config: {
        allowPrivateLanServers: true,
        allowInsecureHttpLan: true,
        sessionEncryptionKey: 'b'.repeat(64),
        rateLimitEnabled: false
      }
    });
    await app.init();
  });
  afterAll(async () => {
    await app.close();
    await nc.close();
  });

  let counter = 0;
  /** Browser sign-in. Every call uses a new app password, as a real server would issue. */
  const signIn = async (agent: Agent, user: string, appPassword = `pw-${user}-${(counter += 1)}`) => {
    const start = await agent
      .post('/api/v1/auth/login-flow/start')
      .send({ serverUrl: nc.baseUrl, allowPrivateLan: true })
      .expect(201);
    nc.approvePendingFlow(String(start.body.loginUrl).split('/').pop()!, user, appPassword);
    const res = await agent.post('/api/v1/auth/login-flow/poll').send({ flowId: start.body.flowId }).expect(201);
    return { csrf: String(res.body.csrfToken), appPassword };
  };
  const browser = () => request.agent(app.getHttpServer()).set('User-Agent', 'Mozilla/5.0 (X11; Linux) Firefox/140.0');
  const accounts = async (agent: Agent): Promise<Listed[]> => (await agent.get('/api/v1/accounts').expect(200)).body.items;
  const devices = async (agent: Agent): Promise<Listed[]> => (await agent.get('/api/v1/devices').expect(200)).body.items;
  const signInDevice = async (user: string, deviceKind: string, deviceName: string) => {
    const http = request(app.getHttpServer());
    const start = await http
      .post('/api/v1/devices/login-flow/start')
      .send({ serverUrl: nc.baseUrl, allowPrivateLan: true, deviceKind, deviceName })
      .expect(201);
    const appPassword = `dev-${user}-${(counter += 1)}`;
    nc.approvePendingFlow(String(start.body.loginUrl).split('/').pop()!, user, appPassword);
    return { flowId: String(start.body.flowId), appPassword };
  };
  const pollDevice = (flowId: string) =>
    request(app.getHttpServer()).post('/api/v1/devices/login-flow/poll').send({ flowId });

  it('keeps two accounts in one browser and switches between them without mixing data', async () => {
    const agent = browser();
    await signIn(agent, 'alice');
    const { csrf } = await signIn(agent, 'bob');
    const list = await accounts(agent);
    expect(list.map((a) => [a.loginName, a.current, a.state])).toEqual([
      ['alice', false, 'ready'],
      ['bob', true, 'ready']
    ]);
    expect((await agent.get('/api/v1/files?path=/')).body.items[0].name).toBe('BobPrivate.pdf');

    const alice = list[0]!.id;
    await agent.post(`/api/v1/accounts/${alice}/activate`).expect(403); // No CSRF token
    const switched = await agent.post(`/api/v1/accounts/${alice}/activate`).set('X-CSRF-Token', csrf).expect(200);
    expect(switched.body.session.userId).toBe('alice');
    expect(switched.body.csrfToken).not.toBe(csrf);
    const names = (await agent.get('/api/v1/files?path=/')).body.items.map((i: { name: string }) => i.name);
    expect(names).toContain('AliceNotes.md');
    expect(names).not.toContain('BobPrivate.pdf');
  });

  it('does not let another browser list or activate these accounts', async () => {
    const mine = browser();
    await signIn(mine, 'alice');
    const id = (await accounts(mine))[0]!.id;

    const other = browser();
    const { csrf } = await signIn(other, 'bob');
    expect((await accounts(other)).map((a) => a.loginName)).toEqual(['bob']);
    const res = await other.post(`/api/v1/accounts/${id}/activate`).set('X-CSRF-Token', csrf).expect(404);
    expect(res.body.code).toBe('ACCOUNT_NOT_AVAILABLE');
    await other.post('/api/v1/accounts/not-a-uuid/activate').set('X-CSRF-Token', csrf).expect(404);
    await request(app.getHttpServer()).post(`/api/v1/accounts/${id}/activate`).expect(404);
    expect((await request(app.getHttpServer()).get('/api/v1/accounts').expect(200)).body.items).toEqual([]);
  });

  it('lists only devices of the same account and never revokes those of others', async () => {
    const alice = browser();
    const { csrf } = await signIn(alice, 'alice');
    const bob = browser();
    await signIn(bob, 'bob');
    const bobId = (await devices(bob)).find((d) => d.current)!.id;
    expect((await devices(alice)).some((d) => d.id === bobId)).toBe(false);
    const res = await alice.delete(`/api/v1/devices/${bobId}`).set('X-CSRF-Token', csrf).expect(404);
    expect(res.body.code).toBe('DEVICE_NOT_FOUND');
    await bob.get('/api/v1/files?path=/').expect(200);
    await request(app.getHttpServer()).get('/api/v1/devices').expect(401);
  });

  it('signs in a desktop, gives its secrets once, and cuts it off when revoked from a browser', async () => {
    const { flowId, appPassword } = await signInDevice('alice', 'windows', 'OFFICE-PC');
    await request(app.getHttpServer()).post('/api/v1/auth/login-flow/poll').send({ flowId }).expect(201, { status: 'expired' });
    const done = await pollDevice(flowId).expect(201);
    expect(done.body.upstream).toMatchObject({ loginName: 'alice', appPassword });
    expect(done.headers['set-cookie']).toBeUndefined();
    expect((await pollDevice(flowId)).body).toEqual({ status: 'expired' });

    const token = String(done.body.deviceToken);
    const asDevice = () => request(app.getHttpServer()).get('/api/v1/files?path=/').set('Authorization', `Bearer ${token}`);
    await asDevice().expect(200);
    await request(app.getHttpServer()).get('/api/v1/files?path=/').set('Cookie', `dainas_sid=${token}`).expect(401);

    const web = browser();
    const { csrf } = await signIn(web, 'alice');
    const list = await devices(web);
    expect(list.find((d) => d.current)?.name).toBe('Firefox on Linux');
    const pc = list.find((d) => d.name === 'OFFICE-PC')!;
    await web.delete(`/api/v1/devices/${pc.id}`).set('X-CSRF-Token', csrf).expect(200, { revoked: 1, pending: 0 });
    await asDevice().expect(401);
    expect(nc.revokedTokens).toContain(appPassword);
    expect((await devices(web)).some((d) => d.id === pc.id)).toBe(false);
  });

  it('gives phones no upstream password, and refuses browser cookies as bearer tokens', async () => {
    const { flowId } = await signInDevice('bob', 'android', 'Pixel');
    const done = await pollDevice(flowId).expect(201);
    expect(done.body.deviceToken).toMatch(/^dev_/);
    expect(done.body.upstream).toBeUndefined();
    await request(app.getHttpServer())
      .post('/api/v1/devices/login-flow/start')
      .send({ serverUrl: nc.baseUrl, allowPrivateLan: true, deviceKind: 'web', deviceName: 'x' })
      .expect(400);

    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/credentials')
      .send({ serverUrl: nc.baseUrl, username: 'bob', secret: 'bob-secret-token', allowPrivateLan: true })
      .expect(201);
    const cookie = /dainas_sid=([^;]+)/.exec(String(res.headers['set-cookie']))![1]!;
    await request(app.getHttpServer()).get('/api/v1/files?path=/').set('Authorization', `Bearer ${cookie}`).expect(401);
  });

  it('signs out everywhere else, and shows devices that wait for an unreachable server', async () => {
    const here = browser();
    const { csrf } = await signIn(here, 'eve@example.com');
    const there = browser();
    const { appPassword } = await signIn(there, 'eve@example.com');
    const me = (await devices(here)).find((d) => d.current)!.id;
    await here.delete(`/api/v1/devices/${me}`).set('X-CSRF-Token', csrf).expect(400);

    nc.setRevocationStatusOverride(503);
    await here.post('/api/v1/devices/revoke-others').set('X-CSRF-Token', csrf).expect(200, { revoked: 0, pending: 1 });
    await there.get('/api/v1/devices').expect(401); // Access ends although the server is down
    expect((await devices(here)).map((d) => d.state).sort()).toEqual(['active', 'revoking']);

    nc.setRevocationStatusOverride(null);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 60_000 });
    try {
      await app.get(SessionCleanupService).run();
    } finally {
      vi.useRealTimers();
    }
    expect(nc.revokedTokens).toContain(appPassword);
    expect(await devices(here)).toHaveLength(1);
    // The other browser still remembers the account and can sign in again
    expect((await accounts(there)).map((a) => a.state)).toEqual(['sign_in_again']);
  });

  it('replaces the older session when the same account signs in again, and forgets it after signing out', async () => {
    const agent = browser();
    await signIn(agent, 'alice');
    const { csrf } = await signIn(agent, 'alice');
    expect(await accounts(agent)).toHaveLength(1);
    await agent.post('/api/v1/auth/logout').set('X-CSRF-Token', csrf).expect(201);
    expect(await accounts(agent)).toEqual([]);
  });

  it('does not revoke an app password that another session still uses', async () => {
    const use = async (agent: Agent) =>
      (
        await agent
          .post('/api/v1/auth/credentials')
          .send({ serverUrl: nc.baseUrl, username: 'alice', secret: 'alice-secret-token', allowPrivateLan: true })
          .expect(201)
      ).body.csrfToken as string;
    const first = browser();
    const second = browser();
    const csrf = await use(first);
    await use(second);
    const out = await first.post('/api/v1/auth/logout').set('X-CSRF-Token', csrf).expect(201);
    expect(out.body.message).toMatch(/another session/);
    expect(nc.revokedTokens).not.toContain('alice-secret-token');
    await second.get('/api/v1/files?path=/').expect(200);
  });
});
