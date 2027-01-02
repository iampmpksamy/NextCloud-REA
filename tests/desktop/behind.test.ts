import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import type { DeviceSummary, FolderListing } from '@dainas/shared-types';
import { call, put } from '../helpers/machine';
import { contentOf, Device, type Line, onServer, startLine } from '../helpers/device';
import { type Person, startServer, type TestServer } from '../helpers/test-server';
import { Behind } from '../helpers/window';

/** What stands behind the window, with a real server and real folders. */
const PEOPLE = Array.from({ length: 24 }, (_, i) => `p${i}`);
let server: TestServer;
let line: Line;
let next = 0;
const open: Behind[] = [];
const devices: Device[] = [];
beforeAll(async () => {
  server = await startServer({ people: ['admin', ...PEOPLE] });
  line = await startLine(server);
}, 60_000);
afterEach(async () => {
  line.trouble = () => null;
  for (const b of open.splice(0)) await b.remove();
  for (const d of devices.splice(0)) await d.remove();
});
afterAll(async () => {
  await line.close();
  await server.close();
});

const someone = () => server.signIn(PEOPLE[next++]!);
const start = async (env = {}) => {
  const b = await Behind.start(env);
  open.push(b);
  return b;
};
const items = async (p: Person, folder = '') => ((await call(p, 'get', `/files${folder && `?folder=${folder}`}`).expect(200)).body as FolderListing).items;
const mkdir = async (p: Person, name: string, parentId: string | null = null) => String((await call(p, 'post', '/files/folders', { parentId, name }).expect(201)).body.id);
const list = async (p: Person) => ((await call(p, 'get', '/devices').expect(200)).body as { items: DeviceSummary[] }).items.filter((d) => d.kind === 'linux');
const inStep = (b: Behind) => b.until((s) => s.folders.length > 0 && s.folders.every((f) => f.state === 'inStep'));
/** Connected and in step, with everything. */
const connected = async (tom: Person, env = {}) => {
  const b = await start(env);
  const { signIn } = await b.signIn(line.url, tom);
  const own = signIn!.places!.find((p) => p.own)!;
  const { id } = await b.call<{ id: string }>('connect', { folder: b.path('Cloud'), kind: own.kind, place: own.id });
  await b.call('choose', { id, out: [] });
  await inStep(b);
  return { b, id };
};

it('signs in, shows what there is, fetches only what was chosen, and goes on after a restart', async () => {
  const tom = await someone();
  const [photos, work] = [await mkdir(tom, 'Photos'), await mkdir(tom, 'Work')];
  await put(tom, 'a.jpg', 'picture', { parentId: photos });
  await put(tom, 'plan.txt', 'plan', { parentId: work });
  await put(tom, 'top.txt', 'top');
  const b = await start();
  const { signIn } = await b.signIn(line.url, tom);
  expect(b.opened[0]).toContain(`/link?code=${signIn!.code}`);
  const own = signIn!.places!.find((p) => p.own)!;
  const { id } = await b.call<{ id: string }>('connect', { folder: b.path('Cloud'), kind: 'space', place: own.id });
  expect((await b.state()).folders[0]).toMatchObject({ state: 'new', keyRemembered: true });
  const { folders, looseBytes, free } = await b.call<{ folders: Array<{ id: string; name: string; bytes: number; here: boolean }>; looseBytes: number; free: number }>('folders', { id });
  expect(folders.map((f) => [f.name, f.bytes, f.here])).toEqual([['Photos', 7, true], ['Work', 4, true]]);
  expect(looseBytes).toBe(3);
  expect(free).toBeGreaterThan(1e6);
  // Ended before anybody has chosen: nothing is fetched, and the question is still there
  await b.stop();
  b.begin();
  await new Promise((r) => setTimeout(r, 500));
  expect((await b.state()).folders[0]!.state).toBe('new');
  expect(await b.tree(id)).toEqual({});
  await b.call('choose', { id, out: [photos] });
  await inStep(b);
  expect(await b.tree(id)).toEqual({ 'Work/': '', 'Work/plan.txt': 'plan', 'top.txt': 'top' });

  // Killed, changed on both sides, and started again
  await b.stop(true);
  await fs.writeFile(b.path('Cloud', 'new.txt'), 'new');
  await put(tom, 'other.txt', 'other', { parentId: work });
  b.begin();
  await b.until((s) => s.folders[0]!.state === 'inStep' && s.folders[0]!.recent.length >= 2);
  expect((await b.tree(id))['Work/other.txt']).toBe('other');
  expect((await onServer(tom))['new.txt']).toBe('new');
  expect((await b.state()).folders[0]!.recent.map((r) => r.path).sort()).toEqual(['Work/other.txt', 'new.txt']);

  // Chosen anew: one comes, one goes, and only here
  await b.call('choose', { id, out: [work] });
  await expect.poll(async () => Object.keys(await b.tree(id)).sort(), { timeout: 20_000 }).toEqual(['Photos/', 'Photos/a.jpg', 'new.txt', 'top.txt']);
  expect(Object.keys(await onServer(tom))).toContain('Work/plan.txt');
}, 90_000);

