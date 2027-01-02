import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Lifecycle } from '../../apps/api/src/app.module';
import { SCHEMA } from '../../apps/api/src/modules/backup/sides';
import { blobFile, call, machine, type Machine, names, newest, put, sha, text } from '../helpers/machine';
import { PASSWORD, type Person } from '../helpers/test-server';

describe('Going back to an earlier state on the running server', () => {
  let m: Machine;
  let ids: Record<string, string>;
  const people: Record<string, Person> = {};
  let spaces: Record<string, string>;
  const confirm: { confirm: string; madeAt: string | null } = { confirm: 'localhost', madeAt: null };
  const users = async () =>
    (await m.server.storage.pool.query('SELECT username, role, disabled_at IS NOT NULL AS off FROM users ORDER BY username')).rows as Array<{ username: string; role: string; off: boolean }>;

  beforeAll(async () => {
    m = await machine(['admin', 'boss', 'tom', 'lena', 'gone', 'given', 'leaver']);
    for (const n of ['boss', 'tom', 'lena', 'gone', 'given', 'leaver']) people[n] = await m.server.signIn(n);
    const { tom, lena, gone, given } = people as Record<string, Person>;
    await call(m.admin, 'patch', `/admin/users/${people['boss']!.id}`, { role: 'admin' }).expect(200);
    const space = async (p: Person, name: string) => String((await call(p, 'post', '/workspaces', { name, kind: 'business' }).expect(201)).body.id);
    spaces = { team: await space(tom!, 'Team'), old: await space(lena!, 'Old'), orphan: await space(gone!, 'Orphan') };
    for (const [p, id, username] of [[tom!, spaces['team']!, 'lena'], [lena!, spaces['old']!, 'tom']] as const) await call(p, 'post', `/workspaces/${id}/members`, { username, role: 'member' }).expect(201);
    ids = {
      a: (await put(tom!, 'a.txt', 'a, first')).id,
      b: (await put(tom!, 'b.txt', 'only in the backup later')).id,
      t: (await put(tom!, 't.txt', 'of the team', { spaceId: spaces['team'] })).id,
      o: (await put(lena!, 'o.txt', 'of the old workspace', { spaceId: spaces['old'] })).id,
      x: (await put(gone!, 'x.txt', 'of the orphan', { spaceId: spaces['orphan'] })).id,
      g: (await put(gone!, 'g.txt', 'private to a removed person')).id,
      v: (await put(given!, 'v.txt', 'given away')).id
    };
    const folder = (await call(tom!, 'post', '/files/folders', { parentId: null, name: 'folder' }).expect(201)).body.id;
    ids['folder'] = folder;
    ids['in'] = (await put(tom!, 'in.txt', 'in the folder', { parentId: folder })).id;
    const hers = (await call(lena!, 'post', '/calendars', { name: 'Of the old one', spaceId: spaces['old'] }).expect(201)).body.id;
    await event(lena!, hers, 'comes back with its workspace');
    await event(tom!, await calendar(tom!), 'deleted since');
    await board(spaces['old']!, 'of the old one', gone!.id);
    await board(spaces['team']!, 'deleted since', tom!.id);
    await talk('deleted since', tom!.id);
    await talk('goes on', tom!.id);
    await event(given!, await calendar(given!), 'private to somebody removed');
    await m.job(m.admin, 'post', '/admin/backups');
  });
  afterAll(() => m.close());
  // As crates/server/src/boards.rs writes them
  const board = (space: string, name: string, who: string) => m.server.storage.pool.query(
    `WITH b AS (INSERT INTO boards (id, space_id, name) VALUES (gen_random_uuid(), $1, $2) RETURNING id), l AS (INSERT INTO board_lists (id, board_id, name, position) SELECT gen_random_uuid(), id, 'To do', 0 FROM b RETURNING id),
       c AS (INSERT INTO cards (id, list_id, position, title, version) SELECT gen_random_uuid(), id, 0, $2, gen_random_uuid() FROM l RETURNING id) INSERT INTO card_people SELECT id, $3 FROM c`, [space, name, who]);
  // As crates/server/src/talk writes them
  const talk = (name: string, who: string) => m.server.storage.pool.query(
    `WITH r AS (INSERT INTO talk_rooms (id, name, clock) VALUES (gen_random_uuid(), $1, 1) RETURNING id), p AS (INSERT INTO talk_members (room_id, user_id, manages) SELECT id, $2, TRUE FROM r)
       INSERT INTO talk_messages (room_id, number, mark, id, kind, user_id, text) SELECT id, 1, 1, gen_random_uuid(), 'text', $2, $1 FROM r`, [name, who]);
  const calendar = async (p: Person) => (await call(p, 'get', '/calendars').expect(200)).body.items[0].id as string;
  const event = (p: Person, calendarId: string, title: string) => call(p, 'post', '/events', { calendarId, title, start: '2027-01-04T10:00', end: '2027-01-04T11:00', allDay: false, timeZone: 'UTC' }).expect(201);
  const events = async (p: Person) => ((await call(p, 'get', '/events?from=2027-01-01T00:00:00Z&to=2027-01-10T00:00:00Z&zone=UTC').expect(200)).body.items as Array<{ id: string; title: string; version: string }>);

  it('begins with a copy that changes nothing, and repairs what is damaged on the server', async () => {
    const { tom, lena, gone } = people as Record<string, Person>;
    // What happens after the backup
    const old = (await events(tom!)).find((e) => e.title === 'deleted since');
    await call(tom!, 'delete', `/events/${old!.id}`, { version: (await call(tom!, 'get', `/events/${old!.id}?zone=UTC`).expect(200)).body.version, scope: 'all', viewZone: 'UTC' }).expect(204);
    await event(tom!, await calendar(tom!), 'written since');
    await m.server.storage.pool.query(`DELETE FROM boards WHERE name = 'deleted since'`);
    await board(spaces['team']!, 'written since', tom!.id);
    await m.server.storage.pool.query(`DELETE FROM talk_rooms WHERE name = 'deleted since'`);
    await m.server.storage.pool.query(`UPDATE talk_messages SET text = '', deleted_at = NOW() WHERE text = 'goes on'`);
    await talk('written since', tom!.id);
    await put(tom!, 'new.txt', 'written since');
    const { versionId } = (await call(tom!, 'get', `/files/${ids['a']}`).expect(200)).body;
    await put(tom!, 'a.txt', 'a, second', { replaces: versionId });
    for (const id of [ids['b'], ids['folder']]) {
      await call(tom!, 'delete', `/files/${id}`).expect(204);
      await call(tom!, 'delete', `/trash/${id}`).expect(200);
    }
    for (const [p, id, space] of [[lena!, ids['o'], spaces['old']], [gone!, ids['x'], spaces['orphan']]] as const) {
      await call(p, 'delete', `/files/${id}`).expect(204);
      await call(p, 'delete', `/trash/${id}`).expect(200);
      await call(p, 'delete', `/workspaces/${space}`).expect(204);
    }
    await call(m.admin, 'patch', `/admin/users/${people['boss']!.id}`, { role: 'member' }).expect(200);
    await call(m.admin, 'patch', `/admin/users/${people['leaver']!.id}`, { disabled: true }).expect(200);
    await call(tom!, 'delete', `/workspaces/${spaces['team']}/members/${lena!.id}`).expect(204);
    await call(tom!, 'post', '/account/password', { current: PASSWORD, next: 'a new password since' }).expect(204);
    await call(m.admin, 'delete', `/admin/users/${gone!.id}`, { files: 'delete', confirm: 'gone' }).expect(204);
    await call(m.admin, 'delete', `/admin/users/${people['given']!.id}`, { files: 'give', to: 'tom' }).expect(204);
    // The name is given to somebody else
    for (const username of ['gone', 'nina']) await call(m.admin, 'post', '/admin/users', { username, displayName: `New ${username}`, password: PASSWORD }).expect(201);
    await m.server.storage.pool.query('UPDATE users SET password_given = FALSE');
    people['nina'] = await m.server.signIn('nina');
    await put(people['nina']!, 'n.txt', 'of somebody new');
    await m.server.app.get(Lifecycle).tidy();
    await expect(fs.stat(blobFile(m, 'only in the backup later'))).rejects.toThrow();
    await fs.writeFile(blobFile(m, 'of the team'), 'ruined text');

    const before = { users: await users(), files: await names(tom!) };
    const name = await newest(m);
    for (const p of [tom!, people['boss']!]) await call(p, 'post', '/admin/restores', { name }).expect(403);
    await call(m.admin, 'post', '/admin/restores', { name: 'no-such-backup' }).expect(404);
    await call(m.admin, 'get', '/admin/restores/copy').expect(404);
    expect(await m.job(m.admin, 'post', '/admin/restores', { name })).toMatchObject({ state: 'done', result: { files: 8, repaired: 1 } });
    expect({ users: await users(), files: await names(tom!) }).toEqual(before);
    expect(await text(tom!, ids['t']!)).toBe('of the team');
    await call(m.admin, 'post', '/admin/restores', { name }).expect(409);
  });

  it('says beforehand what would be lost, what comes back and what stays withdrawn', async () => {
    const { body } = await call(m.admin, 'get', '/admin/restores/copy').expect(200);
    expect(body).toMatchObject({ side: 'copy', state: 'ready', files: 8, people: 7, repaired: 1, serverName: expect.stringMatching(/^localhost/) });
    expect(body.consequences).toEqual({
      changes: 3,
      changedBy: 2,
      returning: 5, // b.txt, in.txt, o.txt, x.txt, g.txt
      trash: { added: 0, returning: 0 },
      links: 0,
      sharedAgain: [],
      newReaders: [],
      missingFiles: [],
      withdrawn: { disabled: 1, removed: 2, administrators: 1, passwords: 1, memberships: 1 },
      workspaces: [{ name: 'Old', owners: ['lena'] }, { name: 'Orphan', owners: [] }],
      removedPeople: ['gone']
    });
    Object.assign(confirm, { confirm: body.serverName, madeAt: body.madeAt });
    const list = (await call(m.admin, 'get', '/admin/restores/copy/changes').expect(200)).body;
    expect(list.items.map((i: { path: string; what: string; person: string }) => [i.path, i.what, i.person])).toEqual([['n.txt', 'new', 'New nina'], ['a.txt', 'changed', 'tom'], ['new.txt', 'new', 'tom']]);
    await call(people['tom']!, 'get', '/admin/restores/copy/changes').expect(403);
  });

  it('protects the content of the copy from the clean-up of the server', async () => {
    const { tom } = people as Record<string, Person>;
    await m.server.app.get(Lifecycle).tidy();
    for (const t of ['only in the backup later', 'in the folder', 'a, first']) expect(await fs.readFile(blobFile(m, t), 'utf8')).toBe(t);
    // Uploaded, and deleted for good, with the same content as something in the copy
    const { id } = await put(tom!, 'same.txt', 'in the folder');
    await call(tom!, 'delete', `/files/${id}`).expect(204);
    await call(tom!, 'delete', `/trash/${id}`).expect(200);
    expect(await fs.readFile(blobFile(m, 'in the folder'), 'utf8')).toBe('in the folder');
  });

  it('replaces only with the typed name, a recent sign-in, and an administrator who still is one', async () => {
    await call(m.admin, 'post', '/admin/restores/copy/promote', { ...confirm, confirm: 'something else' }).expect(400);
    await call(m.admin, 'post', '/admin/restores/other/promote', confirm).expect(404);
    await call(m.admin, 'post', '/admin/restores/replaced/promote', confirm).expect(409);
    const { pool } = m.server.storage;
    await pool.query(`UPDATE sessions SET confirmed_at = NOW() - INTERVAL '1 hour'`);
    for (const [method, url, body] of [['post', '/admin/restores', { name: 'x' }], ['post', '/admin/restores/copy/promote', confirm], ['delete', '/admin/restores/copy', undefined], ['get', '/admin/restores/copy/changes', undefined]] as const) {
      expect((await call(m.admin, method, url, body).expect(403)).body.code, url).toBe('CONFIRM_SIGN_IN');
    }
    await pool.query('UPDATE sessions SET confirmed_at = NOW()');

    expect((await call(m.admin, 'post', '/admin/restores/copy/promote', { ...confirm, madeAt: new Date().toISOString() }).expect(409)).body.code).toBe('COPY_CHANGED');
    expect((await call(m.admin, 'delete', '/admin/restores/copy', { madeAt: null }).expect(409)).body.code).toBe('COPY_CHANGED');
    const generation = async () => (await pool.query(`SELECT value FROM settings WHERE key = 'generation'`)).rows[0]?.value;
    const before = await generation();
    await call(m.admin, 'post', '/admin/restores/copy/promote', confirm).expect(202);
    await pool.query(`UPDATE users SET role = 'member' WHERE username = 'admin'`);
    await m.work();
    await pool.query(`UPDATE users SET role = 'admin' WHERE username = 'admin'`);
    const last = async () => (await pool.query(`SELECT state, error FROM jobs WHERE kind = 'replace' ORDER BY finished_at DESC LIMIT 1`)).rows[0];
    expect(await last()).toEqual({ state: 'failed', error: expect.stringContaining('no administrator any more') });
    // Asked for long ago
    await call(m.admin, 'post', '/admin/restores/copy/promote', confirm).expect(202);
    await pool.query(`UPDATE jobs SET created_at = NOW() - INTERVAL '5 minutes' WHERE state = 'queued'`);
    await m.work();
    expect(await last()).toEqual({ state: 'failed', error: expect.stringContaining('busy for too long') });
    expect(await generation()).toBe(before);
    expect(await names(people['tom']!)).toContain('new.txt');
  });

  it('brings the files back, and no right that was withdrawn', async () => {
    const { pool } = m.server.storage;
    expect(await m.job(m.admin, 'post', '/admin/restores/copy/promote', confirm)).toMatchObject({ state: 'done' });
    for (const p of [m.admin, ...Object.values(people)]) await call(p, 'get', '/files').expect(401);
    const former = people['gone']!;
    const kept = `gone-${former.id.slice(0, 8)}`;
    expect(await users()).toEqual([
      { username: 'admin', role: 'admin', off: false },
      { username: 'boss', role: 'member', off: false },
      { username: 'gone', role: 'member', off: false },
      { username: kept, role: 'member', off: true },
      { username: 'leaver', role: 'member', off: true },
      { username: 'lena', role: 'member', off: false },
      { username: 'nina', role: 'member', off: false },
      { username: 'tom', role: 'member', off: false }
    ]);
    for (const [username, password] of [['tom', PASSWORD], ['leaver', PASSWORD], [kept, PASSWORD], ['given', PASSWORD]]) {
      await m.server.http().post('/api/v1/auth/login').send({ username, password }).expect(401);
    }
    m.admin = await m.server.signIn('admin');
    for (const n of ['lena', 'nina', 'gone', 'boss']) people[n] = await m.server.signIn(n);
    const tom = (people['tom'] = await m.server.signIn('tom', 'a new password since'));
    expect(await names(tom)).toEqual(['a.txt', 'b.txt', 'folder']);
    expect(await text(tom, ids['a']!)).toBe('a, first');
    expect(await text(tom, ids['b']!)).toBe('only in the backup later');
    expect(await names(tom, `?folder=${ids['folder']}`)).toEqual(['in.txt']);
    expect(await names(people['nina']!)).toEqual([]);
    expect(await names(people['gone']!)).toEqual([]); // The new one does not get the files of the former
    // The team without lena; the files that were given to tom are still his
    await call(people['lena']!, 'get', `/files?space=${spaces['team']}`).expect(404);
    expect(await names(tom, `?space=${spaces['team']}`)).toEqual(['t.txt']);
    const mine = (await call(tom, 'get', '/spaces').expect(200)).body.items as Array<{ id: string; name: string; kind: string }>;
    const given = mine.find((s) => s.name === 'Files of given')!;
    expect(await names(tom, `?space=${given.id}`)).toEqual(['v.txt']);
    // Deleted workspaces: back to the owner; without one, to the administrator
    expect(await names(people['lena']!, `?space=${spaces['old']}`)).toEqual(['o.txt']);
    await call(tom, 'get', `/files?space=${spaces['old']}`).expect(404);
    expect(await names(m.admin, `?space=${spaces['orphan']}`)).toEqual(['x.txt']);
    // The files of the removed person are there, and nobody can open them
    const { rows } = await pool.query(`SELECT m.user_id FROM nodes n JOIN memberships m ON m.space_id = n.space_id WHERE n.id = $1`, [ids['g']]);
    expect(rows).toEqual([{ user_id: former.id }]);

    // Calendars stay as they are now. Only with a workspace that comes back its own do too.
    expect((await events(tom)).map((e) => e.title)).toEqual(['written since']);
    expect((await events(people['lena']!)).map((e) => e.title)).toEqual(['comes back with its workspace']);
    // So do boards
    expect((await m.server.storage.pool.query('SELECT b.name, c.title, (SELECT COUNT(*)::int FROM card_people p WHERE p.card_id = c.id) AS people FROM boards b JOIN board_lists l ON l.board_id = b.id JOIN cards c ON c.list_id = l.id ORDER BY b.name')).rows)
      .toEqual([{ name: 'of the old one', title: 'of the old one', people: expect.any(Number) }, { name: 'written since', title: 'written since', people: 1 }]);
    // Conversations are only as they are now: what was deleted there, or left, does not come back
    expect((await m.server.storage.pool.query('SELECT r.name, x.text, m.user_id FROM talk_rooms r JOIN talk_messages x ON x.room_id = r.id JOIN talk_members m ON m.room_id = r.id ORDER BY r.name')).rows)
      .toEqual([{ name: 'goes on', text: '', user_id: tom.id }, { name: 'written since', text: 'written since', user_id: tom.id }]);

    // The audit log goes on, backups too, and so does work on the files
    const audit = (await call(m.admin, 'get', '/admin/audit').expect(200)).body.items as Array<{ action: string }>;
    expect(audit.map((a) => a.action)).toEqual(expect.arrayContaining(['server.replaced', 'files.repaired', 'user.removed']));
    const { versionId } = (await call(tom, 'get', `/files/${ids['a']}`).expect(200)).body;
    await put(tom, 'a.txt', 'a, third', { replaces: versionId });
    expect(await m.job(m.admin, 'post', '/admin/backups')).toMatchObject({ state: 'done' });
    const overview = (await call(m.admin, 'get', '/admin/backups').expect(200)).body;
    expect(overview).toMatchObject({ copy: null, replaced: { state: 'ready' }, restoreTest: { ok: true }, disk: true, key: { confirmed: true } });
  });

  it('keeps the replaced server whole, and can put it back', async () => {
    let tom = people['tom']!;
    await m.server.app.get(Lifecycle).tidy();
    // Deleted for good on the new server, still needed by the old one
    await call(tom, 'delete', `/files/${ids['t']}`).expect(204);
    await call(tom, 'delete', `/trash/${ids['t']}`).expect(200);
    for (const t of ['written since', 'a, second', 'of somebody new', 'of the team']) expect(await fs.readFile(blobFile(m, t), 'utf8')).toBe(t);
    // Another copy may be made, but not put in place while this one is kept
    expect(await m.job(m.admin, 'post', '/admin/restores', { name: await newest(m) })).toMatchObject({ state: 'done' });
    const { madeAt } = (await call(m.admin, 'get', '/admin/restores/copy').expect(200)).body;
    expect((await call(m.admin, 'post', '/admin/restores/copy/promote', { ...confirm, madeAt }).expect(409)).body.code).toBe('REPLACED_EXISTS');

    expect(await m.job(m.admin, 'post', '/admin/restores/replaced/promote', confirm)).toMatchObject({ state: 'done' });
    tom = people['tom'] = await m.server.signIn('tom', 'a new password since');
    m.admin = await m.server.signIn('admin');
    expect(await names(tom)).toEqual(['a.txt', 'new.txt']);
    expect(await text(tom, ids['a']!)).toBe('a, second');
    expect(await text(tom, ids['t']!)).toBe('of the team');
    expect(await names(await m.server.signIn('nina'))).toEqual(['n.txt']);
    await m.server.http().post('/api/v1/auth/login').send({ username: 'tom', password: PASSWORD }).expect(401);
    expect((await call(m.admin, 'get', '/admin/backups').expect(200)).body).toMatchObject({ copy: { state: 'ready' }, replaced: { state: 'ready' } });
  });

  it('deletes exactly what nothing needs any more', async () => {
    const { pool } = m.server.storage;
    const named = async (...schemas: string[]) => (await pool.query(schemas.map((s) => `SELECT hash FROM ${s}.blobs`).join(' UNION ') + ' ORDER BY 1')).rows.map((r) => r.hash as string);
    await m.server.app.get(Lifecycle).tidy();
    expect(await m.onDisk()).toEqual(await named('public', SCHEMA.copy, SCHEMA.replaced));
    expect(await m.job(m.admin, 'delete', '/admin/restores/replaced')).toMatchObject({ state: 'done' });
    expect(await m.onDisk()).toEqual(await named('public', SCHEMA.copy));
    expect(await m.job(m.admin, 'delete', '/admin/restores/copy')).toMatchObject({ state: 'done' });
    expect(await m.onDisk()).toEqual(await named('public'));
    expect((await pool.query(`SELECT nspname FROM pg_namespace WHERE nspname IN ('${SCHEMA.copy}', '${SCHEMA.replaced}', 'leaving_server')`)).rows).toEqual([]);
    await call(m.admin, 'get', '/admin/restores/copy').expect(404);
    // Every file can still be read
    const tom = people['tom']!;
    expect(await text(tom, ids['a']!)).toBe('a, second');
  });
});

