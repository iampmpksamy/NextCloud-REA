import type { AddressInfo } from 'node:net';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TalkCall, TalkMessage, TalkNews, TalkRoom, TalkSaid } from '@dainas/shared-types';
import { put } from '../helpers/machine';
import { startServices, type TestServices } from '../helpers/services';
import { startServer, type TestServer } from '../helpers/test-server';

interface Who {
  id: string;
  cookie: string;
  csrf: string;
}
const NAMES = ['tom', 'lena', 'mira', 'paul', 'nina', 'olaf', 'rita'];
const TURN = 'a secret that only the two servers know';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Talk', () => {
  let server: TestServer;
  let services: TestServices;
  const who: Record<string, Who> = {};
  const lines: WebSocket[] = [];

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const api = async (name: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> => {
    const url = path.startsWith('/talk') ? services.url : `http://127.0.0.1:${(server.app.getHttpServer().address() as AddressInfo).port}`;
    const { cookie, csrf } = who[name]!;
    const answer = await fetch(`${url}/api/v1${path}`, { method, headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await answer.text();
    return { status: answer.status, body: text ? JSON.parse(text) : null };
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const good = async (...args: Parameters<typeof api>): Promise<any> => {
    const answer = await api(...args);
    expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
    return answer.body;
  };
  const code = async (...args: Parameters<typeof api>) => {
    const { status, body } = await api(...args);
    return [status, body?.code];
  };
  const id = (name: string) => who[name]!.id;
  const two = (a: string, b: string): Promise<TalkRoom> => good(a, 'POST', '/talk/rooms', { person: id(b) });
  const group = (a: string, name: string, ...people: string[]): Promise<TalkRoom> => good(a, 'POST', '/talk/rooms', { name, people: people.map(id) });
  const say = async (name: string, room: string, text: string, more = {}): Promise<TalkMessage> => (await good(name, 'POST', `/talk/rooms/${room}/messages`, { id: crypto.randomUUID(), text, ...more })).message;
  const read = async (name: string, room: string, query = '') => good(name, 'GET', `/talk/rooms/${room}/messages${query}`);
  const words = (items: TalkMessage[]) => items.map((m) => (m.kind === 'text' ? m.text : [m.kind, m.about?.name ?? m.text].filter(Boolean).join(' ')));
  const entry = async (name: string, room: string) => (await good(name, 'GET', '/talk/rooms')).items.find((r: { id: string }) => r.id === room);

  const line = async (name: string) => {
    const { ticket } = await good(name, 'GET', '/talk/ticket');
    return open(ticket);
  };
  const open = async (...shown: string[]) => {
    const socket = new WebSocket(`${services.url.replace('http', 'ws')}/api/v1/talk/signaling`, ['dainas-talk', ...shown]);
    lines.push(socket);
    const news: TalkNews[] = [];
    let closed: number | null = null;
    socket.onmessage = (e) => news.push(JSON.parse(String(e.data)));
    socket.onclose = (e) => (closed = e.code);
    await expect.poll(() => news.length || closed).toBeTruthy();
    return {
      news,
      closed: () => closed,
      close: () => socket.close(),
      say: (what: TalkSaid) => socket.send(JSON.stringify(what)),
      id: () => (news[0] as Extract<TalkNews, { type: 'ready' }>).line,
      of: <T extends TalkNews['type']>(type: T) => news.filter((n): n is Extract<TalkNews, { type: T }> => n.type === type)
    };
  };

  beforeAll(async () => {
    server = await startServer({ people: NAMES });
    services = await startServices(server, { talkCheckMs: 300, talkRingsMs: 1500, talkAwayMs: 3000, turn: { urls: 'turn:talk.example.com:3478,turns:talk.example.com:5349', secret: TURN } });
    for (const username of NAMES) {
      const res = await server.http().post('/api/v1/auth/login').send({ username, password: 'correct horse battery' }).expect(200);
      who[username] = { id: res.body.user.id, cookie: (res.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!, csrf: res.body.csrfToken };
    }
  }, 60_000);
  afterAll(async () => {
    for (const l of lines) l.close();
    await services?.close();
    await server?.close();
  });

  it('is one conversation for two people, whoever begins', async () => {
    const [a, b] = await Promise.all([two('tom', 'lena'), two('lena', 'tom')]);
    expect(a.id).toBe(b.id);
    expect([a.name, b.name, a.group, a.active]).toEqual(['lena', 'tom', false, true]);
    await say('tom', a.id, '\n  The survey is in Client projects.\n\n');
    const answer = await say('lena', a.id, 'Looking now');
    const page = await read('tom', a.id);
    expect(words(page.items)).toEqual(['  The survey is in Client projects.', 'Looking now']);
    expect([page.more, page.mark, page.items[1].from.name, page.items[1].id]).toEqual([false, answer.mark, 'lena', answer.id]);
    expect(await entry('tom', a.id)).toMatchObject({ name: 'lena', unread: 1, group: false, last: { text: 'Looking now' } });
    expect(await entry('lena', a.id)).toMatchObject({ unread: 0 });
    expect(await api('tom', 'PUT', `/talk/rooms/${a.id}/seen`, { number: answer.number })).toMatchObject({ status: 204 });
    expect(await entry('tom', a.id)).toMatchObject({ unread: 0 });
    // A lower number does not make it unread again, and one from the future does not hide what comes
    await good('tom', 'PUT', `/talk/rooms/${a.id}/seen`, { number: 1 });
    await good('tom', 'PUT', `/talk/rooms/${a.id}/seen`, { number: 1e9 });
    expect((await good('lena', 'GET', `/talk/rooms/${a.id}`)).people.find((p: { name: string }) => p.name === 'tom').seen).toBe(answer.number);
    await say('lena', a.id, 'One more');
    expect(await entry('tom', a.id)).toMatchObject({ unread: 1 });
  });

  it('is there for the people in it, and for nobody else', async () => {
    const room = await two('tom', 'mira');
    const message = await say('tom', room.id, 'Between us');
    const none = [404, 'NOT_FOUND'];
    for (const [method, path, body] of [
      ['GET', ''], ['PATCH', '', { name: 'x' }], ['DELETE', ''], ['GET', '/messages'], ['POST', '/messages', { id: crypto.randomUUID(), text: 'x' }], ['DELETE', `/messages/${message.id}`],
      ['PUT', '/seen', { number: 1 }], ['POST', '/people', { people: [id('lena')] }], ['DELETE', `/people/${id('mira')}`]
    ] as const) expect(await code('lena', method, `/talk/rooms/${room.id}${path}`, body), `${method} ${path}`).toEqual(none);
    expect(await entry('lena', room.id)).toBeUndefined();
    // Not even with the address of another conversation
    const own = await two('lena', 'paul');
    expect(await code('lena', 'DELETE', `/talk/rooms/${own.id}/messages/${message.id}`)).toEqual([404, 'MESSAGE_NOT_FOUND']);
    expect(await code('lena', 'POST', `/talk/rooms/${own.id}/messages`, { id: message.id, text: 'x' })).toEqual([409, 'ID_TAKEN']);
    expect(words((await read('mira', room.id)).items)).toEqual(['Between us']);
    // As for every other write: no cookie, and a foreign page
    expect((await fetch(`${services.url}/api/v1/talk/rooms`)).status).toBe(401);
    expect(await api('tom', 'POST', '/talk/rooms', { person: id('mira') }, { 'X-CSRF-Token': '' })).toMatchObject({ status: 403 });
    expect((await fetch(`${services.url}/api/v1/talk/ticket`)).status).toBe(401);
  });

  it('stores a message once, however often it is sent', async () => {
    const room = await two('tom', 'paul');
    const wish = { id: crypto.randomUUID(), text: 'Once' };
    const answers = await Promise.all([1, 2, 3, 4].map(() => api('tom', 'POST', `/talk/rooms/${room.id}/messages`, wish)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, 200, 200, 201]);
    expect(new Set(answers.map((a) => a.body.message.number)).size).toBe(1);
    expect(words((await read('paul', room.id)).items)).toEqual(['Once']);
    expect(await code('paul', 'POST', `/talk/rooms/${room.id}/messages`, wish)).toEqual([409, 'ID_TAKEN']);
  });

  it('refuses what is no message', async () => {
    const room = await two('tom', 'paul');
    const path = `/talk/rooms/${room.id}/messages`;
    for (const body of [{}, { text: 'x' }, { id: 'x', text: 'x' }, { id: crypto.randomUUID(), text: ' \n ' }, { id: crypto.randomUUID(), text: 'x', from: id('paul') }]) {
      expect(await code('tom', 'POST', path, body), JSON.stringify(body)).toEqual([400, 'VALIDATION_ERROR']);
    }
    expect(await code('tom', 'POST', path, { id: crypto.randomUUID(), text: 'x'.repeat(10_001) })).toEqual([400, 'TOO_LONG']);
    expect(await code('tom', 'POST', '/talk/rooms', { person: id('tom') })).toEqual([400, 'VALIDATION_ERROR']);
    expect(await code('tom', 'POST', '/talk/rooms', { person: crypto.randomUUID() })).toEqual([404, 'PERSON_NOT_FOUND']);
    expect(await code('tom', 'POST', '/talk/rooms', { name: 'A', people: [id('lena'), crypto.randomUUID()] })).toEqual([404, 'PERSON_NOT_FOUND']);
    expect(await code('tom', 'POST', '/talk/rooms', { name: 'A', people: [] })).toEqual([400, 'VALIDATION_ERROR']);
    expect(await code('tom', 'POST', '/talk/rooms', { name: 'A', people: [id('tom')] })).toEqual([400, 'VALIDATION_ERROR']);
    expect(await code('tom', 'POST', '/talk/rooms', { name: ' ', people: [id('lena')] })).toEqual([400, 'VALIDATION_ERROR']);
    expect((await good('tom', 'GET', '/talk/rooms')).items.some((r: { group: boolean }) => r.group)).toBe(false);
    // Signs that nobody sees are left out, and those that begin a line in other programs do so here
    expect((await say('tom', room.id, 'a\u0000\u000bb\u2028c')).text).toBe('a\nb\nc');
  });

  it('is a group that those who manage it change', async () => {
    const room = await group('tom', ' Project   team ', 'lena', 'mira');
    expect([room.name, room.group, room.manages, room.people.map((p) => p.name)]).toEqual(['Project team', true, true, ['lena', 'mira', 'tom']]);
    await say('tom', room.id, 'Before paul');
    const path = `/talk/rooms/${room.id}`;
    for (const args of [['PATCH', path, { name: 'x' }], ['DELETE', path], ['POST', `${path}/people`, { people: [id('paul')] }], ['DELETE', `${path}/people/${id('mira')}`]] as const) {
      expect(await code('lena', ...args)).toEqual([403, 'MANAGERS_ONLY']);
    }
    await good('tom', 'POST', `${path}/people`, { people: [id('paul'), id('lena')] });
    await good('tom', 'PATCH', path, { name: 'Access road' });
    await say('lena', room.id, 'After paul');
    expect(words((await read('mira', room.id)).items)).toEqual(['made Project team', 'Before paul', 'added paul', 'named Access road', 'After paul']);
    // Whoever is added does not read what was written before, and is not told that there is anything
    const page = await read('paul', room.id);
    expect([words(page.items), page.more, (await entry('paul', room.id)).unread]).toEqual([['added paul', 'named Access road', 'After paul'], false, 1]);
    expect(words((await read('paul', room.id, '?before=3')).items)).toEqual([]);
    expect(words((await read('paul', room.id, '?since=0')).items)).toEqual(['added paul', 'named Access road', 'After paul']);
    // Removed: nothing of it can be read any more
    await good('tom', 'DELETE', `${path}/people/${id('paul')}`);
    expect(await code('paul', 'GET', `${path}/messages`)).toEqual([404, 'NOT_FOUND']);
    // The last one who manages it leaves, and then the last of all
    await good('tom', 'DELETE', `${path}/people/${id('tom')}`);
    expect((await good('lena', 'GET', path)).manages).toBe(true);
    expect(words((await read('lena', room.id)).items).slice(-2)).toEqual(['removed paul', 'left tom']);
    await good('mira', 'DELETE', `${path}/people/${id('mira')}`);
    await good('lena', 'DELETE', `${path}/people/${id('lena')}`);
    expect((await server.storage.pool.query('SELECT 1 FROM talk_messages WHERE room_id = $1', [room.id])).rowCount).toBe(0);
    // Two people stay two people
    const pair = await two('tom', 'lena');
    expect(await code('tom', 'POST', `/talk/rooms/${pair.id}/people`, { people: [id('mira')] })).toEqual([409, 'NOT_A_GROUP']);
    expect(await code('tom', 'DELETE', `/talk/rooms/${pair.id}/people/${id('lena')}`)).toEqual([409, 'NOT_A_GROUP']);
  });

  it('tells the other one of a conversation with the first message, and can be put away', async () => {
    const path = `/talk/rooms/${(await two('nina', 'paul')).id}`;
    const room = path.split('/').at(-1)!;
    const line1 = await line('nina');
    const online = async (name: string) => (await good(name, 'GET', path)).people.find((p: { name: string }) => p.name === 'nina').online;
    expect([(await entry('nina', room)).last, await entry('paul', room), await online('paul')]).toEqual([null, undefined, false]);
    await say('nina', room, 'Hello');
    expect(await entry('paul', room)).toMatchObject({ name: 'nina', unread: 1, online: true });
    await expect.poll(() => line1.of('room').map((n) => n.room)).toEqual([room]);
    line1.close();
    await good('paul', 'DELETE', `${path}/people/${id('paul')}`);
    expect([await entry('paul', room), (await entry('nina', room)).last.text]).toEqual([undefined, 'Hello']);
    await say('nina', room, 'Are you there?');
    expect(await entry('paul', room)).toMatchObject({ unread: 2 });
    await good('paul', 'DELETE', `${path}/people/${id('paul')}`);
    expect((await two('paul', 'nina')).id).toBe(room);
    expect(await entry('paul', room)).toMatchObject({ unread: 2 });
  });

  it('always has somebody who manages a group', async () => {
    const path = `/talk/rooms/${(await group('rita', 'Managed', 'mira', 'lena', 'paul')).id}`;
    const manage = async (name: string) => [(await good(name, 'GET', path)).manages, (await good('lena', 'GET', path)).people.filter((p: { manages: boolean }) => p.manages).map((p: { name: string }) => p.name)];
    expect(await manage('mira')).toEqual([false, ['rita']]);
    await good('tom', 'PATCH', `/admin/users/${id('rita')}`, { disabled: true });
    const first = (await manage('lena'))[1][0] as string;
    expect([first, (await manage(first))[0]]).toEqual([expect.stringMatching(/lena|mira|paul/), true]);
    await good(first, 'PATCH', path, { name: 'Still managed' });
    const other = ['mira', 'paul'].find((n) => n !== first)!;
    expect(await code(other, 'PATCH', path, { name: 'x' })).toEqual([403, 'MANAGERS_ONLY']);
    // Back again, and with them their right
    await good('tom', 'PATCH', `/admin/users/${id('rita')}`, { disabled: false });
    expect(await manage(other)).toEqual([false, ['rita']]);
  });

  it('deletes a message for everybody, and only one’s own', async () => {
    const room = await group('tom', 'Deleting', 'lena');
    const message = await say('lena', room.id, 'A mistake');
    const { mark } = await read('tom', room.id);
    expect(await code('tom', 'DELETE', `/talk/rooms/${room.id}/messages/${message.id}`)).toEqual([403, 'NOT_YOURS']);
    for (let i = 0; i < 2; i += 1) expect(await good('lena', 'DELETE', `/talk/rooms/${room.id}/messages/${message.id}`)).toMatchObject({ deleted: true, text: '', number: message.number, mark: mark + 1 });
    const changes = await read('tom', room.id, `?since=${mark}`);
    expect(changes).toMatchObject({ anew: false, mark: mark + 1, items: [{ id: message.id, deleted: true, text: '' }] });
    expect((await server.storage.pool.query("SELECT 1 FROM talk_messages WHERE text LIKE '%mistake%'")).rowCount).toBe(0);
    expect(await entry('tom', room.id)).toMatchObject({ unread: 0 });
  });

  it('plans meetings, and names the next one', async () => {
    const { id: room } = await group('tom', 'Meetings', 'lena');
    const at = (minutes: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + minutes * 60_000).toISOString();
    const plan = (name: string, text: string, start: unknown, end: unknown, more = {}) => api(name, 'POST', `/talk/rooms/${room}/messages`, { id: crypto.randomUUID(), text, meeting: { start, end }, ...more });
    const next = async (name: string) => (await good(name, 'GET', `/talk/rooms/${room}`)).meeting;
    expect(await next('tom')).toBeNull();
    const late = await plan('tom', ' Later\n one ', at(300), at(330));
    expect(late).toMatchObject({ status: 201, body: { message: { kind: 'meeting', text: 'Later one', meeting: { start: at(300), end: at(330) } } } });
    const soon = (await plan('lena', 'Now', at(-10), at(20))).body.message;
    expect(await next('tom')).toEqual(soon);
    // Whoever comes later hears nothing of what was planned before
    await good('tom', 'POST', `/talk/rooms/${room}/people`, { people: [id('mira')] });
    expect(await next('mira')).toBeNull();
    expect(await code('lena', 'DELETE', `/talk/rooms/${room}/messages/${late.body.message.id}`)).toEqual([403, 'NOT_YOURS']);
    await read('tom', room).then((page) => good('tom', 'PUT', `/talk/rooms/${room}/seen`, { number: page.items.at(-1).number }));
    expect(await good('lena', 'DELETE', `/talk/rooms/${room}/messages/${soon.id}`)).toMatchObject({ kind: 'meeting', deleted: true, text: '' });
    // Said at the end too, for those who have read everything, and only once
    expect(await entry('tom', room)).toMatchObject({ unread: 1, last: { kind: 'cancelled', text: 'Now', from: { name: 'lena' }, meeting: { start: at(-10), end: at(20) } } });
    await good('lena', 'DELETE', `/talk/rooms/${room}/messages/${soon.id}`);
    expect((await entry('tom', room)).unread).toBe(1);
    expect((await next('tom')).text).toBe('Later one');
    for (const [start, end] of [[at(20), at(20)], [at(-20), at(-10)], [at(1), at(1 + 24 * 60 + 1)], ['2099-01-01T00:00:00.000Z', '2099-01-01T01:00:00.000Z'], ['soon', at(1)], ['2026-02-30T00:00:00.000Z', at(1)], [1, 2]])
      expect((await plan('tom', 'x', start, end)).status, String([start, end])).toBe(400);
    expect((await plan('tom', '', at(1), at(2))).status).toBe(400);
    expect((await plan('tom', 'x', at(1), at(2), { file: crypto.randomUUID() })).status).toBe(400);
    // Whoever manages the group can cancel it too, also when the other one is gone
    const left = (await plan('lena', 'Left behind', at(1), at(2))).body.message;
    await good('lena', 'DELETE', `/talk/rooms/${room}/people/${id('lena')}`);
    expect(await code('mira', 'DELETE', `/talk/rooms/${room}/messages/${late.body.message.id}`)).toEqual([404, 'MESSAGE_NOT_FOUND']);
    await good('tom', 'DELETE', `/talk/rooms/${room}/messages/${left.id}`);
    expect((await next('tom')).text).toBe('Later one');
  });

  it('gives older messages page by page, and begins anew for whoever has missed too much', async () => {
    const room = await two('mira', 'paul');
    await server.storage.pool.query("INSERT INTO talk_messages (room_id, number, mark, id, kind, user_id, text) SELECT $1, n, n, gen_random_uuid(), 'text', $2, 'm' || n FROM generate_series(1, 320) n", [room.id, id('paul')]);
    await server.storage.pool.query('UPDATE talk_rooms SET clock = 320 WHERE id = $1', [room.id]);
    const last = await read('mira', room.id);
    expect([last.items.length, last.items[0].text, last.more, last.anew]).toEqual([50, 'm271', true, false]);
    const before = await read('mira', room.id, '?before=40');
    expect([before.items.length, before.items[0].text, before.more]).toEqual([39, 'm1', false]);
    const some = await read('mira', room.id, '?since=300');
    expect([some.items.length, some.items[0].text, some.anew]).toEqual([20, 'm301', false]);
    const much = await read('mira', room.id, '?since=5');
    expect([much.items.length, much.items[0].text, much.more, much.anew]).toEqual([50, 'm271', true, true]);
    // The server was replaced by an older state of itself
    expect((await read('mira', room.id, '?since=900')).anew).toBe(true);
    expect((await entry('mira', room.id)).unread).toBe(100);
  });

  it('tells everybody who is there at once, and nobody else', async () => {
    const room = await group('tom', 'Live', 'lena');
    const [tom, lena, mira] = await Promise.all([line('tom'), line('lena'), line('mira')]);
    expect(lena.news[0]).toEqual({ type: 'ready', line: expect.any(String) });
    await expect.poll(async () => (await good('tom', 'GET', `/talk/rooms/${room.id}`)).people.map((p: { online: boolean }) => p.online)).toEqual([true, true]);
    const sent = await say('tom', room.id, 'Now');
    await expect.poll(() => lena.of('message').map((n) => n.message)).toEqual([sent]);
    await expect.poll(() => tom.of('message').length).toBe(1);
    await good('lena', 'PUT', `/talk/rooms/${room.id}/seen`, { number: sent.number });
    await expect.poll(() => tom.of('seen')).toEqual([{ type: 'seen', room: room.id, person: id('lena'), number: sent.number }]);
    await good('tom', 'DELETE', `/talk/rooms/${room.id}/people/${id('lena')}`);
    await expect.poll(() => lena.of('room').length).toBe(1);
    await say('tom', room.id, 'Without lena');
    await expect.poll(() => tom.of('message').length).toBe(3);
    expect(lena.of('message').length).toBe(1);
    expect(mira.of('message').length + mira.of('room').length + mira.of('seen').length).toBe(0);
    for (const l of [tom, lena, mira]) l.close();
  });

  it('opens a line with a ticket only, and once', async () => {
    const { ticket } = await good('tom', 'GET', '/talk/ticket');
    const first = await open(ticket);
    expect(first.news).toEqual([{ type: 'ready', line: expect.any(String) }]);
    // It is not even opened, also while the ticket of somebody else waits for its page
    await good('lena', 'GET', '/talk/ticket');
    for (const wrong of [[ticket], [], ['x'], ['a', 'b']]) {
      const line = await open(...wrong);
      await expect.poll(line.closed).toBe(1006);
      expect(line.news).toEqual([]);
    }
    const plain = await fetch(`${services.url}/api/v1/talk/signaling`, { headers: { Cookie: who['tom']!.cookie } });
    expect(plain.ok).toBe(false);
    first.close();
  });

  it('ends the line of whoever signs out', async () => {
    const res = await server.http().post('/api/v1/auth/login').send({ username: 'nina', password: 'correct horse battery' }).expect(200);
    who['nina-2'] = { id: res.body.user.id, cookie: (res.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!, csrf: res.body.csrfToken };
    const [stays, goes] = [await line('nina'), await line('nina-2')];
    await wait(700);
    expect([stays.closed(), goes.closed()]).toEqual([null, null]);
    await good('nina-2', 'POST', '/auth/logout');
    await expect.poll(goes.closed, { timeout: 5000 }).toBe(4401);
    const room = await two('tom', 'nina');
    const sent = await say('tom', room.id, 'Still there?');
    await expect.poll(() => stays.of('message').map((n) => n.message.id)).toEqual([sent.id]);
    expect(goes.of('message')).toEqual([]);
    stays.close();
  });

  const upload = async (name: string, file: string) => (await put(await server.signIn(name), file, 'content')).id;
  it('lets the others open a file that is sent, with the rights of the sender', async () => {
    const room = await group('tom', 'Files', 'lena', 'mira');
    const file = await upload('tom', 'plan.txt');
    expect((await api('lena', 'GET', `/files/${file}`)).status).toBe(404);
    const path = `/talk/rooms/${room.id}/messages`;
    for (let i = 0; i < 2; i += 1) {
      const sent = await good('tom', 'POST', path, { id: crypto.randomUUID(), text: 'Look', file });
      expect(sent).toMatchObject({ notShared: false, message: { text: 'Look', file: { id: file, name: 'plan.txt' } } });
    }
    expect((await api('lena', 'GET', `/files/${file}`)).body.name).toBe('plan.txt');
    expect((await api('mira', 'GET', `/files/${file}/details`)).body.mayEdit).toBe(false);
    expect((await api('paul', 'GET', `/files/${file}`)).status).toBe(404);
    // Somebody else's: it can be named only by whoever sees it, and is not shared further
    expect((await good('lena', 'POST', path, { id: crypto.randomUUID(), text: '', file })).notShared).toBe(true);
    const own = await group('paul', 'Other', 'olaf');
    expect(await code('paul', 'POST', `/talk/rooms/${own.id}/messages`, { id: crypto.randomUUID(), file })).toEqual([404, 'NOT_FOUND']);
    const elsewhere = await group('lena', 'Further', 'olaf');
    expect((await good('lena', 'POST', `/talk/rooms/${elsewhere.id}/messages`, { id: crypto.randomUUID(), file })).notShared).toBe(true);
    expect((await api('olaf', 'GET', `/files/${file}`)).status).toBe(404);
    // Shared as often as it can be: the message goes out all the same
    const many = await upload('tom', 'many.txt');
    await server.storage.pool.query("WITH s AS (INSERT INTO spaces (id, kind, name) SELECT gen_random_uuid(), 'family', 'Many ' || n FROM generate_series(1, 100) n RETURNING id) INSERT INTO shares (node_id, kind, space_id, rights, created_by) SELECT $1, 'space', id, 'view', $2 FROM s", [many, id('tom')]);
    expect(await good('tom', 'POST', path, { id: crypto.randomUUID(), text: 'Many', file: many })).toMatchObject({ notShared: true, message: { text: 'Many' } });
  });

  it('stores nothing without telling, also when the page goes away meanwhile', async () => {
    const room = await two('tom', 'lena');
    const there = await line('lena');
    // The request waits for the conversation, and the page does not wait for the answer
    const held = await server.storage.pool.connect();
    await held.query('BEGIN');
    await held.query('SELECT 1 FROM talk_rooms WHERE id = $1 FOR UPDATE', [room.id]);
    const gone = new AbortController();
    const { cookie, csrf } = who['tom']!;
    const sent = fetch(`${services.url}/api/v1/talk/rooms/${room.id}/messages`, { method: 'POST', signal: gone.signal, headers: { Cookie: cookie, 'X-CSRF-Token': csrf, 'Content-Type': 'application/json' }, body: JSON.stringify({ id: crypto.randomUUID(), text: 'On the way out' }) }).catch(() => null);
    await wait(500);
    gone.abort();
    await sent;
    await wait(200);
    await held.query('COMMIT');
    held.release();
    await expect.poll(() => there.of('message').map((n) => n.message.text)).toEqual(['On the way out']);
    there.close();
  });

  it('does not keep a session alive that only an open page uses', async () => {
    const room = await two('tom', 'lena');
    const seen = async () => String((await server.storage.pool.query('SELECT MAX(last_seen_at) AS at FROM sessions WHERE user_id = $1', [id('mira')])).rows[0].at);
    const own = await two('mira', 'lena');
    await server.storage.pool.query("UPDATE sessions SET last_seen_at = NOW() - INTERVAL '1 hour' WHERE user_id = $1", [id('mira')]);
    const before = await seen();
    await good('mira', 'PUT', `/talk/rooms/${own.id}/seen`, { number: 0 }, { 'X-Quiet': '1' });
    await good('mira', 'GET', '/talk/rooms', undefined, { 'X-Quiet': '1' });
    expect(await seen()).toBe(before);
    expect(await code('mira', 'PUT', `/talk/rooms/${own.id}/seen`, { number: 0 }, { 'X-Quiet': '1', 'X-CSRF-Token': '' })).toEqual([403, 'CSRF_INVALID']);
    await good('mira', 'GET', '/talk/rooms');
    expect(await seen()).not.toBe(before);
    expect(room.active).toBe(true);
  });

  it('keeps what was written when an account goes, and ends with the last one', async () => {
    const room = await two('lena', 'olaf');
    await say('olaf', room.id, 'Remember this');
    const alone = await group('olaf', 'Alone', 'tom');
    await good('tom', 'DELETE', `/talk/rooms/${alone.id}/people/${id('tom')}`);
    await good('tom', 'PATCH', `/admin/users/${id('olaf')}`, { disabled: true });
    expect(await good('lena', 'GET', `/talk/rooms/${room.id}`)).toMatchObject({ name: 'olaf', active: false });
    expect(await code('lena', 'POST', `/talk/rooms/${room.id}/messages`, { id: crypto.randomUUID(), text: 'x' })).toEqual([409, 'NOBODY_THERE']);
    await good('tom', 'DELETE', `/admin/users/${id('olaf')}`, { files: 'delete', confirm: 'olaf' });
    expect(await entry('lena', room.id)).toMatchObject({ name: 'Removed account', last: { text: 'Remember this', from: null } });
    expect((await server.storage.pool.query('SELECT 1 FROM talk_rooms WHERE id = $1', [alone.id])).rowCount).toBe(0);
  });

  describe('Calls', () => {
    type Line = Awaited<ReturnType<typeof line>>;
    const join = (name: string, room: string, on: Line, more = {}) => api(name, 'POST', `/talk/rooms/${room}/call`, { peer: crypto.randomUUID(), line: on.id(), muted: false, camera: false, ...more });
    const last = (on: Line) => on.of('call').at(-1);
    const names = (c: TalkCall | null | undefined) => c?.people.map((p) => p.name);

    it('rings for the others, and stops everywhere once somebody answers', async () => {
      const room = (await two('tom', 'lena')).id;
      const [tom, lena, tablet, mira] = await Promise.all([line('tom'), line('lena'), line('lena'), line('mira')]);
      const made = await join('tom', room, tom);
      expect(made).toMatchObject({ status: 200, body: { call: { room, answered: false, by: { name: 'tom' }, ringing: [id('lena')] } } });
      // Short-lived, and it does not say who it is for
      const [ice] = made.body.ice;
      expect(ice.urls).toEqual(['turn:talk.example.com:3478', 'turns:talk.example.com:5349']);
      expect(Number(ice.username.split(':')[0]) * 1000 - Date.now()).toBeLessThan(7 * 3600_000);
      expect(ice.credential).toBe(crypto.createHmac('sha1', TURN).update(ice.username).digest('base64'));
      expect(JSON.stringify(made.body)).not.toContain(TURN);
      for (const l of [lena, tablet]) await expect.poll(() => last(l)?.call?.ringing).toEqual([id('lena')]);
      // A page that was loaded meanwhile
      expect((await good('lena', 'GET', '/talk/calls')).items).toMatchObject([{ room, ringing: [id('lena')] }]);
      expect((await good('mira', 'GET', '/talk/calls')).items).toEqual([]);
      const answered = await join('lena', room, lena, { muted: true });
      expect(answered.body.call).toMatchObject({ answered: true, ringing: [], people: [{ name: 'tom' }, { name: 'lena', muted: true }] });
      const [first, second] = answered.body.call.people.map((p: { place: number }) => p.place);
      expect(second).toBe(first + 1);
      await expect.poll(() => last(tablet)?.call?.ringing).toEqual([]);
      // What two browsers tell each other goes to this one page only
      const [a, b] = answered.body.call.people.map((p: { peer: string }) => p.peer);
      lena.say({ type: 'signal', room, to: a, data: { hello: 1 } });
      await expect.poll(() => tom.of('signal')).toEqual([{ type: 'signal', room, from: b, place: second, data: { hello: 1 } }]);
      for (const l of [tablet, mira]) l.say({ type: 'signal', room, to: a, data: 'no' });
      mira.say({ type: 'me', room, muted: true, camera: true, sharing: true, hand: true });
      tom.say({ type: 'me', room, muted: true, camera: false, sharing: false, hand: true });
      await expect.poll(() => last(lena)?.call?.people[0]).toMatchObject({ name: 'tom', muted: true, hand: true, camera: false });
      expect(tom.of('signal')).toHaveLength(1);
      // One of two leaves: it is over for both, and the conversation says how long it was
      await wait(1100);
      await good('lena', 'DELETE', `/talk/rooms/${room}/call/people/${b}`);
      await expect.poll(() => last(tom)).toMatchObject({ call: null, why: 'ended' });
      await expect.poll(async () => (await read('tom', room)).items.at(-1)).toMatchObject({ kind: 'call', from: { name: 'tom' }, text: expect.stringMatching(/^[12]$/) });
      expect([...mira.of('call'), ...mira.of('signal'), ...tablet.of('signal')]).toEqual([]);
      for (const l of [tom, lena, tablet, mira]) l.close();
    });

    it('says that a call was missed or declined', async () => {
      const room = (await two('tom', 'paul')).id;
      const [tom, paul] = await Promise.all([line('tom'), line('paul')]);
      const { unread } = (await entry('paul', room))!;
      await join('tom', room, tom);
      await expect.poll(() => last(paul), { timeout: 4000 }).toMatchObject({ call: null, why: 'missed' });
      await expect.poll(async () => entry('paul', room)).toMatchObject({ unread: unread + 1, last: { kind: 'missed', from: { name: 'tom' } } });
      await join('tom', room, tom);
      await good('paul', 'POST', `/talk/rooms/${room}/call/decline`);
      await expect.poll(() => last(tom)).toMatchObject({ call: null, why: 'declined' });
      // The caller gives up
      const peer = crypto.randomUUID();
      await join('tom', room, tom, { peer });
      await good('tom', 'DELETE', `/talk/rooms/${room}/call/people/${peer}`);
      await expect.poll(() => last(paul)).toMatchObject({ call: null, why: 'ended' });
      expect((await good('paul', 'GET', '/talk/calls')).items).toEqual([]);
      // The time of the second one has passed meanwhile and ends no other
      await join('tom', room, tom);
      await wait(200);
      expect((await good('paul', 'GET', '/talk/calls')).items).toHaveLength(1);
      await good('paul', 'POST', `/talk/rooms/${room}/call/decline`);
      for (const l of [tom, paul]) l.close();
    });

    it('is for the people in the conversation only', async () => {
      const room = (await group('tom', 'Call', 'lena', 'mira')).id;
      const [tom, lena, mira, paul] = await Promise.all([line('tom'), line('lena'), line('mira'), line('paul')]);
      await join('tom', room, tom);
      const own = crypto.randomUUID();
      const { body } = await join('lena', room, lena, { peer: own });
      // The line can be slower than the answer
      await expect.poll(() => names(last(lena)?.call)).toEqual(['tom', 'lena']);
      const before = lena.of('call').length;
      expect(await join('paul', room, paul)).toMatchObject({ status: 404 });
      expect(await code('paul', 'POST', `/talk/rooms/${room}/call/decline`)).toEqual([404, 'NOT_FOUND']);
      expect(await code('paul', 'DELETE', `/talk/rooms/${room}/call/people/${own}`)).toEqual([404, 'NOT_FOUND']);
      // Only with a line of one's own, and not in the place of somebody else
      expect(await join('mira', room, tom)).toMatchObject({ status: 409, body: { code: 'LINE_REQUIRED' } });
      expect(await join('mira', room, mira, { peer: own })).toMatchObject({ status: 409, body: { code: 'ID_TAKEN' } });
      await good('mira', 'DELETE', `/talk/rooms/${room}/call/people/${own}`);
      expect(names((await good('mira', 'GET', '/talk/calls')).items[0])).toEqual(names(body.call));
      expect(lena.of('call')).toHaveLength(before);
      // Whoever is removed is out of the call too, and hears nothing more of it
      await good('tom', 'DELETE', `/talk/rooms/${room}/people/${id('lena')}`);
      await expect.poll(() => names(last(tom)?.call)).toEqual(['tom']);
      await expect.poll(() => last(lena)).toMatchObject({ call: null });
      const count = lena.of('call').length;
      await join('mira', room, mira);
      await expect.poll(() => names(last(tom)?.call)).toEqual(['tom', 'mira']);
      expect(lena.of('call')).toHaveLength(count);
      await good('tom', 'DELETE', `/talk/rooms/${room}`);
      await expect.poll(() => last(mira)).toMatchObject({ call: null });
      for (const l of [tom, lena, mira, paul]) l.close();
    });

    it('waits for a page that has lost its line, and not for one that was signed out', async () => {
      const room = (await group('tom', 'Lost', 'lena', 'nina')).id;
      const res = await server.http().post('/api/v1/auth/login').send({ username: 'nina', password: 'correct horse battery' }).expect(200);
      who['nina-3'] = { id: res.body.user.id, cookie: (res.headers['set-cookie'] as unknown as string[])[0]!.split(';')[0]!, csrf: res.body.csrfToken };
      const [tom, lena, nina] = await Promise.all([line('tom'), line('lena'), line('nina-3')]);
      await join('tom', room, tom);
      const peer = crypto.randomUUID();
      const { place } = (await join('lena', room, lena, { peer })).body.call.people[1];
      await join('nina-3', room, nina);
      lena.close();
      const state = () => last(tom)?.call?.people.map((p) => [p.name, p.away]);
      await expect.poll(state).toEqual([['tom', false], ['lena', true], ['nina', false]]);
      const anew = await line('lena');
      expect((await join('lena', room, anew, { peer, again: true })).body.call.people[1]).toMatchObject({ peer, place, away: false });
      // At once, and not only as if the line were lost
      await good('nina-3', 'POST', '/auth/logout');
      await expect.poll(state, { timeout: 2000 }).toEqual([['tom', false], ['lena', false]]);
      // On another device: the first one is out
      const other = await line('lena');
      await join('lena', room, other);
      await expect.poll(() => last(anew)?.call?.people.map((p) => [p.name, p.peer === peer])).toEqual([['tom', false], ['lena', false]]);
      // Nobody waits longer than that. Whoever comes back then has another number, so that the others notice.
      const before = last(tom)!.call!.people[1]!;
      other.close();
      await expect.poll(state, { timeout: 5000 }).toEqual([['tom', false]]);
      const late = await line('lena');
      const back = (await join('lena', room, late, { peer: before.peer, again: true })).body.call.people[1];
      expect(back.place).toBeGreaterThan(before.place);
      for (const l of [tom, anew, late]) l.close();
    });

    it('lets nobody into another call than the one they mean', async () => {
      const room = (await two('tom', 'lena')).id;
      const elsewhere = (await group('tom', 'Elsewhere', 'lena', 'mira')).id;
      const [tom, lena, tablet] = await Promise.all([line('tom'), line('lena'), line('lena')]);
      const { call } = (await join('tom', room, tom)).body;
      await good('tom', 'DELETE', `/talk/rooms/${room}/call/people/${call.people[0].peer}`);
      // Answered too late: nobody is rung because of it
      expect(await join('lena', room, lena, { call: call.id })).toMatchObject({ status: 409, body: { code: 'CALL_OVER' } });
      const next = (await join('tom', room, tom)).body.call;
      expect(await join('lena', room, lena, { call: call.id })).toMatchObject({ status: 409, body: { code: 'CALL_OVER' } });
      // From the answer, because the line can be slower
      const { people } = (await join('lena', room, lena, { call: next.id })).body.call;
      expect(people).toHaveLength(2);
      // The tablet takes its place, and the first page does not take it back
      const first = people[1].peer;
      await join('lena', room, tablet, { call: next.id });
      expect(await join('lena', room, lena, { call: next.id, peer: first, again: true })).toMatchObject({ status: 409, body: { code: 'CALL_LEFT' } });
      // Somebody is in one call at a time
      await join('lena', elsewhere, tablet);
      await expect.poll(() => last(tom)).toMatchObject({ room: elsewhere, call: { people: [{ name: 'lena' }] } });
      expect((await good('tom', 'GET', '/talk/calls')).items.map((c: TalkCall) => c.room)).toEqual([elsewhere]);
      for (const l of [tom, lena, tablet]) l.close();
      await good('tom', 'DELETE', `/talk/rooms/${elsewhere}`);
    });

    it('ends a call of two if only one comes back after the server started anew', async () => {
      const room = (await two('tom', 'lena')).id;
      const [tom, lena] = await Promise.all([line('tom'), line('lena')]);
      expect((await join('tom', room, tom, { again: true })).body.call).toMatchObject({ answered: true, ringing: [], people: [{ name: 'tom' }] });
      await expect.poll(() => last(tom), { timeout: 5000 }).toMatchObject({ call: null, why: 'ended' });
      // Both are back: it goes on
      await join('tom', room, tom, { again: true });
      await join('lena', room, lena, { again: true });
      await new Promise((r) => setTimeout(r, 3300));
      expect(last(tom)?.call?.people).toHaveLength(2);
      for (const l of [tom, lena]) l.close();
    });
  });
});