it('takes in one folder below another that is left out, and nothing else of it', async () => {
  const tom = await someone();
  const photos = await mkdir(tom, 'Photos');
  const [a, c] = [await mkdir(tom, 'one', photos), await mkdir(tom, 'two', photos)];
  await put(tom, 'a.jpg', 'a', { parentId: a });
  await put(tom, 'c.jpg', 'c', { parentId: c });
  const { b, id } = await connected(tom);
  await b.call('choose', { id, out: [photos] });
  await expect.poll(() => b.tree(id), { timeout: 20_000 }).toEqual({});
  await b.call('choose', { id, out: [c] });
  await expect.poll(() => b.tree(id), { timeout: 20_000 }).toEqual({ 'Photos/': '', 'Photos/one/': '', 'Photos/one/a.jpg': 'a' });
  await expect(b.call('choose', { id, out: ['nothing'] })).rejects.toThrow('no such folder');
}, 90_000);

it('rests while it is paused, goes on afterwards, and ends in the middle of a large file', async () => {
  const tom = await someone();
  const { b, id } = await connected(tom);
  await b.call('pause', { minutes: 60 });
  const paused = (await b.until((s) => s.folders[0]!.state === 'paused')).folders[0]!;
  expect(Date.parse(paused.pausedUntil!) - Date.now()).toBeGreaterThan(59 * 60_000);
  await fs.writeFile(b.path('Cloud', 'a.txt'), 'a');
  await new Promise((r) => setTimeout(r, 4000));
  expect(await onServer(tom)).toEqual({});
  await b.call('go_on', { id });
  await expect.poll(() => onServer(tom), { timeout: 20_000 }).toEqual({ 'a.txt': 'a' });

  const large = 'x'.repeat(40_000_000);
  await fs.writeFile(b.path('Cloud', 'large.txt'), large);
  await b.until((s) => (s.folders[0]!.passing?.done ?? 0) > 0);
  await b.call('pause');
  const rest = (await b.until((s) => s.folders[0]!.state === 'paused')).folders[0]!;
  expect(rest.pausedUntil).toBeNull();
  expect(Object.keys(await onServer(tom))).toEqual(['a.txt']);
  line.requests.length = 0;
  await b.call('go_on');
  await expect.poll(async () => (await onServer(tom))['large.txt']?.length, { timeout: 30_000 }).toBe(large.length);
  // It went on from where it was, and did not begin again
  expect(line.requests.filter((r) => r.startsWith('PUT /uploads')).length).toBeLessThan(5);
  const from = Date.now();
  await b.stop();
  expect(Date.now() - from).toBeLessThan(5000);
}, 90_000);

for (const keep of ['copy', 'original', 'both'] as const) {
  it(`shows two versions of a file, and keeps what a person decides (${keep})`, async () => {
    const tom = await someone();
    await put(tom, 'plan.txt', 'first');
    const { b, id } = await connected(tom);
    const plan = (await items(tom))[0]!;
    await b.call('pause');
    await b.until((s) => s.folders[0]!.state === 'paused');
    await fs.writeFile(b.path('Cloud', 'plan.txt'), 'from here');
    await put(tom, 'plan.txt', 'from there', { fileId: plan.id, replaces: plan.versionId });
    await b.call('go_on');
    await expect.poll(async () => Object.values(await onServer(tom)).sort(), { timeout: 20_000 }).toEqual(['from here', 'from there']);
    await inStep(b);
    await expect.poll(() => b.told).toContain('Two versions of plan.txt');
    const [two] = await b.call<Array<{ id: string; name: string; thisComputer: boolean; copy: { mark: string; size: number }; original: { mark: string; size: number } }>>('versions', { id });
    expect(two).toMatchObject({ name: 'plan.txt', thisComputer: true, copy: { size: 9 }, original: { size: 10 } });
    const files = await b.call<{ rows: Array<{ name: string; status: string }> }>('files', { id });
    expect(files.rows.find((r) => r.name === 'plan.txt')!.status).toBe('two');
    const decide = (seen: string[]) => b.call('decide', { id, version: two!.id, keep, seen });
    await expect(decide([two!.copy.mark, 'something else'])).rejects.toThrow('Compare them again');
    await decide([two!.copy.mark, two!.original.mark]);
    const wanted = keep === 'both' ? ['from here', 'from there'] : [keep === 'copy' ? 'from here' : 'from there'];
    await expect.poll(async () => Object.values(await onServer(tom)).sort(), { timeout: 20_000 }).toEqual(wanted);
    await inStep(b);
    expect(Object.values(await b.tree(id)).sort()).toEqual(wanted);
    expect(await b.call('versions', { id })).toEqual([]);
    // The same file with its history
    const now = (await items(tom)).find((i) => i.name === 'plan.txt')!;
    expect(now.id).toBe(plan.id);
    expect(await contentOf(tom, now)).toBe(keep === 'copy' ? 'from here' : 'from there');
    if (keep === 'copy') expect((await call(tom, 'get', `/files/${plan.id}/versions`).expect(200)).body.items.length).toBeGreaterThanOrEqual(3);
  }, 90_000);
}

