import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NotificationList, NotificationSettings, Share } from '@dainas/shared-types';
import { Lifecycle } from '../../apps/api/src/app.module';
import { BackupsService } from '../../apps/api/src/modules/backup/backups.service';
import { MailService } from '../../apps/api/src/modules/mail/mail.service';
import { type MailServer, startMailServer } from '../helpers/mail-server';
import { call, type Machine, machine, newest, put } from '../helpers/machine';
import type { Person } from '../helpers/test-server';

describe('Notifications', () => {
  let m: Machine;
  let mail: MailServer;
  const people: Record<string, Person> = {};
  let tom: Person;
  let lena: Person;
  let mira: Person;
  const sql = (q: string, values: unknown[] = []) => m.server.storage.pool.query(q, values);
  const list = async (p: Person) => (await call(p, 'get', '/notifications').expect(200)).body as NotificationList;
  const short = async (p: Person) => (await list(p)).items.map((n) => (n.kind === 'share' ? `${n.by}: ${n.item.name}, ${n.rights}` : n.kind === 'workspace' ? `${n.by}: ${n.workspace.name}` : n.title));
  const share = async (p: Person, itemId: string, to: object, rights = 'view') => (await call(p, 'post', '/shares', { kind: 'spaceId' in to ? 'space' : 'person', itemId, rights, ...to }).expect(201)).body as Share;
  const folder = async (p: Person, name: string, more: object = {}) => String((await call(p, 'post', '/files/folders', { parentId: null, name, ...more }).expect(201)).body.id);
  const workspace = async (p: Person, name: string) => String((await call(p, 'post', '/workspaces', { name, kind: 'business' }).expect(201)).body.id);
  const clear = () => sql('DELETE FROM notifications');
  const mails = async () => {
    await m.server.app.get(MailService).settled();
    return mail.mails.splice(0).map((x) => x);
  };

  beforeAll(async () => {
    mail = await startMailServer({});
    m = await machine(['admin', 'tom', 'lena', 'mira', 'boss'], { allowedPrivateHosts: ['localhost'] });
    for (const n of ['tom', 'lena', 'mira', 'boss']) people[n] = await m.server.signIn(n);
    [tom, lena, mira] = [people['tom']!, people['lena']!, people['mira']!];
    await call(m.admin, 'put', '/admin/mail', { host: 'localhost', port: mail.port, encryption: 'tls', username: null, sender: 'cloud@example.com' }).expect(200);
    await sql(`UPDATE settings SET value = jsonb_set(value::jsonb, '{verified}', 'true')::text WHERE key = 'mail'`);
    await sql(`UPDATE users SET email = username || '@example.com'`);
    await mails();
    await clear();
  });
  afterAll(async () => {
    await m.close();
    await mail.close();
  });

  it('tell the person that something was shared with, and nobody else', async () => {
    const box = await folder(tom, 'Plans');
    const s = await share(tom, box, { userId: lena.id }, 'edit');
    await call(tom, 'post', '/shares', { kind: 'link', itemId: box, expiresAt: new Date(Date.now() + 86_400_000).toISOString() }).expect(201);
    expect(await list(lena)).toMatchObject({ unread: 1, items: [{ kind: 'share', by: 'tom', shareId: s.id, item: { id: box, name: 'Plans', kind: 'folder' }, rights: 'edit', through: null, read: false }] });
    for (const p of [tom, mira, m.admin]) expect(await list(p)).toEqual({ items: [], unread: 0 });
    expect(await mails()).toEqual([]); // Nobody has asked for mails

    const { id } = (await list(lena)).items[0]!;
    for (const [p, status] of [[tom, 404], [m.admin, 404]] as const) await call(p, 'delete', `/notifications/${id}`).expect(status);
    await call(tom, 'post', '/notifications/read', { ids: [id] }).expect(204);
    expect((await list(lena)).unread).toBe(1);
    await call(lena, 'post', '/notifications/read', { ids: [id] }).expect(204);
    expect(await list(lena)).toMatchObject({ unread: 0, items: [{ read: true }] });
    await call(lena, 'delete', `/notifications/${id}`).expect(204);
    expect((await list(lena)).items).toEqual([]);
    expect((await call(lena, 'get', '/shares?view=with-me').expect(200)).body.items).toHaveLength(1); // Only the notice is gone
    for (const body of [{}, { ids: 'all' }, { ids: ['x'] }, { until: 'now' }, { ids: [], until: new Date().toISOString() }]) await call(lena, 'post', '/notifications/read', body).expect(400);
  });

  it('show what is true now, and vanish with the access', async () => {
    await clear();
    const box = await folder(tom, 'Secret name');
    const inner = await folder(tom, 'inner', { parentId: box });
    const s = await share(tom, inner, { userId: lena.id });
    await call(tom, 'patch', `/files/${inner}`, { name: 'Harmless' }).expect(200);
    await call(tom, 'patch', `/shares/${s.id}`, { rights: 'edit' }).expect(200);
    expect(await short(lena)).toEqual(['tom: Harmless, edit']);
    await call(tom, 'delete', `/files/${box}`).expect(204); // The folder above
    expect(await list(lena)).toEqual({ items: [], unread: 0 });
    await call(tom, 'post', `/trash/${box}/restore`).expect(200);
    expect(await short(lena)).toHaveLength(1);
    await sql(`UPDATE shares SET expires_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [s.id]);
    expect(await list(lena)).toEqual({ items: [], unread: 0 });
    await sql('UPDATE shares SET expires_at = NULL');
    await call(tom, 'delete', `/shares/${s.id}`).expect(204);
    expect(await list(lena)).toEqual({ items: [], unread: 0 });
    expect((await sql('SELECT 1 FROM notifications')).rowCount).toBe(0);
  });

  it('about workspaces reach the members, as long as they are members', async () => {
    await clear();
    const team = await workspace(tom, 'Team');
    for (const username of ['lena', 'mira']) await call(tom, 'post', `/workspaces/${team}/members`, { username, role: 'member' }).expect(201);
    expect(await short(tom)).toEqual([]);
    expect(await short(lena)).toEqual(['tom: Team']);
    const other = await workspace(lena, 'Other');
    const file = await put(lena, 'report.txt', 'x', { spaceId: other });
    await call(lena, 'post', `/workspaces/${other}/members`, { username: 'mira', role: 'member' }).expect(201);
    await share(lena, file.id, { spaceId: team });
    expect((await list(tom)).items).toMatchObject([{ kind: 'share', by: 'lena', through: 'Team' }]);
    expect(await short(mira)).toEqual(['lena: Other', 'tom: Team']); // In "Other" herself, so nothing was shared with her
    expect(await short(lena)).toEqual(['tom: Team']);
    const own = await folder(lena, 'For the team');
    await share(lena, own, { spaceId: team });
    expect((await short(mira))[0]).toBe('lena: For the team, view');
    // Not in the team any more, so neither the workspace nor what was shared with it
    const third = await folder(tom, 'third');
    await share(tom, third, { userId: mira.id });
    await call(tom, 'delete', `/workspaces/${team}/members/${mira.id}`).expect(204);
    expect(await short(mira)).toEqual(['tom: third, view', 'lena: Other']);
    await call(tom, 'post', `/workspaces/${team}/members`, { username: 'mira', role: 'member' }).expect(201);
    expect(await short(mira)).toEqual(['tom: Team', 'tom: third, view', 'lena: For the team, view', 'lena: Other']); // New again, not twice, and with the access

    const orphan = await workspace(people['boss']!, 'Orphan');
    await call(m.admin, 'patch', `/admin/workspaces/${orphan}`, { owner: 'lena' }).expect(204);
    expect((await short(lena))[0]).toBe('admin: Orphan');
    await call(m.admin, 'post', '/admin/users', { username: 'leaver', displayName: 'Leaver', password: 'correct horse battery' }).expect(201);
    const { rows } = await sql(`SELECT id FROM users WHERE username = 'leaver'`);
    await call(m.admin, 'delete', `/admin/users/${rows[0].id}`, { files: 'give', to: 'lena' }).expect(204);
    expect((await short(lena))[0]).toBe('admin: Files of Leaver');
  });

  it('about the server are for administrators, one of each topic', async () => {
    await clear();
    await mails();
    const backups = m.server.app.get(BackupsService);
    await backups.tellAdministrators('create', 'Backup failed', 'The disk is full.');
    await backups.tellAdministrators('create', 'Backup failed', 'The same day.'); // Said already
    expect((await list(m.admin)).items).toMatchObject([{ kind: 'backup', title: 'Backup failed', text: 'The disk is full.', by: null }]);
    for (const p of [tom, people['boss']!]) expect(await short(p)).toEqual([]);
    expect((await mails()).map((x) => x.to)).toEqual(['admin@example.com']);
    await call(m.admin, 'post', '/notifications/read', { ids: [(await list(m.admin)).items[0]!.id] }).expect(204);
    await backups.tellAdministrators('create', 'Backup failed', 'Another day.', new Date(Date.now() + 2 * 86_400_000));
    expect(await list(m.admin)).toMatchObject({ unread: 1, items: [{ text: 'Another day.' }] });
    // The role counts when it is read
    await call(m.admin, 'patch', `/admin/users/${people['boss']!.id}`, { role: 'admin' }).expect(200);
    await backups.tellAdministrators('check', 'Damage', 'Found.');
    expect(await short(people['boss']!)).toEqual(['Damage']);
    await call(m.admin, 'patch', `/admin/users/${people['boss']!.id}`, { role: 'member' }).expect(200);
    expect(await list(people['boss']!)).toEqual({ items: [], unread: 0 });
    await mails();
  });

  it('come as each person wants them', async () => {
    await clear();
    const settings = async (p: Person) => (await call(p, 'get', '/notifications/settings').expect(200)).body as NotificationSettings;
    const save = (p: Person, kind: string, inApp: boolean, byMail: boolean) => call(p, 'put', '/notifications/settings', { kind, inApp, mail: byMail }).expect(200);
    expect(await settings(lena)).toEqual({ mailWorks: true, hasAddress: true, kinds: [{ kind: 'share', inApp: true, mail: false }, { kind: 'workspace', inApp: true, mail: false }, { kind: 'lock', inApp: true, mail: false }] });
    expect((await settings(m.admin)).kinds).toContainEqual({ kind: 'backup', inApp: true, mail: true });
    await call(lena, 'put', '/notifications/settings', { kind: 'share', inApp: false }).expect(200);
    await call(lena, 'put', '/notifications/settings', { kind: 'share', mail: true }).expect(200); // From another page
    await call(lena, 'put', '/notifications/settings', { kind: 'share' }).expect(400);
    expect((await settings(lena)).kinds[0]).toEqual({ kind: 'share', inApp: false, mail: true });
    expect((await settings(mira)).kinds[0]).toEqual({ kind: 'share', inApp: true, mail: false });
    await call(lena, 'put', '/notifications/settings', { kind: 'nonsense', inApp: true, mail: true }).expect(400);

    await Promise.all([1, 2, 3].map(async (n) => share(tom, await folder(tom, `Many ${n}`), { userId: lena.id })));
    expect(await short(lena)).toEqual([]);
    const sent = await mails();
    expect(sent.map((x) => x.to)).toEqual(['lena@example.com']); // Three at once, one mail
    expect(JSON.stringify(sent[0])).toContain('/shared');
    await save(mira, 'share', true, false); // Has chosen, but no mails
    await share(tom, await folder(tom, 'For Mira'), { userId: mira.id });
    expect(await mails()).toEqual([]);
    await sql(`UPDATE notification_settings SET mailed_at = NOW() - INTERVAL '16 minutes'`);
    await share(tom, await folder(tom, 'Later'), { userId: lena.id });
    expect(await mails()).toHaveLength(1);

    await sql(`UPDATE notification_settings SET mailed_at = NULL`);
    await sql(`UPDATE users SET email = NULL WHERE username = 'lena'`);
    await share(tom, await folder(tom, 'No address'), { userId: lena.id });
    expect(await mails()).toEqual([]);
    expect((await settings(lena)).hasAddress).toBe(false);
    await save(m.admin, 'backup', true, false);
    await m.server.app.get(BackupsService).tellAdministrators('repaired', 'Repaired', 'Files.');
    expect(await short(m.admin)).toContain('Repaired');
    expect(await mails()).toEqual([]);
  });

  it('asked for by an open page do not keep a session alive', async () => {
    const seen = async () => (await sql(`SELECT last_seen_at < NOW() - INTERVAL '1 hour' AS old, expires_at < NOW() + INTERVAL '2 days' AS ending FROM sessions WHERE user_id = $1`, [mira.id])).rows[0];
    await sql(`UPDATE sessions SET last_seen_at = NOW() - INTERVAL '6 days', expires_at = NOW() + INTERVAL '1 day' WHERE user_id = $1`, [mira.id]);
    await call(mira, 'get', '/notifications').set('X-Quiet', '1').expect(200);
    expect(await seen()).toEqual({ old: true, ending: true });
    await call(mira, 'get', '/notifications').expect(200);
    expect(await seen()).toEqual({ old: false, ending: false });
  });

  it('that are quiet are only this one question', async () => {
    await sql(`UPDATE sessions SET last_seen_at = NOW() - INTERVAL '1 hour' WHERE user_id = $1`, [mira.id]);
    await call(mira, 'get', '/files').set('X-Quiet', '1').expect(200);
    expect((await sql(`SELECT last_seen_at > NOW() - INTERVAL '1 minute' AS now FROM sessions WHERE user_id = $1`, [mira.id])).rows[0].now).toBe(true);
  });

  it('of one kind never push out another, and are all marked at once', async () => {
    await clear();
    await sql(`INSERT INTO notifications (user_id, kind, topic, title, text, created_at) VALUES ($1, 'backup', 'old', 'Backup failed', 'x', NOW() - INTERVAL '1 day')`, [m.admin.id]);
    const box = await folder(tom, 'Flood');
    await sql(
      `WITH made AS (INSERT INTO nodes (space_id, parent_id, name, name_key, kind, revision, modified_at)
         SELECT space_id, id, 'n' || i, 'n' || i, 'folder', revision, NOW() FROM nodes, generate_series(1, 250) i WHERE id = $1 RETURNING id),
       lent AS (INSERT INTO shares (node_id, kind, user_id, rights, created_by) SELECT id, 'person', $2, 'view', $3 FROM made RETURNING id)
       INSERT INTO notifications (user_id, kind, share_id) SELECT $2, 'share', id FROM lent`,
      [box, m.admin.id, tom.id]
    );
    const before = await list(m.admin);
    expect(before.items).toHaveLength(100);
    expect(before.unread).toBe(201);
    await new Promise((r) => setTimeout(r, 5));
    await share(tom, await folder(tom, 'Came since'), { userId: m.admin.id });
    await call(m.admin, 'post', '/notifications/read', { until: before.items[0]!.createdAt }).expect(204);
    const after = await list(m.admin);
    expect(after.unread).toBe(1);
    expect(after.items[0]).toMatchObject({ item: { name: 'Came since' }, read: false });
    await call(tom, 'delete', `/files/${box}`).expect(204);
    expect(await short(m.admin)).toEqual(['tom: Came since, view', 'Backup failed']);
  });

  it('by mail say only what holds, and carry no links of others', async () => {
    await mails();
    await sql(`UPDATE users SET email = 'lena@example.com' WHERE username = 'lena'`);
    for (const p of [lena, mira]) await call(p, 'put', '/notifications/settings', { kind: 'share', mail: true }).expect(200);
    const ready = () => sql('UPDATE notification_settings SET mailed_at = NULL');
    const team = await workspace(tom, 'Mail team');
    for (const username of ['lena', 'mira']) await call(tom, 'post', `/workspaces/${team}/members`, { username, role: 'member' }).expect(201);
    await mails();
    await ready();
    const service = m.server.app.get(MailService);
    const real = service.send.bind(service);
    let first = true;
    // While the first of two mails is on its way, the sharing ends
    const own = await folder(tom, 'Short time');
    let shareId = '';
    const spy = vi.spyOn(service, 'send').mockImplementation(async (...args) => {
      if (first) {
        first = false;
        while (!shareId) await new Promise((r) => setTimeout(r, 5));
        await call(tom, 'delete', `/shares/${shareId}`).expect(204);
      }
      return real(...args);
    });
    shareId = (await share(tom, own, { spaceId: team })).id;
    expect(await mails()).toHaveLength(1);
    // One that did not go out does not use up the quarter of an hour
    await ready();
    spy.mockRejectedValue(new Error('away'));
    await share(tom, await folder(tom, 'Mail away'), { userId: lena.id });
    expect(await mails()).toEqual([]);
    spy.mockRestore();
    await call(tom, 'patch', '/account', { displayName: 'Go to https://evil.example/login' }).expect(200);
    await share(tom, await folder(tom, 'www.evil.example'), { userId: lena.id });
    const [sent] = await mails();
    expect(JSON.stringify(sent)).toContain('Somebody shared something with you');
    expect(JSON.stringify(sent)).not.toContain('evil');
    await call(tom, 'patch', '/account', { displayName: 'tom' }).expect(200);
  });

  it('are deleted after 90 days', async () => {
    await clear();
    await share(tom, await folder(tom, 'Old news'), { userId: mira.id });
    await sql(`UPDATE notifications SET created_at = NOW() - INTERVAL '91 days'`);
    expect(await list(mira)).toEqual({ items: [], unread: 0 });
    await m.server.app.get(Lifecycle).tidy();
    expect((await sql('SELECT 1 FROM notifications')).rowCount).toBe(0);
  });

  it('stay as they are now after going back to a backup, without what is gone', async () => {
    await clear();
    const kept = await folder(tom, 'In the backup');
    await share(tom, kept, { userId: mira.id });
    await m.job(m.admin, 'post', '/admin/backups');
    const { id } = (await list(mira)).items[0]!;
    await call(mira, 'post', '/notifications/read', { ids: [id] }).expect(204);
    await share(tom, await folder(tom, 'Made since'), { userId: mira.id });
    expect(await list(mira)).toMatchObject({ unread: 1, items: [{ item: { name: 'Made since' } }, { item: { name: 'In the backup' } }] });
    expect((await m.job(m.admin, 'post', '/admin/restores', { name: await newest(m) })).state).toBe('done');
    const { serverName } = (await call(m.admin, 'get', '/admin/restores/copy').expect(200)).body;
    expect(await m.job(m.admin, 'post', '/admin/restores/copy/promote', { confirm: serverName })).toMatchObject({ state: 'done' });
    const again = await m.server.signIn('mira');
    expect(await list(again)).toMatchObject({ unread: 0, items: [{ item: { name: 'In the backup' }, read: true }] });
  });
});