describe('A restored copy', () => {
  let m: Machine;
  let tom: Person;
  beforeAll(async () => {
    m = await machine(['admin', 'tom']);
    tom = await m.server.signIn('tom');
  });
  afterAll(() => m.close());
  const contentFiles = async () => {
    const dir = path.join(m.disk, (await fs.readdir(m.disk)).find((d) => d.startsWith('server-'))!, 'content');
    return (await fs.readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
  };
  const flip = async (file: string) => {
    const data = await fs.readFile(file);
    data[data.length - 1]! ^= 1;
    await fs.writeFile(file, data);
  };

  it('is made every month by the clock, proves the backup, and goes again', async () => {
    await put(tom, 'kept.txt', 'kept');
    await call(m.admin, 'put', '/admin/backups/settings', { enabled: true, hour: 2, timeZone: 'UTC' }).expect(200);
    await m.job(m.admin, 'post', '/admin/backups');
    const { pool } = m.server.storage;
    const tests = async () => Number((await pool.query(`SELECT COUNT(*) AS n FROM jobs WHERE kind = 'test_copy' AND state = 'done'`)).rows[0].n);
    expect(await tests()).toBe(1);
    expect((await call(m.admin, 'get', '/admin/backups').expect(200)).body).toMatchObject({ copy: null, restoreTest: { ok: true }, problem: null });
    await m.work();
    expect(await tests()).toBe(1);
    const age = (days: number) => pool.query(`UPDATE jobs SET created_at = created_at - make_interval(days => $1)`, [days]).then(() =>
      pool.query(`UPDATE settings SET value = jsonb_set(value::jsonb, '{at}', to_jsonb((NOW() - make_interval(days => $1))::text))::text WHERE key = 'restore_tested'`, [days]));
    await age(29);
    await m.work();
    expect(await tests()).toBe(1);
    await age(31);
    await fs.rm(blobFile(m, 'kept')); // Lost on the server: the test notices and brings it back
    await m.work();
    expect(await tests()).toBe(2);
    expect(await text(tom, (await call(tom, 'get', '/files').expect(200)).body.items[0].id)).toBe('kept');
    expect((await pool.query(`SELECT target FROM audit_events WHERE action = 'files.repaired'`)).rows[0].target).toContain('1 files');
    expect((await pool.query(`SELECT 1 FROM pg_namespace WHERE nspname = '${SCHEMA.copy}'`)).rowCount).toBe(0);
  });

  it('passes with damage on the backup disk only if the server still has the file', async () => {
    const [file] = await contentFiles();
    await flip(file!);
    const name = await newest(m);
    expect(await m.job(m.admin, 'post', '/admin/restores', { name })).toMatchObject({ state: 'done', result: { repaired: 0 } });
    expect((await call(m.admin, 'get', '/admin/backups').expect(200)).body.backups[0]).toMatchObject({ damaged: 1 }); // Noted, and copied again next time
    expect(await m.job(m.admin, 'delete', '/admin/restores/copy')).toMatchObject({ state: 'done' });
    await fs.rename(`${file}.damaged`, file!);
    const { id } = (await call(tom, 'get', '/files').expect(200)).body.items[0];
    await fs.rename(blobFile(m, 'kept'), path.join(m.server.storage.dataDir, 'aside'));
    expect(await m.job(m.admin, 'post', '/admin/restores', { name })).toMatchObject({ state: 'done' });
    // Named, and not to be used without saying so
    const { serverName, madeAt, missing, consequences } = (await call(m.admin, 'get', '/admin/restores/copy').expect(200)).body;
    expect({ missing, names: consequences.missingFiles }).toEqual({ missing: 1, names: ['kept.txt'] });
    expect((await call(m.admin, 'post', '/admin/restores/copy/promote', { confirm: serverName, madeAt }).expect(409)).body.code).toBe('FILES_MISSING');
    expect((await call(m.admin, 'get', '/admin/backups').expect(200)).body).toMatchObject({ restoreTest: { ok: false }, problem: expect.stringContaining('damaged') });
    expect(await m.job(m.admin, 'delete', '/admin/restores/copy')).toMatchObject({ state: 'done' });
    await fs.rename(path.join(m.server.storage.dataDir, 'aside'), blobFile(m, 'kept'));
    expect(await text(tom, id)).toBe('kept');
    await m.job(m.admin, 'post', '/admin/backups');
  });

  it('goes on after an interruption, and leaves nothing behind when another is chosen', async () => {
    const extra = await put(tom, 'extra.txt', 'extra');
    await m.job(m.admin, 'post', '/admin/backups');
    const name = await newest(m);
    await call(tom, 'delete', `/files/${extra.id}`).expect(204);
    await call(tom, 'delete', `/trash/${extra.id}`).expect(200);
    const copies = (m.worker as unknown as { copies: { stopping: boolean; bring(...a: unknown[]): Promise<boolean> } }).copies;
    const bring = copies.bring.bind(copies);
    copies.bring = async (...a) => {
      const done = await bring(...a);
      copies.stopping = true;
      return done;
    };
    const { rows } = await m.server.storage.pool.query('SELECT COUNT(*) AS n FROM blobs');
    expect(Number(rows[0].n)).toBe(1);
    // A second missing file, so that there is something left to do
    await fs.rm(blobFile(m, 'kept'));
    expect(await m.job(m.admin, 'post', '/admin/restores', { name })).toMatchObject({ state: 'failed', error: expect.stringContaining('Interrupted') });
    copies.stopping = false;
    copies.bring = bring;
    expect((await call(m.admin, 'get', '/admin/restores/copy').expect(200)).body).toMatchObject({ state: 'making', consequences: null });
    await call(m.admin, 'post', '/admin/restores/copy/promote', { confirm: 'localhost:4200', madeAt: null }).expect(409);
    await m.server.app.get(Lifecycle).tidy();
    expect(await m.job(m.admin, 'post', '/admin/restores', { name })).toMatchObject({ state: 'done' });
    expect(await m.onDisk()).toEqual([sha(Buffer.from('extra')), sha(Buffer.from('kept'))].sort());
    // Interrupted while it is deleted: once more
    await m.server.storage.pool.query(`UPDATE settings SET value = jsonb_set(value::jsonb, '{state}', '"deleting"')::text WHERE key = 'restored_copy'`);
    const other = ((await call(m.admin, 'get', '/admin/backups')).body.backups as Array<{ name: string }>).at(-1)!.name;
    expect(await m.job(m.admin, 'post', '/admin/restores', { name: other })).toMatchObject({ state: 'done' });
    await m.job(m.admin, 'delete', '/admin/restores/copy');
    expect(await m.onDisk()).toEqual([sha(Buffer.from('kept'))]);
  });

  it('replaces a busy server without a single broken answer or half-written file', async () => {
    await m.job(m.admin, 'post', '/admin/restores', { name: await newest(m) });
    const { serverName, madeAt } = (await call(m.admin, 'get', '/admin/restores/copy').expect(200)).body;
    const seen: number[] = [];
    let on = true;
    const busy = Array.from({ length: 6 }, async (_, i) => {
      let me = await m.server.signIn('tom');
      const data = Buffer.from(`busy ${i}`);
      for (let n = 0; on || n < 3; n += 1) {
        const begun = await call(me, 'post', '/uploads', { parentId: null, name: `${i}-${n}.txt`, size: data.length });
        const steps = [begun.status];
        if (begun.status === 201) {
          steps.push((await me.agent.put(`/api/v1/uploads/${begun.body.id}?offset=0`).set('X-CSRF-Token', me.csrf).set('Content-Type', 'application/octet-stream').send(data)).status);
          steps.push((await call(me, 'post', `/uploads/${begun.body.id}/complete`, { sha256: sha(data) })).status);
        }
        seen.push(...steps);
        if (steps.includes(401)) me = await m.server.signIn('tom');
      }
    });
    await new Promise((r) => setTimeout(r, 300));
    const asked = Date.now();
    const { id } = (await call(m.admin, 'post', '/admin/restores/copy/promote', { confirm: serverName, madeAt }).expect(202)).body;
    await m.work();
    on = false;
    await Promise.all(busy);
    expect(Date.now() - asked).toBeLessThan(10_000);
    const { pool } = m.server.storage;
    expect((await pool.query('SELECT state, error FROM jobs WHERE id = $1', [id])).rows[0]).toEqual({ state: 'done', error: null });
    expect(seen.filter((s) => s >= 500)).toEqual([]);
    expect(seen).toContain(401);
    const { rows: lost } = await pool.query(`SELECT 1 FROM versions v LEFT JOIN blobs b ON b.hash = v.blob_hash WHERE b.hash IS NULL`);
    expect(lost).toEqual([]);
    const disk = new Set(await m.onDisk());
    for (const { hash } of (await pool.query(`SELECT hash FROM public.blobs UNION SELECT hash FROM ${SCHEMA.replaced}.blobs`)).rows) expect(disk.has(hash)).toBe(true);
  });

  it('decides for every table whether it goes back or stays', async () => {
    // A new table is taken over from the running server. If it is about files, copies.ts has to know it.
    const { rows } = await m.server.storage.pool.query(`SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1`);
    expect(rows.map((r) => r.relname)).toEqual([
      'app_passwords', 'audit_events', 'backups', 'blobs', 'board_lists', 'boards', 'card_people', 'cards', 'collections', 'deleted_workspaces', 'departures', 'device_logins', 'entries', 'favourites', 'gone_entries', 'jobs', 'leftovers', 'locks', 'mailboxes', 'memberships', 'node_tags', 'nodes', 'notification_settings', 'notifications', 'passkeys', 'pictures', 'preferences', 'recovery_codes', 'schema_migrations',
      'second_factors', 'sessions', 'settings', 'shares', 'spaces', 'tags', 'talk_members', 'talk_messages', 'talk_rooms', 'texts', 'tickets', 'uploads', 'users', 'versions'
    ]);
  });
});