it('asks before it deletes much on the server, and does what the person says', async () => {
  const tom = await someone();
  for (let i = 0; i < 12; i += 1) await put(tom, `${i}.txt`, `${i}`);
  const { b, id } = await connected(tom);
  const all = async () => {
    for (let i = 0; i < 12; i += 1) await fs.rm(b.path('Cloud', `${i}.txt`));
    const s = await b.until((x) => x.folders[0]!.problems.some((p) => p.missing));
    expect(s.folders[0]!.problems[0]!.text).not.toContain('--');
    expect(Object.keys(await onServer(tom))).toHaveLength(12);
  };
  await all();
  await b.call('missing', { id, delete: false });
  await inStep(b);
  expect(Object.keys(await b.tree(id))).toHaveLength(12);
  await all();
  await b.call('missing', { id, delete: true });
  await expect.poll(async () => Object.keys(await onServer(tom)).length, { timeout: 20_000 }).toBe(0);
  await inStep(b);
  // Allowed once, not for ever
  for (let i = 0; i < 12; i += 1) await put(tom, `${i}.txt`, `${i}`);
  await expect.poll(async () => Object.keys(await b.tree(id)).length, { timeout: 30_000 }).toBe(12);
  await inStep(b);
  await all();
}, 90_000);

it('signs out: the server forgets the device, the files stay, and nothing is deleted when somebody comes back', async () => {
  const tom = await someone();
  await put(tom, 'a.txt', 'a');
  await put(tom, 'b.txt', 'b');
  const { b, id } = await connected(tom);
  expect(await list(tom)).toHaveLength(1);
  expect(await b.call('sign_out', { id })).toEqual({ stillKnown: false });
  expect(await list(tom)).toHaveLength(0);
  expect((await b.state()).folders).toEqual([]);
  expect(await b.tree(id)).toEqual({ 'a.txt': 'a', 'b.txt': 'b' });
  expect(await fs.readFile(b.path('config', 'keys.json'), 'utf8')).toBe('{}');
  await fs.rm(b.path('Cloud', 'a.txt'));
  const { signIn } = await b.signIn(line.url, tom);
  await b.call('connect', { folder: id, kind: 'space', place: signIn!.places!.find((p) => p.own)!.id });
  await b.call('choose', { id, out: [] });
  await inStep(b);
  expect(await b.tree(id)).toEqual({ 'a.txt': 'a', 'b.txt': 'b' });
}, 90_000);

it('says so when the device was signed out in the browser, and goes on with a new key', async () => {
  const tom = await someone();
  const { b, id } = await connected(tom);
  await call(tom, 'delete', `/devices/${(await list(tom))[0]!.id}`).expect(204);
  await b.until((s) => s.folders[0]!.state === 'signedOut');
  await expect.poll(() => b.told).toContain('Cloud has stopped');
  await fs.writeFile(b.path('Cloud', 'late.txt'), 'late');
  await b.call('sign_in_again', { id });
  await call(tom, 'post', `/devices/login/${(await b.state()).signIn!.code}/approve`).expect(204);
  await expect.poll(() => onServer(tom), { timeout: 20_000 }).toEqual({ 'late.txt': 'late' });
  expect((await b.state()).signIn).toBeNull();
  expect((await b.state()).folders).toHaveLength(1);

  // Another person with the same window: these files are not mixed up
  await call(tom, 'delete', `/devices/${(await list(tom))[0]!.id}`).expect(204);
  await b.until((s) => s.folders[0]!.state === 'signedOut');
  const lena = await someone();
  await put(lena, 'hers.txt', 'hers');
  await b.call('sign_in_again', { id });
  await call(lena, 'post', `/devices/login/${(await b.state()).signIn!.code}/approve`).expect(204);
  const s = await b.until((x) => x.signIn?.step === 'failed');
  expect(s.signIn!.why).toContain('connected with other files');
  expect(await onServer(lena)).toEqual({ 'hers.txt': 'hers' });
  await expect.poll(() => list(lena)).toEqual([]);
}, 90_000);

it('without a keyring: says so, never writes the key down, and asks again after a restart', async () => {
  const tom = await someone();
  const { b } = await connected(tom, { NO_KEYRING: '1' });
  expect((await b.state()).folders[0]!.keyRemembered).toBe(false);
  await b.stop();
  b.begin();
  await b.until((s) => s.folders[0]!.state === 'signedOut');
}, 90_000);

