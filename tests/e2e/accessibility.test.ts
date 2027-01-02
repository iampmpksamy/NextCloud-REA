import fs from 'node:fs';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { AxeResults } from 'axe-core';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dovecot, ImapClient } from '../helpers/imap';
import { call, type Machine, machine, newest, put } from '../helpers/machine';
import { type MailServer, startMailServer } from '../helpers/mail-server';
import { startServices, type TestServices } from '../helpers/services';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { root, startWeb, type TestWeb } from '../helpers/web';

const AXE = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
/** What can be checked by a program. Whether it is good to use with a screen reader, only a person can say. */
const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** One second of a WAV file. All bytes are below 128, so it can be a text. */
const SOUND = `RIFF\x24\x20\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x40\x1f\0\0\x01\0\x08\0data\0\x20\0\0${'\x7f'.repeat(0x2000)}`;

/** Each page of the web app, and where it was looked at. */
const seen = new Set<string>();
const routes = [...fs.readFileSync(path.join(root, 'apps/web/src/app/app.routes.ts'), 'utf8').matchAll(/path: '([^']+)'(?!, pathMatch)/g)].map((m) => m[1]!).filter((p) => p !== '**');

describe('Every page follows the rules for accessibility that a program can check', () => {
  let m: Machine;
  let web: TestWeb;
  let services: TestServices;
  let smtp: MailServer;
  let browser: Browser;
  let page: Page;
  let tom: Person;
  const ids: Record<string, string> = {};
  const button = (name: string | RegExp, on = page) => on.getByRole('button', { name, exact: typeof name === 'string' });

  /** In light and dark. Names the rule, the element and why. */
  async function look(what: string, on = page): Promise<string[]> {
    const wrong: string[] = [];
    for (const colorScheme of ['light', 'dark'] as const) {
      await on.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await on.evaluate(AXE); // Not as a script in the page: its rules forbid that
      const { violations } = await on.evaluate((values) => (window as unknown as { axe: { run(o: object): Promise<AxeResults> } }).axe.run({ runOnly: { type: 'tag', values }, resultTypes: ['violations'] }), RULES);
      for (const v of violations) for (const n of v.nodes) wrong.push(`${what} (${colorScheme}) ${v.id}: ${n.target.join(' ')} ${n.html.slice(0, 160)} — ${(n.any[0] ?? n.all[0] ?? n.none[0])?.message ?? v.help}`);
    }
    await on.emulateMedia({ colorScheme: 'light' });
    return wrong;
  }
  const open = async (address: string, on = page) => {
    await on.goto(web.url + address);
    await on.locator('h1').first().waitFor({ state: 'attached' });
    await on.waitForLoadState('networkidle');
    expect(await on.getByText('Loading…', { exact: true }).count(), address).toBe(0);
  };
  /** `route` as it stands in app.routes.ts. */
  const visit = async (route: string, address = `/${route}`, on = page) => {
    await open(address, on);
    seen.add(route);
    return look(address.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, 'ID'), on);
  };
  /** One with a card on it */
  const board = async () => {
    await button('New board').click();
    await page.getByLabel('Name', { exact: true }).fill('Access road');
    await button('Create').click();
    await button('Add card to To do').click();
    await page.getByLabel('Title').fill('Order gate parts');
    await page.getByLabel('Label').fill('Site');
    await page.getByLabel('Due').fill('2026-01-08');
    await button('Add').click();
    await page.locator('.late').waitFor();
    return visit('boards/:id', new URL(page.url()).pathname);
  };
  /** A group with a message. Its route lies inside `talk`. */
  const talk = async () => {
    await button('New').click();
    for (const name of ['lena', 'tom']) {
      await page.getByLabel('Person').fill(name);
      await page.getByRole('list', { name: 'Found' }).getByRole('button', { name }).click();
    }
    await page.getByLabel('Name of the group').fill('Project team');
    const wrong = await look('talk, new');
    await button('Make group').click();
    await page.locator('textarea').fill('See https://example.org/plan');
    await page.locator('textarea').press('Enter');
    await page.getByRole('log').getByText('Sent', { exact: true }).waitFor();
    await button('People').click();
    wrong.push(...(await look('talk, people')));
    await button('Close').click();
    await button('Plan a meeting').click();
    await page.getByLabel('Title').fill('Drawing review');
    wrong.push(...(await look('talk, a meeting')));
    await button('Plan meeting').click();
    await page.getByRole('region', { name: 'Next meeting' }).waitFor();
    const room = new URL(page.url()).pathname;
    wrong.push(...(await visit(':id', room)));
    // Tom calls, and then it is the other way round
    const other = await newPage();
    await other.goto(web.url);
    await signIn(other, 'tom');
    await other.goto(web.url + room);
    await button('Call', other).click();
    await page.getByRole('dialog', { name: 'Incoming call' }).waitFor();
    wrong.push(...(await look('an incoming call')));
    await button('Answer').click();
    await button('Start video').click();
    await page.locator('.tile video').waitFor();
    seen.add('talk/:id/call');
    wrong.push(...(await look('talk/:id/call')));
    await page.getByRole('link', { name: 'Chat' }).click();
    await page.getByLabel('Your call').waitFor();
    wrong.push(...(await look('a call while another page is open')));
    await button('Leave').click();
    await other.context().close();
    return wrong;
  };
  const signIn = async (on: Page, username: string) => {
    await on.getByLabel('Username').fill(username);
    await on.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await on.getByRole('button', { name: 'Sign in', exact: true }).click();
    await on.getByRole('heading', { name: `Hello, ${username}` }).waitFor();
  };
  const newPage = async () => {
    const p = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    p.setDefaultTimeout(10_000);
    return p;
  };

  beforeAll(async () => {
    m = await machine(['admin', 'tom', 'lena']);
    const { server, admin } = m;
    tom = await server.signIn('tom');
    const lena = await server.signIn('lena');
    await server.app.listen(0, '127.0.0.1');
    const imap = dovecot();
    smtp = await startMailServer({ password: imap.password });
    services = await startServices(server, { certificates: [imap.certificate, smtp.certificate] });
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port, '127.0.0.1', 0, services.port);
    const username = `admin-${crypto.randomUUID()}`;
    const other = await ImapClient.open(username);
    for (const name of ['Sent', 'Drafts', 'Trash']) await other.say(`CREATE ${name}`);
    await other.add('INBOX', `From: Anna <anna@example.org>\r\nTo: admin@example.com, lena@example.com\r\nSubject: Plan\r\nDate: Fri, 1 Jan 2027 10:00:00 +0000\r\nContent-Type: text/html\r\n\r\n<p>Hello <a href="https://example.org">there</a></p><img src="https://example.org/a.png" alt="Logo">\r\n`);
    other.close();
    const box = { address: 'admin@example.com', name: 'Admin', username, password: imap.password, imap: { host: 'localhost', port: imap.port, security: 'tls' }, smtp: { host: 'localhost', port: smtp.port, security: 'tls' } };
    const session = await fetch(`${web.url}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: PASSWORD }) });
    const made = await fetch(`${web.url}/api/v1/mail/accounts`, { method: 'POST', headers: { Cookie: session.headers.getSetCookie()[0]!.split(';')[0]!, 'X-CSRF-Token': ((await session.json()) as { csrfToken: string }).csrfToken, 'Content-Type': 'application/json' }, body: JSON.stringify(box) });
    expect(made.status).toBe(201);
    // With the camera and the microphone that Chromium brings for tests, for the calls
    browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    // Something of everything, so that no list is empty
    const folder = async (p: Person, name: string, more: object = {}) => String((await call(p, 'post', '/files/folders', { parentId: null, name, ...more }).expect(201)).body.id);
    ids['team'] = String((await call(admin, 'post', '/workspaces', { name: 'Team', kind: 'business' }).expect(201)).body.id);
    for (const username of ['tom', 'lena']) await call(admin, 'post', `/workspaces/${ids['team']}/members`, { username, role: 'member' }).expect(201);
    ids['plans'] = await folder(admin, 'Plans', { spaceId: ids['team'] });
    await put(admin, 'agenda.txt', 'one, two', { parentId: ids['plans'] });
    ids['box'] = await folder(admin, 'Box');
    await put(admin, 'plan.txt', 'one', { parentId: ids['box'] });
    ids['two'] = (await put(admin, 'plan (conflicted copy laptop 2026-12-28 101500).txt', 'two', { parentId: ids['box'] })).id;
    const file = await put(admin, 'letter.txt', 'dear all', { parentId: ids['box'] });
    await put(admin, 'letter.txt', 'dear all, again', { parentId: ids['box'], replaces: file.versionId });
    ids['file'] = file.id;
    ids['lent'] = await folder(tom, 'From Tom');
    await put(tom, 'inside.txt', 'x', { parentId: ids['lent'] });
    await call(tom, 'post', '/shares', { kind: 'person', itemId: ids['lent'], userId: admin.id, rights: 'edit' }).expect(201);
    await call(admin, 'post', '/shares', { kind: 'person', itemId: ids['box'], userId: lena.id, rights: 'view' }).expect(201);
    ids['link'] = String((await call(admin, 'post', '/shares', { kind: 'link', itemId: ids['box'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() }).expect(201)).body.token);
    ids['locked'] = String((await call(admin, 'post', '/shares', { kind: 'link', itemId: file.id, password: 'long enough', expiresAt: new Date(Date.now() + 86_400_000).toISOString() }).expect(201)).body.token);
    await call(admin, 'put', `/files/${ids['box']}/favourite`).expect(204);
    const tag = String((await call(admin, 'post', '/tags', { name: 'Invoice' }).expect(201)).body.id);
    await call(admin, 'post', '/tags/assign', { ids: [ids['box'], file.id], add: [tag] }).expect(204);
    for (const [p, more] of [[admin, {}], [admin, { spaceId: ids['team'] }]] as const) await call(p, 'delete', `/files/${(await put(p, 'thrown away.txt', 'x', more)).id}`).expect(204);
    ids['tom'] = tom.id;
    const first = async (url: string) => String((await call(admin, 'get', url).expect(200)).body.items[0].id);
    const [calendar, book] = [await first('/calendars'), await first('/address-books')];
    const day = new Date().toISOString().slice(0, 10);
    await call(admin, 'post', '/events', { calendarId: calendar, title: 'Site visit', start: `${day}T10:00`, end: `${day}T11:30`, allDay: false, timeZone: 'UTC' }).expect(201);
    for (const more of [{ priority: 'high', due: day }, {}]) await call(admin, 'post', '/tasks', { calendarId: calendar, title: 'Call Lena', timeZone: 'UTC', ...more }).expect(201);
    ids['contact'] = String((await call(admin, 'post', '/contacts', { bookId: book, given: 'Lena', family: 'Sato', job: 'Architect', emails: [{ key: null, kind: 'work', value: 'lena@example.org' }] }).expect(201)).body.id);
    const notes = await folder(admin, 'Notes');
    ids['note'] = (await put(admin, 'Kick-off.md', '# Decisions\n\nThe **survey** and `code`, [link](https://example.org)\n\n> said\n\n- [x] Done\n- [ ] Open\n\n```\ncode\n```', { parentId: notes })).id;
    await put(admin, 'photo.jpg', 'no picture', { parentId: ids['box'] });
    ids['song'] = (await put(admin, 'song.wav', SOUND, { parentId: ids['box'] })).id;
    await put(admin, 'tour.webm', 'no video', { parentId: ids['box'] });
    await m.job(admin, 'post', '/admin/backups');
    await m.job(admin, 'post', '/admin/restores', { name: await newest(m) });
    page = await newPage();
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await services?.close();
    await smtp?.close();
    await m?.close();
  });

  it('before the sign-in, and for guests', async () => {
    const wrong = [
      ...(await visit('sign-in')),
      ...(await visit('sign-in/forgotten')),
      ...(await visit('sign-in/new-password', '/sign-in/new-password?token=x')),
      ...(await visit('s/:token', `/s/${ids['link']}`)),
      ...(await visit('s/:token', `/s/${ids['locked']}`)),
      ...(await visit('s/:token', '/s/does-not-exist'))
    ];
    expect(wrong).toEqual([]);
  });

  it('on a new server', async () => {
    const fresh: TestServer = await startServer();
    await fresh.app.listen(0, '127.0.0.1');
    const other = await startWeb((fresh.app.getHttpServer().address() as AddressInfo).port);
    const p = await newPage();
    try {
      const wrong: string[] = [];
      for (const route of ['setup', 'setup/restore']) {
        await p.goto(`${other.url}/${route}`);
        await p.locator('h1').waitFor();
        await p.waitForLoadState('networkidle');
        seen.add(route);
        wrong.push(...(await look(`/${route}`, p)));
      }
      expect(wrong).toEqual([]);
    } finally {
      await p.context().close();
      await other.close();
      await fresh.close();
    }
  });

  it('for everybody who is signed in', async () => {
    await page.goto(`${web.url}/sign-in`);
    await signIn(page, 'admin');
    const wrong = [
      ...(await visit('home')),
      ...(await visit('files')),
      ...(await visit('files/:folder', `/files/${ids['box']}`)),
      ...(await visit('files/conflicts')),
      ...(await visit('files/conflicts/:id', `/files/conflicts/${ids['two']}`)),
      // Without an office server, so what it says then; an open document is looked at in office.test.ts
      ...(await visit('office/:id', `/office/${ids['file']}`)),
      ...(await visit('shared')),
      ...(await visit('shared', '/shared?view=by-me')),
      ...(await visit('shared', '/shared?view=links')),
      ...(await visit('shared/:folder', `/shared/${ids['lent']}`)),
      ...(await visit('item/:id', '/item/00000000-0000-4000-8000-000000000000')),
      ...(await visit('favourites')),
      ...(await visit('search', '/search?q=letter')),
      ...(await visit('trash')),
      ...(await visit('activity')),
      ...(await visit('photos')),
      ...(await visit('media')),
      ...(await visit('media/:id', `/media/${ids['song']}`)),
      ...(await visit('calendar')),
      ...(await visit('calendar', '/calendar?view=month')),
      ...(await visit('contacts')),
      ...(await visit('contacts', `/contacts?id=${ids['contact']}`)),
      ...(await visit('mail')),
      ...(await visit('new', '/mail/new')),
      ...(await visit('notes')),
      ...(await visit('notes', `/notes?id=${ids['note']}`)),
      ...(await visit('tasks')),
      ...(await visit('boards')),
      ...(await board()),
      ...(await visit('talk')),
      ...(await talk()),
      ...(await visit('w/:space/files', `/w/${ids['team']}/files`)),
      ...(await visit('w/:space/files/:folder', `/w/${ids['team']}/files/${ids['plans']}`)),
      ...(await visit('w/:space/trash', `/w/${ids['team']}/trash`)),
      ...(await visit('add-account')),
      ...(await visit('diagnostics')),
      ...(await visit('link'))
    ];
    expect(wrong).toEqual([]);
  }, 60_000);

  it('in the settings', async () => {
    const wrong: string[] = [];
    for (const route of routes.filter((r) => r.startsWith('settings/'))) wrong.push(...(await visit(route, `/${route.replace(':id', ids['team']!)}`)));
    expect(wrong).toEqual([]);
  }, 60_000);

  it('in the administration', async () => {
    const wrong: string[] = [];
    for (const route of routes.filter((r) => r.startsWith('admin/'))) {
      wrong.push(...(await visit(route, `/${route.replace('restores/:id', 'restores/copy').replace(':id', ids['tom']!)}`)));
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it('in boxes, menus and other states', async () => {
    const wrong: string[] = [];
    const escape = () => page.keyboard.press('Escape');
    const step = async (what: string, go: () => Promise<unknown>, back: () => Promise<unknown> = escape) => {
      await go();
      await page.waitForLoadState('networkidle');
      wrong.push(...(await look(what)));
      await back();
      if (back === escape) await expect.poll(() => page.locator('dialog[open]').count(), { message: `${what}: Escape closes it` }).toBe(0);
    };
    await open('/mail');
    await step('a mail', async () => {
      await page.getByRole('list', { name: 'Mails' }).getByRole('link').click();
      await page.getByRole('link', { name: 'Reply to all' }).waitFor();
    }, async () => undefined);
    await step('answer', async () => {
      await page.getByRole('link', { name: 'Reply', exact: true }).click();
      await button('Attach from files').click();
    }, async () => {
      await button('Cancel').click();
      await button('Close').click();
    });
    await open('/settings/mail');
    await step('change a mailbox', () => button('Change admin@example.com').click(), () => button('Cancel').click());
    await open('/calendar');
    await step('new event', () => button('New event').click());
    await open('/tasks');
    await step('new task', () => button('Add task').click());
    await open(`/contacts?id=${ids['contact']}`);
    await step('edit contact', () => button('Edit').click(), () => button('Cancel').click());
    await open(`/notes?id=${ids['note']}`);
    await step('write a note', () => button('Write').click(), async () => undefined);
    await open(`/files/${ids['box']}`);
    await step('account menu', () => button(/^Account menu/).click());
    await step('notifications', () => button(/^Notifications/).click());
    await step('new folder', () => button('New folder').click());
    await step('details', () => button('Details of letter.txt').click(), () => page.getByRole('tab', { name: 'Versions' }).click());
    await step('versions', () => page.getByText('Current', { exact: true }).waitFor(), () => button('Close details').click());
    await step('share', () => button('Share letter.txt').click());
    await step('move', () => button('Move letter.txt').click());
    await step('selected', () => page.getByRole('checkbox', { name: 'Select letter.txt' }).check(), async () => undefined);
    await step('tags', () => button('Tags').click());
    await step('viewer', () => page.getByRole('link', { name: 'letter.txt', exact: true }).click());
    await step('grid', () => button('Grid').click(), () => button('List').click());
    await step('taken name', async () => {
      await page.getByLabel('Choose files to upload').setInputFiles([{ name: 'letter.txt', mimeType: 'text/plain', buffer: Buffer.from('other') }, { name: 'fine.txt', mimeType: 'text/plain', buffer: Buffer.from('fine') }]);
      await page.getByRole('dialog', { name: 'This name is already used' }).waitFor();
    }, () => button('Skip').click());
    await step('uploads', () => page.getByText('Uploaded', { exact: true }).waitFor(), () => button('Clear').click());
    await open('/files');
    await step('empty trash', async () => {
      await open('/trash');
      await button('Empty trash').click();
    });
    await step('manage tags', async () => {
      await open('/favourites');
      await button('Manage tags').click();
    });
    await step('error', async () => {
      web.fail(/^\/api\/v1\/(recent|files|trash)/);
      await open('/home');
      await page.getByText('Your files could not be loaded.').waitFor();
    }, async () => web.release());
    await page.setViewportSize({ width: 390, height: 844 });
    for (const address of ['/home', `/files/${ids['box']}`, '/settings/devices', '/admin/people']) {
      await open(address);
      wrong.push(...(await look(`${address.replace(ids['box']!, 'ID')} on a phone`)));
    }
    await step('menu on a phone', () => button('Toggle navigation menu').click());
    expect(wrong).toEqual([]);
  }, 90_000);

  it('and none of them was forgotten', () => {
    expect(routes.length).toBeGreaterThan(38);
    expect(routes.filter((r) => !seen.has(r))).toEqual([]);
  });
});
