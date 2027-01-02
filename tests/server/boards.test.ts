import type { AddressInfo } from 'node:net';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Board } from '@dainas/shared-types';
import { startServices, type TestServices } from '../helpers/services';
import { startServer, type TestServer } from '../helpers/test-server';

interface Who {
  id: string;
  cookie: string;
  csrf: string;
}

describe('Boards', () => {
  let server: TestServer;
  let services: TestServices;
  const who: Record<string, Who> = {};
  let team: string;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const api = async (name: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const url = /^\/(boards|cards)/.test(path) ? services.url : `http://127.0.0.1:${(server.app.getHttpServer().address() as AddressInfo).port}`;
    const { cookie, csrf } = who[name]!;
    const answer = await fetch(`${url}/api/v1${path}`, { method, headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await answer.text();
    return { status: answer.status, body: text ? JSON.parse(text) : null };
  };
  const good = async (name: string, method: string, path: string, body?: unknown): Promise<Board> => {
    const answer = await api(name, method, path, body);
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    return answer.body;
  };
  const code = async (...args: Parameters<typeof api>) => {
    const { status, body } = await api(...args);
    return [status, body?.code];
  };
  const layout = (b: Board) => Object.fromEntries(b.lists.map((l) => [l.name, l.cards.map((c) => c.title)]));
  const cardOf = (b: Board, title: string) => b.lists.flatMap((l) => l.cards).find((c) => c.title === title)!;
  const add = (name: string, b: Board, at: number, title: string, more = {}) => good(name, 'POST', `/boards/${b.id}/cards`, { list: b.lists[at]!.id, title, ...more });

  beforeAll(async () => {
    server = await startServer({ people: ['tom', 'lena', 'mira', 'paul'] });
    services = await startServices(server);
    for (const username of ['tom', 'lena', 'mira', 'paul']) {
      const res = await server.http().post('/api/v1/auth/login').send({ username, password: 'correct horse battery' }).expect(200);
      who[username] = { id: res.body.user.id, cookie: (res.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!, csrf: res.body.csrfToken };
    }
    team = (await api('tom', 'POST', '/workspaces', { name: 'Team', kind: 'business' })).body.id;
    for (const username of ['lena', 'paul']) expect((await api('tom', 'POST', `/workspaces/${team}/members`, { username, role: 'member' })).status).toBe(201);
  }, 60_000);
  afterAll(async () => {
    await services?.close();
    await server?.close();
  });

  it('begins with three lists, and takes cards with everything on them', async () => {
    const b = await good('tom', 'POST', '/boards', { name: '  Access   road ', spaceId: team });
    expect([b.made, b.name, b.space.name, b.canManage, layout(b), b.lists.map((l) => l.done)]).toEqual([b.id, 'Access road', 'Team', true, { 'To do': [], Doing: [], Done: [] }, [false, false, true]]);
    expect(b.people.map((p) => p.name)).toEqual(['lena', 'paul', 'tom']);
    const full = await add('lena', b, 0, 'Order gate parts', { label: 'Site', due: '2027-01-08', people: [who['lena']!.id, who['tom']!.id], notes: 'Two hinges\nand a lock' });
    const card = cardOf(full, 'Order gate parts');
    expect(card).toMatchObject({ id: full.made, label: 'Site', due: '2027-01-08', hasNotes: true, people: [who['lena']!.id, who['tom']!.id] });
    expect((await api('paul', 'GET', `/cards/${card.id}`)).body).toEqual({ id: card.id, notes: 'Two hinges\nand a lock', version: card.version });
    expect((await api('lena', 'GET', '/boards')).body.items).toEqual([{ id: b.id, name: 'Access road', space: { id: team, kind: 'business', name: 'Team' }, cards: 1, canManage: false }]);
    // Whoever has the newest state is told only that
    expect((await api('lena', 'GET', `/boards/${b.id}?state=${full.state}`)).status).toBe(204);
    expect((await api('lena', 'GET', `/boards/${b.id}?state=${b.state}`)).body.state).toBe(full.state);
  });

  it('is there for members only, and a private one for nobody else', async () => {
    const shared = await good('tom', 'POST', '/boards', { name: 'Shared', spaceId: team });
    const mine = await good('tom', 'POST', '/boards', { name: 'Mine' });
    for (const [b, stranger] of [[shared, 'mira'], [mine, 'lena']] as const) {
      const card = cardOf(await add('tom', b, 0, 'Secret'), 'Secret');
      const list = b.lists[0]!.id;
      const tries: Array<[string, string, unknown?]> = [
        ['GET', `/boards/${b.id}`], ['PATCH', `/boards/${b.id}`, { name: 'x' }], ['DELETE', `/boards/${b.id}`], ['POST', `/boards/${b.id}/lists`, { name: 'x' }],
        ['PATCH', `/boards/${b.id}/lists/${list}`, { name: 'x' }], ['DELETE', `/boards/${b.id}/lists/${list}`, { versions: [card.version] }], ['POST', `/boards/${b.id}/cards`, { list, title: 'x' }],
        ['GET', `/cards/${card.id}`], ['PATCH', `/cards/${card.id}`, { version: card.version, title: 'x' }], ['PATCH', `/cards/${card.id}`, { list, before: null }], ['DELETE', `/cards/${card.id}?version=${card.version}`]
      ];
      for (const [method, path, body] of tries) expect((await api(stranger, method, path, body)).status, `${method} ${path}`).toBe(404);
      // And through a board of their own
      const own = await good(stranger, 'POST', '/boards', { name: 'Own' });
      expect(await code(stranger, 'POST', `/boards/${own.id}/cards`, { list, title: 'x' })).toEqual([404, 'LIST_NOT_FOUND']);
      expect(await code(stranger, 'PATCH', `/boards/${own.id}/lists/${list}`, { name: 'x' })).toEqual([404, 'LIST_NOT_FOUND']);
      expect(await code(stranger, 'DELETE', `/boards/${own.id}/lists/${list}`, { versions: [card.version] })).toEqual([404, 'LIST_NOT_FOUND']);
      const theirs = cardOf(await add(stranger, own, 0, 'Theirs'), 'Theirs');
      expect(await code(stranger, 'PATCH', `/cards/${theirs.id}`, { list, before: null })).toEqual([404, 'LIST_NOT_FOUND']);
      await good(stranger, 'PATCH', `/cards/${theirs.id}`, { list: own.lists[1]!.id, before: card.id });
      expect(layout(await good('tom', 'GET', `/boards/${b.id}`))['To do']).toEqual(['Secret']);
    }
    expect(await code('mira', 'POST', '/boards', { name: 'x', spaceId: team })).toEqual([404, 'NOT_FOUND']);
    expect((await api('lena', 'GET', `/boards/${crypto.randomUUID()}`)).status).toBe(404);
  });

  it('asks who it is, and from where', async () => {
    const b = await good('tom', 'POST', '/boards', { name: 'Door' });
    const ask = (headers: Record<string, string>, method = 'GET') => fetch(`${services.url}/api/v1/boards/${b.id}`, { method, headers });
    expect((await ask({})).status).toBe(401);
    expect((await ask({ Cookie: who['tom']!.cookie }, 'DELETE')).status).toBe(403);
    const login = (await server.http().post('/api/v1/devices/login').send({ name: 'Laptop', kind: 'linux' })).body;
    expect((await api('tom', 'POST', `/devices/login/${login.userCode}/approve`, {})).status).toBeLessThan(300);
    const { deviceToken } = (await server.http().post('/api/v1/devices/login/poll').send({ pollToken: login.pollToken })).body;
    const answer = await ask({ Authorization: `Bearer ${deviceToken}` });
    expect([answer.status, (await answer.json()).code]).toEqual([403, 'BROWSER_ONLY']);
  });

  it('lets members change what is inside, and managers the board itself', async () => {
    const b = await good('tom', 'POST', '/boards', { name: 'Roles', spaceId: team });
    expect(await code('lena', 'PATCH', `/boards/${b.id}`, { name: 'x' })).toEqual([403, 'MANAGERS_ONLY']);
    expect(await code('lena', 'DELETE', `/boards/${b.id}`)).toEqual([403, 'MANAGERS_ONLY']);
    expect(await code('lena', 'POST', '/boards', { name: 'x', spaceId: team })).toEqual([403, 'MANAGERS_ONLY']);
    const more = await good('lena', 'POST', `/boards/${b.id}/lists`, { name: 'Review' });
    const review = more.lists.find((l) => l.name === 'Review')!;
    expect(more.made).toBe(review.id);
    const moved = await good('lena', 'PATCH', `/boards/${b.id}/lists/${review.id}`, { name: 'Check', before: b.lists[2]!.id, done: true });
    expect(moved.lists.map((l) => [l.name, l.done])).toEqual([['To do', false], ['Doing', false], ['Check', true], ['Done', true]]);
    expect((await good('lena', 'PATCH', `/boards/${b.id}/lists/${review.id}`, { before: null })).lists.map((l) => l.name)).toEqual(['To do', 'Doing', 'Done', 'Check']);
    expect((await good('tom', 'PATCH', `/boards/${b.id}`, { name: 'Renamed' })).name).toBe('Renamed');
    const first = b.lists[0]!.id;
    const one = cardOf(await add('lena', b, 0, 'One'), 'One');
    const two = cardOf(await add('lena', b, 1, 'Two'), 'Two');
    // Somebody has put another card there after the question was asked. As many as before, but not the same.
    await good('lena', 'PATCH', `/cards/${one.id}`, { list: b.lists[2]!.id, before: null });
    await good('lena', 'PATCH', `/cards/${two.id}`, { list: first, before: null });
    for (const versions of [[], [one.version], [one.version, two.version]]) expect(await code('lena', 'DELETE', `/boards/${b.id}/lists/${first}`, { versions })).toEqual([409, 'CHANGED_MEANWHILE']);
    expect(layout(await good('lena', 'DELETE', `/boards/${b.id}/lists/${first}`, { versions: [two.version] }))).toEqual({ Doing: [], Done: ['One'], Check: [] });
    expect((await api('tom', 'DELETE', `/boards/${b.id}`)).status).toBe(204);
    expect((await api('tom', 'GET', `/boards/${b.id}`)).status).toBe(404);
  });

  it('moves cards to a place, also when many do it at once', async () => {
    const b = await good('tom', 'POST', '/boards', { name: 'Moves', spaceId: team });
    for (const title of ['a', 'b', 'c', 'd']) await add('tom', b, 0, title);
    const now = await good('tom', 'GET', `/boards/${b.id}`);
    const id = (title: string) => cardOf(now, title).id;
    const move = (name: string, title: string, at: number, before: string | null) => good(name, 'PATCH', `/cards/${id(title)}`, { list: b.lists[at]!.id, before: before && id(before) });
    expect(layout(await move('tom', 'd', 0, 'b'))['To do']).toEqual(['a', 'd', 'b', 'c']);
    expect(layout(await move('tom', 'a', 0, null))['To do']).toEqual(['d', 'b', 'c', 'a']);
    expect(layout(await move('lena', 'b', 1, null))).toMatchObject({ 'To do': ['d', 'c', 'a'], Doing: ['b'] });
    expect(layout(await move('lena', 'c', 1, 'b'))).toMatchObject({ 'To do': ['d', 'a'], Doing: ['c', 'b'] });
    // "a" is not in that list any more by now: then to the end
    expect(layout(await move('lena', 'd', 1, 'a'))).toMatchObject({ 'To do': ['a'], Doing: ['c', 'b', 'd'] });
    // Moving is no change of what stands on it
    expect(cardOf(await good('tom', 'GET', `/boards/${b.id}`), 'd').version).toBe(cardOf(now, 'd').version);
    const all = ['a', 'b', 'c', 'd'];
    await Promise.all(Array.from({ length: 40 }, (_, i) => move(i % 2 ? 'tom' : 'lena', all[i % 4]!, i % 3, i % 5 ? all[(i + 1) % 4]! : null)));
    expect(Object.values(layout(await good('tom', 'GET', `/boards/${b.id}`))).flat().sort()).toEqual(all);
  });

  it('never writes over what somebody else has changed', async () => {
    const b = await good('tom', 'POST', '/boards', { name: 'Two', spaceId: team });
    const old = cardOf(await add('tom', b, 0, 'Plan', { due: '2027-02-01', label: 'Site', notes: 'old' }), 'Plan');
    const next = cardOf(await good('lena', 'PATCH', `/cards/${old.id}`, { version: old.version, title: 'Plan B', due: null }), 'Plan B');
    expect(next).toMatchObject({ due: null, label: 'Site', hasNotes: true });
    expect(await code('tom', 'PATCH', `/cards/${old.id}`, { version: old.version, notes: 'mine' })).toEqual([409, 'CHANGED_MEANWHILE']);
    expect(await code('tom', 'DELETE', `/cards/${old.id}?version=${old.version}`)).toEqual([409, 'CHANGED_MEANWHILE']);
    expect((await api('tom', 'PATCH', `/cards/${old.id}`, { title: 'without a version' })).status).toBe(400);
    expect((await api('tom', 'GET', `/cards/${old.id}`)).body.notes).toBe('old');
    const answers = await Promise.all(['tom', 'lena', 'paul'].map((n) => api(n, 'PATCH', `/cards/${old.id}`, { version: next.version, title: n })));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409]);
    const last = (await good('tom', 'GET', `/boards/${b.id}`)).lists[0]!.cards[0]!;
    expect(layout(await good('tom', 'DELETE', `/cards/${old.id}?version=${last.version}`))['To do']).toEqual([]);
    expect(await code('tom', 'GET', `/cards/${old.id}`)).toEqual([404, 'CARD_NOT_FOUND']);
  });

  it('refuses what cannot be', async () => {
    const b = await good('tom', 'POST', '/boards', { name: 'Limits', spaceId: team });
    const list = b.lists[0]!.id;
    const wrong = [{ title: ' ' }, { title: 'x'.repeat(301) }, { title: 'x', label: 'x'.repeat(31) }, { title: 'x', due: '2027-02-30' }, { title: 'x', due: 'infinity' }, { title: 'x', notes: 'x'.repeat(20_001) }, { title: 'x\u0000' }, { title: 'x', people: [who['mira']!.id] }, { title: 'x', more: 1 }, {}];
    for (const body of wrong) expect((await api('tom', 'POST', `/boards/${b.id}/cards`, { list, ...body })).status, JSON.stringify(body).slice(0, 60)).toBe(400);
    expect((await api('tom', 'POST', '/boards', { name: '' })).status).toBe(400);
    expect(layout(await good('tom', 'GET', `/boards/${b.id}`))['To do']).toEqual([]);
    // Nothing of a text is taken for a command
    const odd = `'; DROP TABLE cards; -- <img src=x onerror=alert(1)>`;
    expect(cardOf(await add('tom', b, 0, odd), odd).title).toBe(odd);
    for (let i = 3; i < 30; i += 1) await good('tom', 'POST', `/boards/${b.id}/lists`, { name: `List ${i}` });
    expect(await code('tom', 'POST', `/boards/${b.id}/lists`, { name: 'x' })).toEqual([422, 'TOO_MANY']);
    await server.storage.pool.query(`INSERT INTO cards (id, list_id, position, title, version) SELECT gen_random_uuid(), $1, n, 'Card ' || n, gen_random_uuid() FROM generate_series(1, 1999) n`, [list]);
    expect(await code('tom', 'POST', `/boards/${b.id}/cards`, { list, title: 'x' })).toEqual([422, 'TOO_MANY']);
    // A full board is still quick
    const started = Date.now();
    const full = await good('tom', 'GET', `/boards/${b.id}`);
    await good('tom', 'PATCH', `/cards/${full.lists[0]!.cards[1999]!.id}`, { list, before: full.lists[0]!.cards[0]!.id });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('forgets whoever leaves the workspace, and goes with it', async () => {
    const b = await good('tom', 'POST', '/boards', { name: 'Leaving', spaceId: team });
    const ids = [who['paul']!.id, who['lena']!.id];
    const card = cardOf(await add('tom', b, 0, 'Together', { people: ids }), 'Together');
    expect((await api('tom', 'DELETE', `/workspaces/${team}/members/${who['paul']!.id}`)).status).toBeLessThan(300);
    expect((await api('paul', 'GET', `/boards/${b.id}`)).status).toBe(404);
    expect((await api('paul', 'GET', '/boards')).body.items).toEqual([]);
    const now = await good('tom', 'GET', `/boards/${b.id}`);
    expect([now.people.map((p) => p.name), cardOf(now, 'Together').people]).toEqual([['lena', 'tom'], [who['lena']!.id]]);
    expect((await api('tom', 'DELETE', `/workspaces/${team}`, { confirm: 'Team' })).status).toBeLessThan(300);
    expect((await api('tom', 'GET', `/cards/${card.id}`)).status).toBe(404);
  });

  it('does not get in the way of a workspace that is being deleted', async () => {
    for (let round = 0; round < 8; round += 1) {
      const space = (await api('tom', 'POST', '/workspaces', { name: 'Short', kind: 'business' })).body.id;
      const b = await good('tom', 'POST', '/boards', { name: 'Short', spaceId: space });
      const card = cardOf(await add('tom', b, 0, 'x'), 'x');
      const moves = Array.from({ length: 8 }, (_, i) => api('tom', 'PATCH', `/cards/${card.id}`, { list: b.lists[i % 3]!.id, before: null }));
      const gone = await api('tom', 'DELETE', `/workspaces/${space}`, { confirm: 'Short' });
      expect(gone.status, JSON.stringify(gone.body)).toBeLessThan(300);
      for (const { status } of await Promise.all(moves)) expect([200, 404]).toContain(status);
    }
  }, 60_000);
});