it('leaves no device behind when somebody gives up', async () => {
  const tom = await someone();
  const b = await start();
  await b.signIn(line.url, tom);
  expect(await list(tom)).toHaveLength(1);
  await b.call('cancel_sign_in');
  await expect.poll(() => list(tom)).toEqual([]);
  expect((await b.state()).signIn).toBeNull();
  await b.call('sign_in', { address: line.url });
  await call(tom, 'delete', `/devices/login/${(await b.state()).signIn!.code}`).expect(204);
  expect((await b.until((s) => s.signIn?.step === 'failed')).signIn!.why).toContain('refused');
}, 60_000);

it('waits for a server that is away, and connects folders that others have shared', async () => {
  const [tom, lena] = [await someone(), await someone()];
  const garden = await mkdir(tom, 'Garden');
  await put(tom, 'list.txt', 'list', { parentId: garden });
  await call(tom, 'post', '/shares', { kind: 'person', itemId: garden, userId: lena.id, rights: 'view' }).expect(201);
  const { b } = await connected(lena);
  const { signIn } = await b.signIn(line.url, lena);
  const share = signIn!.places!.find((p) => p.kind === 'share')!;
  expect(share).toMatchObject({ name: 'Garden', mayEdit: false });
  await expect(b.call('connect', { folder: b.path('Cloud', 'inside'), kind: 'share', place: share.id })).rejects.toThrow('cannot lie inside');
  const { id } = await b.call<{ id: string }>('connect', { folder: b.path('Garden'), kind: 'share', place: share.id });
  await b.call('choose', { id, out: [] });
  await inStep(b);
  expect(await b.tree(id)).toEqual({ 'list.txt': 'list' });
  line.trouble = () => 'before';
  await b.until((s) => s.folders.every((f) => f.state === 'offline'), 40_000);
  line.trouble = () => null;
  await b.call('go_on');
  await inStep(b);
}, 90_000);

it('refuses what could harm: odd addresses, places outside, programs, and unencrypted servers without a question', async () => {
  const tom = await someone();
  const { b, id } = await connected(tom);
  await fs.writeFile(b.path('secret.txt'), 'secret');
  await fs.symlink(b.path('secret.txt'), b.path('Cloud', 'link.txt'));
  await fs.writeFile(b.path('Cloud', 'x.desktop'), '[Desktop Entry]');
  await fs.writeFile(b.path('Cloud', 'run.sh'), '#!/bin/sh', { mode: 0o755 });
  await fs.writeFile(b.path('Cloud', 'ok.txt'), 'ok');
  b.opened.length = 0;
  for (const bad of ['../secret.txt', '/etc/passwd', 'link.txt', '.dainas-sync/journal.db', 'x.desktop', 'run.sh']) {
    await expect(b.call('open', { id, path: bad }), bad).rejects.toThrow();
  }
  await b.call('open', { id, path: 'ok.txt' });
  await b.call('open', { id, path: 'ok.txt', around: true });
  await b.call('open', { id });
  expect(b.opened).toEqual([b.path('Cloud', 'ok.txt'), b.path('Cloud'), b.path('Cloud')]);
  await b.call('open_web', { id, search: 'a&b ä' });
  expect(b.opened.at(-1)).toBe(`${line.url}/search?q=a%26b%20%C3%A4`);
  await b.call('about', { show: 'source' });
  await b.call('about', { show: 'licence' });
  expect(b.opened.slice(-2)).toEqual([expect.stringMatching(/^https:\/\/github\.com\/iampmpksamy\/NextCloud-REA\/tree\/(HEAD|v[\d.]+)$/), expect.stringMatching(/\/blob\/(HEAD|v[\d.]+)\/LICENSE$/)]);
  await expect(b.call('about', { show: 'else' })).rejects.toThrow();
  expect(await b.call('sign_in', { address: 'http://cloud.example.invalid' })).toEqual({ plain: true });
  for (const bad of ['file:///etc/passwd', 'https://tom:pw@cloud.example.invalid', '']) {
    await expect(b.call('sign_in', { address: bad }), bad).rejects.toThrow();
  }
  await expect(b.call('connect', { folder: b.path('x'), kind: 'space', place: 'x' })).rejects.toThrow('Sign in first');
  await expect(b.call('nonsense')).rejects.toThrow('no call');
}, 90_000);

