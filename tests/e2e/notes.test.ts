import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FileItem, NoteItem } from '@dainas/shared-types';
import { call, put, text } from '../helpers/machine';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

describe('Notes in the browser', () => {
  let server: TestServer;
  let web: TestWeb;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let tom: Person;
  let lena: Person;
  const problems: string[] = [];
  const shot = async (name: string, on = page) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await on.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string, on = page) => on.getByRole('button', { name, exact: true });
  const list = (on = page) => on.getByRole('list', { name: 'Notes' }).getByRole('link');
  const area = (on = page) => on.getByLabel('Text of the note');
  const notes = async (p = tom) => (await call(p, 'get', '/notes').expect(200)).body.items as NoteItem[];
  const noteOf = async (name: string) => (await notes()).find((n) => n.name === name)!;
  const signIn = async (who: string, url: string) => {
    const c = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-GB' });
    const p = await c.newPage();
    p.setDefaultTimeout(8000);
    p.on('console', (m) => void (/Content Security Policy/i.test(m.text()) && problems.push(m.text())));
    p.on('pageerror', (e) => problems.push(e.message));
    await p.goto(`${web.url}${url}`);
    await p.getByLabel('Username').fill(who);
    await p.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    return p;
  };

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
    [tom, lena] = [await server.signIn('tom'), await server.signIn('lena')];
    page = await signIn('tom', '/notes');
    context = page.context();
  });
  afterEach(() => web.release());
  afterAll(async () => {
    await browser.close();
    await web.close();
    await server.close();
    expect(problems).toEqual([]);
  });

  it('makes the folder with the first note, and stores what is written as a file', async () => {
    await page.getByText('No notes yet.').waitFor();
    await button('New note').click();
    await page.getByLabel('Title', { exact: true }).fill('Kick-off notes');
    await page.getByLabel('Title', { exact: true }).press('Enter');
    await expect.poll(() => area().evaluate((a) => a === document.activeElement)).toBe(true);
    await page.keyboard.type('# Decisions\n\nThe **survey** comes first. See https://example.org/plan.\n\n## To do\n\n- [ ] Send the address\nConfirm the width\n\nThen [evil](javascript:alert(1)) <b>html</b>');
    await page.getByText('Not saved yet').waitFor();
    await page.keyboard.press('Control+s');
    await page.getByText(/^Saved \d/).waitFor();
    const n = await noteOf('Kick-off notes.md');
    expect(n.folders.map((f) => f.name)).toEqual(['Notes']);
    expect(await text(tom, n.id)).toBe('# Decisions\n\nThe **survey** comes first. See https://example.org/plan.\n\n## To do\n\n- [ ] Send the address\n- [ ] Confirm the width\n\nThen [evil](javascript:alert(1)) <b>html</b>');
  });

  it('shows it well, without running anything in it, and ticks', async () => {
    await button('Read').click();
    await page.getByRole('heading', { name: 'Decisions' }).waitFor();
    expect(await page.locator('article a').evaluateAll((all) => all.map((a) => a.getAttribute('href')))).toEqual(['https://example.org/plan']);
    await page.getByText('<b>html</b>').waitFor();
    await page.getByLabel('Send the address').check();
    await shot('notes');
    await expect.poll(async () => (await text(tom, (await noteOf('Kick-off notes.md')).id)).includes('- [x] Send the address'), { timeout: 9000 }).toBe(true);
  });

  it('formats with buttons and keys, and can undo it', async () => {
    await button('Write').click();
    await area().fill('one\ntwo');
    await page.keyboard.press('Control+a');
    await button('Checklist').click();
    expect(await area().inputValue()).toBe('- [ ] one\n- [ ] two');
    await page.keyboard.press('Control+a');
    await button('Checklist').click();
    expect(await area().inputValue()).toBe('one\ntwo');
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+b');
    expect(await area().inputValue()).toBe('**one\ntwo**');
    await page.keyboard.press('Control+b');
    expect(await area().inputValue()).toBe('one\ntwo');
    await page.keyboard.press('Control+z');
    expect(await area().inputValue()).toBe('**one\ntwo**');
    await shot('note-write');
  });

  it('keeps both when it was changed somewhere else', async () => {
    await area().fill('mine');
    await page.keyboard.press('Control+s');
    await page.getByText(/^Saved \d/).waitFor();
    const n = await noteOf('Kick-off notes.md');
    await put(tom, n.name, 'theirs', { parentId: n.parentId, fileId: n.id, replaces: n.versionId });
    await area().fill('mine again');
    await page.keyboard.press('Control+s');
    await page.getByText('This note was changed somewhere else at the same time.').waitFor();
    expect(await area().inputValue()).toBe('mine again');
    const all = await notes();
    const copy = all.find((x) => x.name.includes('conflicted copy this browser'))!;
    expect(await text(tom, n.id)).toBe('theirs');
    expect(await text(tom, copy.id)).toBe('mine again');
    await expect.poll(() => new URL(page.url()).searchParams.get('id')).toBe(copy.id);
    // It goes on in the same place
    await area().press('End');
    await page.keyboard.type('!');
    await page.keyboard.press('Control+s');
    await expect.poll(() => text(tom, copy.id)).toBe('mine again!');
    await page.getByRole('link', { name: 'Compare' }).click();
    await page.getByRole('heading', { name: 'Choose a version' }).waitFor();
    await call(tom, 'delete', `/files/${copy.id}`).expect(204);
  });

  it('loses nothing without a connection, also when the page is closed', async () => {
    await page.goto(`${web.url}/notes`);
    await list().filter({ hasText: 'Kick-off' }).click();
    await button('Write').click();
    await context.setOffline(true);
    await area().fill('written in a tunnel');
    await page.keyboard.press('Control+s');
    await page.getByText('Not stored on the server yet.').waitFor({ timeout: 20_000 });
    await page.close();
    await context.setOffline(false);
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(`${web.url}/notes`);
    await expect.poll(async () => text(tom, (await noteOf('Kick-off notes.md')).id)).toBe('written in a tunnel');
    expect(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('6dainas.note')))).toEqual([]);
  });

  /** Written, not stored, and the page is gone. */
  const leftBehind = async (p: Page, id: string, text: string) => {
    await p.goto(`${web.url}/notes?id=${id}`);
    await button('Write', p).click();
    web.fail(/uploads/, 503);
    await area(p).fill(text);
    await p.goto('about:blank');
    web.release();
  };
  const fileIn = async (name: string, content: string) => put(tom, name, content, { parentId: (await notes())[0]!.parentId });
  const keys = (p: Page) => p.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('6dainas.note')));

  it('offers the text whose note is gone, or can only be read now', async () => {
    const n = await fileIn('Gone.md', 'start');
    await leftBehind(page, n.id, 'an hour of work');
    await call(tom, 'delete', `/files/${n.id}`).expect(204);
    await page.goto(`${web.url}/notes`);
    await page.getByText('an hour of work').waitFor();
    await shot('note-lost');
    await button('Keep as a new note').click();
    await expect.poll(async () => { const again = await noteOf('Gone.md'); return again && text(tom, again.id); }).toBe('an hour of work');
    await expect.poll(() => keys(page)).toEqual([]);

    const s = await fileIn('Shared.md', 'start');
    const share = (await call(tom, 'post', '/shares', { kind: 'person', itemId: s.id, userId: lena.id, rights: 'edit' }).expect(201)).body;
    const hers = await signIn('lena', `/notes?id=${s.id}`);
    await button('Write', hers).waitFor();
    await leftBehind(hers, s.id, 'written by Lena');
    await call(tom, 'patch', `/shares/${share.id}`, { rights: 'view' }).expect(200);
    await hers.goto(`${web.url}/notes?id=${s.id}`);
    await hers.getByText('written by Lena').waitFor();
    await button('Discard', hers).click();
    await expect.poll(() => keys(hers)).toEqual([]);
    expect(await text(tom, s.id)).toBe('start');
    await hers.context().close();
  });

  it('keeps both when two tabs have written', async () => {
    const n = await fileIn('Tabs.md', 'start');
    const other = await context.newPage();
    for (const p of [page, other]) {
      await p.goto(`${web.url}/notes?id=${n.id}`);
      await button('Write', p).click();
    }
    web.fail(/uploads/, 503);
    await area().fill('long text of the first tab');
    await area(other).fill('second');
    await expect.poll(async () => (await keys(page)).length).toBe(2);
    await page.goto('about:blank');
    await other.close();
    web.release();
    await page.goto(`${web.url}/notes`);
    const both = async () => Promise.all((await notes()).filter((x) => x.name.startsWith('Tabs')).map((x) => text(tom, x.id)));
    await expect.poll(async () => (await both()).sort(), { timeout: 8000 }).toEqual(['long text of the first tab', 'second']);
    await expect.poll(() => keys(page)).toEqual([]);
  });

  it('sends what is left when the list can be loaded again, and shows a note again', async () => {
    const n = await fileIn('Later.md', 'start');
    await leftBehind(page, n.id, 'written before');
    web.fail(/\/notes$/, 503);
    await page.goto(`${web.url}/notes`);
    await button('Try again').waitFor({ timeout: 20_000 });
    web.release();
    await button('Try again').click();
    await expect.poll(() => text(tom, n.id)).toBe('written before');

    await list().filter({ hasText: 'Later' }).click();
    await button('Write').click();
    web.fail(/files\//, 503);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(500);
    expect(await area().inputValue()).toBe('written before');
    web.release();
  });

  it('says so when this browser has no room to keep the text', async () => {
    const p = await signIn('tom', `/notes?id=${(await noteOf('Later.md')).id}`);
    await button('Write', p).click();
    await p.evaluate(() => (Storage.prototype.setItem = () => { throw new Error('full'); }));
    await p.context().setOffline(true);
    await area(p).fill('nobody keeps this');
    await p.keyboard.press('Control+s');
    await p.getByText('leave this page open until it is stored').waitFor();
    await p.context().setOffline(false);
    await p.keyboard.press('Control+s');
    await p.getByText(/^Saved \d/).waitFor();
    await p.context().close();
  });

  it('takes along what is typed while it is kept as a new note', async () => {
    const n = await fileIn('Trash me.md', 'start');
    await page.goto(`${web.url}/notes?id=${n.id}`);
    await button('Write').click();
    await call(tom, 'delete', `/files/${n.id}`).expect(204);
    await area().fill('one');
    await page.keyboard.press('Control+s');
    await button('Keep as a new note').waitFor();
    web.slow(/complete/, 800);
    await button('Keep as a new note').click();
    await area().press('End');
    await page.keyboard.type(' two three');
    await expect.poll(async () => { const x = await noteOf('Trash me.md'); return x && text(tom, x.id); }, { timeout: 15_000 }).toBe('one two three');
    web.release();
  });

  it('warns before somebody signs out with a text that is not stored', async () => {
    const p = await signIn('tom', `/notes?id=${(await noteOf('Later.md')).id}`);
    await button('Write', p).click();
    web.fail(/uploads/, 503);
    await area(p).fill('not stored');
    await p.locator('header button').last().click();
    await button('Sign out of this browser', p).click();
    await p.getByText('A note is not stored on the server yet.').waitFor();
    await shot('note-signout', p);
    web.release();
    // Now it can be stored, and that happens first
    await button('Sign out anyway', p).click();
    await p.getByLabel('Username').waitFor();
    expect(await text(tom, (await noteOf('Later.md')).id)).toBe('not stored');
    expect(await keys(p)).toEqual([]);
    await p.context().close();
  });

  it('keeps the line ends of other programs, and does not touch what is no text', async () => {
    const parentId = (await noteOf('Kick-off notes.md')).parentId;
    const windows = (await put(tom, 'Windows.md', '\uFEFFone\r\ntwo', { parentId })).id;
    await call(tom, 'post', '/uploads', { parentId, name: 'Broken.md', size: 1 }).expect(201).then(async (r) => {
      await tom.agent.put(`/api/v1/uploads/${r.body.id}?offset=0`).set('X-CSRF-Token', tom.csrf).set('Content-Type', 'application/octet-stream').send(Buffer.from([0xff])).expect(200);
      await call(tom, 'post', `/uploads/${r.body.id}/complete`, { sha256: 'a8100ae6aa1940d0b663bb31cd466142ebbdbd5187131b92d93818987832eb89' }).expect(200);
    });
    await page.goto(`${web.url}/notes?id=${windows}`);
    await button('Write').click();
    await area().press('Control+End');
    await page.keyboard.type('\nthree');
    await page.keyboard.press('Control+s');
    await expect.poll(() => text(tom, windows)).toBe('\uFEFFone\r\ntwo\r\nthree');
    await list().filter({ hasText: 'Broken' }).click();
    await page.getByText('it is no plain text').waitFor();
  });

  it('a shared note can be read, or written, as it was given', async () => {
    const n = await noteOf('Windows.md');
    await call(tom, 'post', '/shares', { kind: 'person', itemId: n.id, userId: lena.id, rights: 'view' }).expect(201);
    const hers = await signIn('lena', `/notes?id=${n.id}`);
    await hers.getByText('You can only read this note').waitFor();
    expect(await button('Write', hers).count()).toBe(0);
    expect(await button('Share', hers).count()).toBe(0);
    const [share] = (await call(tom, 'get', `/shares?item=${n.id}`).expect(200)).body.items;
    await call(tom, 'patch', `/shares/${share.id}`, { rights: 'edit' }).expect(200);
    await hers.reload();
    await button('Write', hers).click();
    await area(hers).fill('from lena');
    // At the same time: she may not write beside it, so hers goes to her own notes
    await put(tom, n.name, 'from tom', { parentId: n.parentId, fileId: n.id, replaces: (await call(tom, 'get', `/files/${n.id}`)).body.versionId });
    await hers.keyboard.press('Control+s');
    await hers.getByText('This note was changed somewhere else at the same time.').waitFor();
    expect(await text(tom, n.id)).toBe('from tom');
    const own = (await notes(lena)).find((x) => x.space)!;
    expect([(await text(lena, own.id)).replace('\uFEFF', ''), own.folders[0]!.name]).toEqual(['from lena', 'Notes']);
    await hers.context().close();
  });

  it('marks, renames and deletes', async () => {
    await page.goto(`${web.url}/notes?id=${(await noteOf('Kick-off notes.md')).id}`);
    await button('Favourite').click();
    await expect.poll(() => list().first().textContent()).toContain('Kick-off');
    await page.getByLabel('Title', { exact: true }).fill('Windows');
    await page.getByLabel('Title', { exact: true }).blur();
    await page.getByRole('alert').filter({ hasText: 'already' }).waitFor();
    // It can be put right where it stands
    expect(await page.getByLabel('Title', { exact: true }).inputValue()).toBe('Windows');
    await button('Delete').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click();
    await page.getByText('Choose a note from the list.').waitFor();
    expect(((await call(tom, 'get', '/trash').expect(200)).body.items as FileItem[]).map((i) => i.name)).toContain('Kick-off notes.md');
  });

  it('fits on a phone', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await list().filter({ hasText: 'Windows' }).click();
    await page.getByLabel('Title', { exact: true }).waitFor();
    await shot('note-phone');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('link', { name: 'All notes' }).click();
    await page.getByRole('heading', { name: 'Notes', exact: true }).waitFor();
  });
});