it('fetches nothing into a folder for which nobody has chosen yet, whatever else goes on', async () => {
  const tom = await someone();
  const { b, id } = await connected(tom);
  const space = (await call(tom, 'post', '/workspaces', { name: 'Team', kind: 'business' }).expect(201)).body.id as string;
  await put(tom, 'team.txt', 'team', { spaceId: space });
  await b.signIn(line.url, tom);
  const second = (await b.call<{ id: string }>('connect', { folder: b.path('Team'), kind: 'space', place: space })).id;
  await b.call('pause');
  await b.until((s) => s.folders.find((f) => f.id === id)!.state === 'paused');
  await b.call('go_on');
  for (const name of ['go_on', 'try_again']) await b.call(name, { id: second });
  await put(tom, 'mark.txt', 'mark');
  await expect.poll(() => b.tree(id), { timeout: 20_000 }).toEqual({ 'mark.txt': 'mark' });
  await new Promise((r) => setTimeout(r, 1500));
  expect(await b.tree(second)).toEqual({});
  expect((await b.state()).folders.find((f) => f.id === second)!.state).toBe('new');
  await b.call('choose', { id: second, out: [] });
  await expect.poll(() => b.tree(second), { timeout: 20_000 }).toEqual({ 'team.txt': 'team' });
}, 90_000);

it('goes on showing everything while the keyring asks for its password', async () => {
  const tom = await someone();
  const question = path.join(os.tmpdir(), `dainas-question-${process.pid}`);
  await fs.writeFile(question, '');
  try {
    const b = await start({ KEYRING_ASKS: question });
    const { signIn } = await b.signIn(line.url, tom);
    const joined = b.call<{ id: string }>('connect', { folder: b.path('Cloud'), kind: 'space', place: signIn!.places!.find((p) => p.own)!.id });
    await new Promise((r) => setTimeout(r, 300));
    const said = await Promise.race([b.state(), new Promise((r) => setTimeout(() => r('stands still'), 3000))]);
    expect(said).toMatchObject({ signIn: { step: 'choose' } });
    // Not taken away under the feet of the folder that needs it
    await expect(b.call('cancel_sign_in')).rejects.toThrow('being connected');
    await fs.rm(question);
    const { id } = await joined;
    await b.call('choose', { id, out: [] });
    await inStep(b);
    expect(await list(tom)).toHaveLength(1);
  } finally {
    await fs.rm(question, { force: true });
  }
}, 60_000);

it('starts with the sign-in to the computer if somebody wants that', async () => {
  const b = await start();
  expect((await b.state()).startsAlone).toBe(false);
  await b.call('set', { startsAlone: true, theme: 'dark' });
  const file = b.path('.config/autostart/com.sixdainas.cloud.desktop');
  expect(await fs.readFile(file, 'utf8')).toMatch(/^Exec=".*" --background$/m);
  expect(await b.state()).toMatchObject({ startsAlone: true, theme: 'dark' });
  await b.call('set', { startsAlone: false });
  await expect(fs.access(file)).rejects.toThrow();
  await b.stop();
  b.begin();
  expect((await b.state()).theme).toBe('dark');
}, 30_000);

it('lets large files wait while the line costs money, in both directions, and everything else goes on', async () => {
  const tom = await someone();
  const { b, id } = await connected(tom);
  const large = 'x'.repeat(10_000_001);
  await b.call('metered', { is: true });
  expect(await b.state()).toMatchObject({ metered: true, spareMetered: true });
  await fs.writeFile(b.path('Cloud', 'film.mp4'), large);
  await fs.writeFile(b.path('Cloud', 'note.txt'), 'note');
  await put(tom, 'music.zip', large);
  await put(tom, 'small.txt', 'small');
  await expect.poll(async () => Object.keys(await onServer(tom)).sort(), { timeout: 20_000 }).toEqual(['music.zip', 'note.txt', 'small.txt']);
  await expect.poll(async () => Object.keys(await b.tree(id)).sort(), { timeout: 20_000 }).toEqual(['film.mp4', 'note.txt', 'small.txt']);
  // It rests, and says what waits
  expect((await b.until((s) => s.folders[0]!.state === 'inStep' && s.folders[0]!.later === 2)).folders[0]!.problems).toEqual([]);
  await b.call('metered', { is: false });
  await expect.poll(async () => [Object.keys(await onServer(tom)).length, Object.keys(await b.tree(id)).length], { timeout: 30_000 }).toEqual([4, 4]);
  await b.until((s) => s.folders[0]!.state === 'inStep' && s.folders[0]!.later === 0);

  // In the middle of a file, and only until somebody does not want it
  await b.call('set', { uploadLimit: 1000 });
  await fs.writeFile(b.path('Cloud', 'film.mp4'), `${large}${large}`);
  await b.until((s) => (s.folders[0]!.passing?.done ?? 0) > 0, 30_000);
  await b.call('metered', { is: true });
  await b.until((s) => s.folders[0]!.later === 1, 30_000);
  await b.call('set', { uploadLimit: 0 });
  await new Promise((r) => setTimeout(r, 1500));
  expect((await onServer(tom))['film.mp4']).toHaveLength(large.length);
  await b.call('set', { spareMetered: false });
  await expect.poll(async () => (await onServer(tom))['film.mp4']!.length, { timeout: 30_000 }).toBe(2 * large.length);
}, 120_000);

it('leaves a large file that was changed on both sides where it is, until the other one can come', async () => {
  const tom = await someone();
  const large = (c: string) => c.repeat(10_000_001);
  const film = await put(tom, 'film.mp4', large('a'));
  const { b, id } = await connected(tom);
  await b.call('metered', { is: true });
  await put(tom, 'film.mp4', large('b'), { fileId: film.id, replaces: film.versionId });
  await put(tom, 'new.zip', large('c'));
  await fs.writeFile(b.path('Cloud', 'film.mp4'), 'mine');
  await fs.writeFile(b.path('Cloud', 'new.zip'), 'also mine');
  await b.until((s) => s.folders[0]!.state === 'inStep' && s.folders[0]!.later === 2, 30_000);
  // Saved once more under the same name
  await fs.writeFile(b.path('Cloud', 'film.mp4'), 'mine, later');
  await b.call('go_on', { id });
  await new Promise((r) => setTimeout(r, 3000));
  expect((await b.state()).folders[0]).toMatchObject({ state: 'inStep', later: 2, problems: [] });
  expect(await b.tree(id)).toEqual({ 'film.mp4': 'mine, later', 'new.zip': 'also mine' });
  await b.call('metered', { is: false });
  await expect.poll(async () => Object.values(await b.tree(id)).map((t) => t.slice(0, 20)).sort(), { timeout: 30_000 })
    .toEqual(['also mine', large('b').slice(0, 20), large('c').slice(0, 20), 'mine, later']);
  expect((await b.tree(id))['film.mp4']!.slice(0, 3)).toBe('bbb');

  // Known before anything starts: nothing of a large file goes out first
  await b.stop();
  (b as unknown as { env: object }).env = { METERED: '1' };
  await fs.writeFile(b.path('Cloud', 'late.zip'), large('d'));
  b.begin();
  const s = await b.until((s) => s.folders[0]!.state === 'inStep' && s.folders[0]!.later === 1, 30_000);
  expect(s.metered).toBe(true);
  expect(Object.keys(await onServer(tom))).not.toContain('late.zip');
}, 120_000);

it('sends no faster than somebody wants, and a pause does not wait for the slow rest', async () => {
  const tom = await someone();
  const { b } = await connected(tom);
  for (const bad of [1, 49, 1e12]) await expect(b.call('set', { uploadLimit: bad })).rejects.toThrow('limit');
  await b.call('set', { uploadLimit: 1000 });
  const from = Date.now();
  await fs.writeFile(b.path('Cloud', 'a.bin'), 'x'.repeat(2_500_000));
  await expect.poll(async () => Object.keys(await onServer(tom)), { timeout: 20_000 }).toEqual(['a.bin']);
  expect(Date.now() - from).toBeGreaterThan(2400);
  await b.stop();
  b.begin();
  await inStep(b);
  expect(await b.state()).toMatchObject({ uploadLimit: 1000 });
  await fs.writeFile(b.path('Cloud', 'b.bin'), 'y'.repeat(9_000_000));
  await b.until((s) => s.folders[0]!.passing?.path === 'b.bin');
  const before = Date.now();
  await b.call('pause');
  await b.until((s) => s.folders[0]!.state === 'paused');
  expect(Date.now() - before).toBeLessThan(1500);
  await b.call('set', { uploadLimit: 0 });
  await b.call('go_on');
  await expect.poll(async () => (await onServer(tom))['b.bin']?.length, { timeout: 20_000 }).toBe(9_000_000);
}, 90_000);

it('tells once what others did, and nothing from before', async () => {
  const [tom, lena] = [await someone(), await someone()];
  const share = async (name: string) => {
    const item = await mkdir(lena, name);
    await call(lena, 'post', '/shares', { kind: 'person', itemId: item, userId: tom.id, rights: 'view' }).expect(201);
    return item;
  };
  await share('Old');
  const { b } = await connected(tom, { ASK_EVERY_MS: '150' });
  const known = async () => Object.values((JSON.parse(await fs.readFile(b.path('config', 'settings.json'), 'utf8')) as { seen: Record<string, string[]> }).seen)[0]?.length;
  await expect.poll(known, { timeout: 10_000 }).toBe(1);
  const again = await share('New folder');
  await expect.poll(() => b.told, { timeout: 10_000 }).toHaveLength(1);
  expect(b.told[0]).toMatch(/^.+ shared “New folder” with you$/);
  await b.stop();
  await share('While away');
  b.begin();
  await expect.poll(() => b.told, { timeout: 15_000 }).toHaveLength(2);
  expect(b.told[1]).toContain('While away');
  const space = (await call(lena, 'post', '/workspaces', { name: 'Choir', kind: 'business' }).expect(201)).body.id as string;
  await call(lena, 'post', `/workspaces/${space}/members`, { username: PEOPLE[next - 2], role: 'member' }).expect(201);
  await expect.poll(() => b.told, { timeout: 10_000 }).toHaveLength(3);
  expect(b.told[2]).toContain('added you to Choir');
  await new Promise((r) => setTimeout(r, 800));
  expect(b.told).toHaveLength(3);
  // In the trash the notice is gone, and with the folder it comes back. That is not new
  const bell = async () => ((await call(tom, 'get', '/notifications').expect(200)).body as { items: unknown[] }).items.length;
  const all = await bell();
  await call(lena, 'delete', `/files/${again}`).expect((r) => expect(r.status).toBeLessThan(300));
  await expect.poll(bell).toBe(all - 1);
  await expect.poll(known).toBe(all);
  await new Promise((r) => setTimeout(r, 800));
  await call(lena, 'post', `/trash/${again}/restore`, {}).expect((r) => expect(r.status).toBeLessThan(300));
  await expect.poll(bell).toBe(all);
  await new Promise((r) => setTimeout(r, 800));
  expect(b.told).toHaveLength(3);
}, 90_000);

/** As a file manager does it. */
const beside = async (at: string) => {
  const line = net.connect(at);
  const roots: string[][] = [];
  const waiting = new Map<number, (v: Record<string, unknown>) => void>();
  let [rest, count] = ['', 0];
  line.on('error', () => undefined);
  line.on('data', (d) => {
    const lines = (rest + String(d)).split('\n');
    rest = lines.pop()!;
    for (const said of lines.map((l) => JSON.parse(l) as Record<string, unknown>)) {
      if (said['roots']) roots.push(said['roots'] as string[]);
      else waiting.get(said['n'] as number)?.(said);
    }
  });
  const ask = (q: object) =>
    new Promise<Record<string, unknown>>((done) => {
      waiting.set((count += 1), done);
      line.write(`${JSON.stringify({ n: count, ...q })}\n`);
    });
  const look = async (...paths: string[]) => (await ask({ look: paths }))['states'] as Array<string | null>;
  return { line, roots, ask, look };
};

it.skipIf(process.platform === 'win32')('tells file managers how files stand, and opens their pages', async () => {
  const tom = await someone();
  const work = await mkdir(tom, 'Work');
  const plan = await put(tom, 'plan.txt', 'plan', { parentId: work });
  await put(tom, 'top.txt', 'top');
  const at = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'dainas-beside-')), 'app', 'files.sock');
  const { b, id } = await connected(tom, { BESIDE: at });
  const inside = (...names: string[]) => path.join(id, ...names);
  const m = await beside(at);
  // Nobody else may ask
  expect((await fs.stat(path.dirname(at))).mode & 0o077).toBe(0);
  expect(await m.look(inside('Work'), inside('Work', 'plan.txt'), inside('top.txt'))).toEqual(['same', 'same', 'same']);
  expect(m.roots).toEqual([[id]]);
  expect(await m.look(inside('.dainas-sync'), inside('gone.txt'), b.path('config'), '/', id, 'x', `${id}x/y`)).toEqual([null, null, null, null, null, null, null]);

  // Nothing reaches the server now: what was changed is not called synced, and neither is its folder
  line.trouble = () => 'before';
  await fs.writeFile(inside('Work', 'plan.txt'), 'changed here');
  await fs.writeFile(inside('new.txt'), 'new');
  await b.until((s) => s.folders[0]!.state === 'offline');
  expect(await m.look(inside('Work'), inside('Work', 'plan.txt'), inside('new.txt'), inside('top.txt'))).toEqual([null, 'waits', 'waits', 'same']);
  expect(await m.ask({ do: 'link', path: inside('new.txt') })).toMatchObject({ error: 'This is not on the server yet.' });
  await expect.poll(() => b.told).toContain('new.txt: not possible');
  const before = m.roots.length;
  line.trouble = () => null;
  await b.call('go_on', { id });
  await inStep(b);
  await expect.poll(() => m.roots.length).toBeGreaterThan(before);
  expect(await m.look(inside('Work'), inside('Work', 'plan.txt'), inside('new.txt'))).toEqual(['same', 'same', 'same']);

  // Pages
  b.opened.length = 0;
  expect(await m.ask({ do: 'link', path: inside('Work', 'plan.txt') })).toMatchObject({ link: `${line.url}/item/${plan.id}` });
  for (const act of ['share', 'versions', 'open']) expect(await m.ask({ do: act, path: inside('Work', 'plan.txt') })).toMatchObject({ done: true });
  expect(b.opened).toEqual(['?show=share', '?show=versions', ''].map((q) => `${line.url}/item/${plan.id}${q}`));
  expect(await m.ask({ do: 'link', path: id })).toMatchObject({ link: `${line.url}/files` });
  expect(await m.ask({ do: 'delete', path: inside('top.txt') })).toMatchObject({ error: 'There is no such page.' });
  expect(await m.ask({ do: 'share', path: '/etc/passwd' })).toMatchObject({ error: 'This lies in no connected folder.' });
  await fs.symlink(id, b.path('way'));
  expect(await m.ask({ do: 'link', path: b.path('way', 'Work') })).toMatchObject({ link: `${line.url}/item/${work}` });
  expect(await b.call('item_page', { id, item: plan.id, show: 'link' })).toBe(`${line.url}/item/${plan.id}`);
  await expect(b.call('item_page', { id, item: '../x', show: 'share' })).rejects.toThrow('no such page');

  // Killed: the old socket is in nobody's way, and a second program does not take it from the first
  const closed = new Promise((r) => m.line.once('close', r));
  await b.stop(true);
  await closed;
  b.begin();
  await inStep(b);
  const again = await beside(at);
  expect(await again.look(inside('top.txt'))).toEqual(['same']);
  // Something that is no question is no reason to hang up
  again.line.write('{"n":7,"look":["\\udcff"]}\nno question\n');
  expect(await again.look(inside('top.txt'))).toEqual(['same']);
  again.line.destroy();
  const last = await beside(at);
  await b.call('sign_out', { id });
  await expect.poll(() => last.roots.at(-1)).toEqual([]);
  expect(await last.look(inside('top.txt'))).toEqual([null]);
  last.line.destroy();
  await fs.rm(path.dirname(path.dirname(at)), { recursive: true });
});

it.skipIf(process.platform === 'win32')('calls nothing synced that is not, says nothing of what never will be, and bears those who do not listen', async () => {
  const tom = await someone();
  const work = await mkdir(tom, 'Work');
  const many = await mkdir(tom, 'Many');
  for (let i = 0; i < 20; i++) await put(tom, `${i}.txt`, `${i}`, { parentId: many });
  await put(tom, 'plan.txt', 'plan', { parentId: work });
  const at = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'dainas-beside-')), 'app', 'files.sock');
  const { b, id } = await connected(tom, { BESIDE: at });
  const inside = (...names: string[]) => path.join(id, ...names);
  const m = await beside(at);
  expect(await m.ask({ folder: id })).toMatchObject({ states: { Many: 'same', Work: 'same', '.dainas-sync': null } });
  expect(await m.ask({ folder: inside('Work') })).toMatchObject({ states: { 'plan.txt': 'same' } });
  expect(await m.ask({ folder: '/etc' })).toMatchObject({ states: {} });

  // Links, what lies behind them, and files that programs make for themselves
  await fs.symlink('/etc', inside('Work', 'link'));
  await fs.writeFile(inside('Work', 'x.tmp'), 'x');
  await expect.poll(async () => (await b.state()).folders[0]!.state, { timeout: 15_000 }).toBe('attention');
  expect(await m.look(inside('Work', 'link'), inside('Work', 'link', 'passwd'), inside('Work', 'x.tmp'), inside('Work'))).toEqual([null, null, null, 'same']);

  // A large file that waits for another line
  await b.call('metered', { is: true });
  await fs.writeFile(inside('Work', 'film.mp4'), 'x'.repeat(10_000_001));
  await b.until((s) => s.folders[0]!.later === 1);
  expect(await m.look(inside('Work', 'film.mp4'), inside('Work'), inside('Many'))).toEqual(['waits', 'waits', 'same']);
  await fs.rm(inside('Work', 'film.mp4'));
  await fs.rm(inside('Work', 'link'));
  await inStep(b);

  // Much is missing, and the app asks whether that was on purpose
  for (let i = 0; i < 15; i++) await fs.rm(inside('Many', `${i}.txt`));
  await b.until((s) => s.folders[0]!.state === 'attention');
  expect(await m.look(inside('Many'), inside('Many', '19.txt'))).toEqual([null, 'same']);

  // Somebody who asks and never reads the answers, and one who comes by a link to the home folder
  const deaf = net.connect(at);
  deaf.on('error', () => undefined);
  deaf.pause();
  const question = `${JSON.stringify({ n: 1, look: Array<string>(2000).fill(inside('Many')) })}\n`;
  for (let i = 0; i < 100; i++) deaf.write(question);
  const gone = new Promise((r) => deaf.once('close', r));
  for (let i = 0; i < 20; i++) expect(await m.look(inside('Work'))).toEqual([null]);
  await new Promise((r) => setTimeout(r, 3000));
  deaf.resume();
  await gone;
  await b.stop();
  await fs.symlink(b.dir, `${b.dir}-link`);
  (b as unknown as { env: object }).env = { BESIDE: at, HOME: `${b.dir}-link` };
  b.begin();
  await b.until((s) => s.folders[0]!.state === 'attention');
  const last = await beside(at);
  expect(await last.look(path.join(`${b.dir}-link`, 'Cloud', 'Many', '19.txt'))).toEqual(['same']);
  expect(last.roots[0]).toEqual([id, path.join(`${b.dir}-link`, 'Cloud')]);
  last.line.destroy();
  await fs.rm(`${b.dir}-link`);
  await fs.rm(path.dirname(path.dirname(at)), { recursive: true });
}, 90_000);
