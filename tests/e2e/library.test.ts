import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FileItem } from '@dainas/shared-types';
import { call, sha } from '../helpers/machine';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

/** Four seconds of blue, 32 x 18 points, VP8. Made with ffmpeg. */
const VIDEO = Buffer.from('GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAKeEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggEeTbuMU6uEHFO7a1OsggKI7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjAuMTYuMTAxV0GNTGF2ZjYwLjE2LjEwMUSJiECvQAAAAAAAFlSua8GuAQAAAAAAADjXgQFzxYgg1OPi4K5ii5yBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhB3NZQDgibCBILqBEpqBAhJUw2f8c3OgY8CAZ8iaRaOHRU5DT0RFUkSHjUxhdmY2MC4xNi4xMDFzc9ZjwItjxYgg1OPi4K5ii2fIoUWjh0VOQ09ERVJEh5RMYXZjNjAuMzEuMTAyIGxpYnZweGfIoUWjiERVUkFUSU9ORIeTMDA6MDA6MDQuMDAwMDAwMDAwAB9DtnVA4+eBAKO9gQAAgNACAJ0BKiAAEgAARwiFhYiFhIgCAgJ1qgP4AgghCD0A/v9NEv/8WFfxYV/FhX/xYV/8/M7txfzmAKOVgQH0ALEBAAEQEAAYABhYL/QACHAAo5WBA+gAsQEAARAQABgAGFgv9AAIcACjlYEF3ACxAQABEBAAGAAYWC/0AAhwAKOVgQfQALEBAAEQEAAYABhYL/QACHAAo5WBCcQAsQEAARAQABgAGFgv9AAIcACjlYELuACxAQABEBAAGAAYWC/0AAhwAKOVgQ2sALEBAAEQEBRgAGFgv9AAIcAAHFO7a5G7j7OBALeK94EB8YIBn/CBAw==', 'base64');
const PICTURE = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
/** Silence, one channel, 8000 times a second. */
function wav(seconds: number): Buffer {
  const head = Buffer.alloc(44);
  const size = 8000 * seconds;
  head.write('RIFF', 0); head.writeUInt32LE(36 + size, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8000, 24); head.writeUInt32LE(8000, 28); head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34); head.write('data', 36); head.writeUInt32LE(size, 40);
  return Buffer.concat([head, Buffer.alloc(size, 128)]);
}

describe('Photos, media and activity in the browser', () => {
  let server: TestServer;
  let web: TestWeb;
  let browser: Browser;
  let page: Page;
  let tom: Person;
  let lena: Person;
  let team: string;
  const problems: string[] = [];
  const shot = async (name: string, on = page) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await on.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string | RegExp, on = page) => on.getByRole('button', { name, exact: typeof name === 'string' });
  const put = async (p: Person, name: string, data: Buffer, more: object = {}): Promise<FileItem> => {
    const { id } = (await call(p, 'post', '/uploads', { parentId: null, name, size: data.length, ...more }).expect(201)).body;
    await p.agent.put(`/api/v1/uploads/${id}?offset=0`).set('X-CSRF-Token', p.csrf).set('Content-Type', 'application/octet-stream').send(data).expect(200);
    return (await call(p, 'post', `/uploads/${id}/complete`, { sha256: sha(data) }).expect(200)).body;
  };
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label')?.replace(/,.*/, ''));
  const time = () => page.evaluate(() => document.querySelector<HTMLMediaElement>('video, audio')!.currentTime);

  beforeAll(async () => {
    server = await startServer({ people: ['admin', 'tom', 'lena'] });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port);
    browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
    [tom, lena] = [await server.signIn('tom'), await server.signIn('lena')];
    team = (await call(tom, 'post', '/workspaces', { name: 'Project', kind: 'business' }).expect(201)).body.id;
    await call(tom, 'post', `/workspaces/${team}/members`, { username: 'lena', role: 'member' }).expect(201);
    const day = (n: number) => new Date(new Date().setHours(12, 0, 0, 0) - n * 86_400_000).toISOString();
    for (let i = 0; i < 30; i += 1) await put(tom, `p${String(i).padStart(2, '0')}.png`, PICTURE, { modifiedAt: day(i < 20 ? 1 : 400) });
    await put(lena, 'team.png', PICTURE, { spaceId: team, modifiedAt: day(2) });
    page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'en-GB' })).newPage();
    page.setDefaultTimeout(8000);
    page.on('console', (m) => void (/Content Security Policy/i.test(m.text()) && problems.push(m.text())));
    page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(`${web.url}/photos`);
    await page.getByLabel('Username').fill('tom');
    await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await button('Sign in').click();
  });
  afterAll(async () => {
    await browser.close();
    await web.close();
    await server.close();
    expect(problems).toEqual([]);
  });

  it('shows photos by day', async () => {
    await page.getByRole('heading', { name: 'Yesterday' }).waitFor();
    expect(await page.getByRole('list', { name: 'Yesterday' }).getByRole('button').count()).toBe(20);
    expect(await page.getByRole('heading', { level: 2 }).count()).toBe(3);
    await shot('photos');
    await page.getByLabel('Show photos of').selectOption('Project');
    await expect.poll(() => page.locator('[data-photo]').count()).toBe(1);
    await page.getByLabel('Show photos of').selectOption('My files');
    await expect.poll(() => page.locator('[data-photo]').count()).toBe(30);
  });

  it('is one stop for the Tab key, and the arrows go through it', async () => {
    expect(await page.locator('[data-photo][tabindex="0"]').count()).toBe(1);
    await page.locator('[data-photo]').first().focus();
    const first = await focused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowLeft');
    expect(await focused()).toBe(first);
    await page.keyboard.press('ArrowUp');
    expect(await focused()).toBe(first);
    await page.keyboard.press('End');
    const last = await focused();
    expect(last).not.toBe(first);
    await page.keyboard.press('Enter');
    await page.getByRole('dialog').getByText('30 of 30').waitFor();
    await page.keyboard.press('ArrowLeft');
    await page.getByRole('dialog').getByText('29 of 30').waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(focused).not.toBe(last);
    expect(await page.locator('[data-photo][tabindex="0"]').count()).toBe(1);
  });

  it('puts new ones into a folder, and shows them', async () => {
    await page.getByLabel('Choose photos to upload').setInputFiles({ name: 'new.webm', mimeType: 'video/webm', buffer: VIDEO });
    await button(/^Video new\.webm/).waitFor();
    const { items } = (await call(tom, 'get', '/files').expect(200)).body as { items: FileItem[] };
    expect(items.find((i) => i.kind === 'folder')!.name).toBe('Photos');
  });

  it('stays where it is while new ones come', async () => {
    const p = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })).newPage();
    p.setDefaultTimeout(8000);
    const PART = 200;
    const old = (n: number) => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, versionId: 'v', kind: 'file', name: `m${n}.png`, size: 10, mimeType: 'image/png', parentId: null, folders: [], space: null, by: 'x', modifiedAt: '2026-01-01T00:00:00Z', at: new Date(Date.UTC(2026, 0, 1) - n * 1_800_000).toISOString() });
    await p.route('**/photos/timeline**', async (r) => {
      const at = Number(new URL(r.request().url()).searchParams.get('after') ?? 0);
      const mine = at ? [] : ((await (await r.fetch()).json()) as { items: { name: string }[] }).items.filter((i) => i.name === 'later.webm');
      await r.fulfill({ json: { items: [...mine, ...Array.from({ length: PART }, (_, i) => old(at + i))], next: at < 2000 ? String(at + PART) : null } });
    });
    await p.route('**/preview**', (r) => r.fulfill({ contentType: 'image/png', body: PICTURE }));
    await p.goto(`${web.url}/photos`);
    await p.getByLabel('Username').fill('tom');
    await p.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await button('Sign in', p).click();
    const far = p.locator(`[data-photo="${old(900).id}"]`);
    await expect.poll(async () => {
      await p.locator('[data-photo]').last().scrollIntoViewIfNeeded();
      return far.count();
    }, { timeout: 15_000 }).toBe(1);
    await far.scrollIntoViewIfNeeded();
    await p.getByLabel('Choose photos to upload').setInputFiles({ name: 'later.webm', mimeType: 'video/webm', buffer: VIDEO });
    await button(/^Video later\.webm/, p).waitFor({ state: 'attached' });
    expect(await far.evaluate((e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight; })).toBe(true);
    await p.context().close();
  });

  it('plays a video with captions, speed and the ones beside it', async () => {
    const box = (await call(tom, 'post', '/files/folders', { name: 'Tour', parentId: null }).expect(201)).body.id;
    await put(tom, 'a tour.webm', VIDEO, { parentId: box });
    await put(tom, 'b tour.webm', VIDEO, { parentId: box });
    await put(tom, 'a tour.en.vtt', Buffer.from('WEBVTT\n\n00:00.000 --> 00:04.000\nThe road is narrow here.\n'), { parentId: box });
    await page.goto(`${web.url}/media`);
    await page.getByRole('link', { name: 'a tour.webm' }).click();
    await page.getByText('0:04').waitFor();
    expect(await button('Previous').isDisabled()).toBe(true);
    await page.getByLabel('Captions').selectOption('English');
    await expect.poll(() => page.evaluate(() => (document.querySelector('video')!.textTracks[0]!.cues?.[0] as VTTCue | undefined)?.text)).toBe('The road is narrow here.');
    await page.getByLabel('Speed').selectOption('2x');
    await page.getByLabel('Position').fill('2');
    await expect.poll(time).toBe(2);
    await shot('player');
    await button('Play').click();
    await expect.poll(time).toBeGreaterThan(2);
    // At the end the next one begins
    await page.getByRole('heading', { name: 'b tour.webm' }).waitFor();
    await button('Pause').click();
    expect(await page.evaluate(() => document.querySelector('video')!.playbackRate)).toBe(2);
    await button('Back').click();
    await page.getByRole('heading', { name: 'Media' }).waitFor();
  });

  it('plays music, and says when it cannot', async () => {
    await put(tom, 'song.wav', wav(75));
    const broken = await put(tom, 'z.mp3', Buffer.from('no music'));
    await page.goto(`${web.url}/media`);
    await button('Music').click();
    await page.getByRole('link', { name: 'song.wav' }).click();
    await page.getByText('1:15').waitFor();
    await button('Play').click();
    await expect.poll(time).toBeGreaterThan(0);
    await button('Next').click();
    await page.getByText('This browser cannot play this file.').waitFor();
    expect(await page.getByRole('link', { name: 'Download' }).getAttribute('href')).toContain(broken.id);
    // The server is at fault, and not the browser
    web.fail(/\/(content|download)/, 503);
    await page.goto(`${web.url}/media/${broken.id}`);
    await page.getByText('The file could not be loaded.').waitFor();
    web.release();
    await button('Try again').click();
    await page.getByText('This browser cannot play this file.').waitFor();
    await button('Back').click();
    await page.getByRole('heading', { name: 'Media' }).waitFor();
  });

  it('shows what happened, and by whom', async () => {
    const plan = await put(lena, 'plan.txt', Buffer.from('1'), { spaceId: team });
    await put(lena, 'plan.txt', Buffer.from('2'), { spaceId: team, fileId: plan.id, replaces: plan.versionId });
    const mine = (await call(tom, 'get', '/files').expect(200)).body.items.find((i: FileItem) => i.name === 'song.wav');
    await call(tom, 'post', '/shares', { kind: 'person', itemId: mine.id, userId: lena.id, rights: 'view' }).expect(201);
    await page.goto(`${web.url}/home`);
    await page.getByRole('link', { name: 'All activity' }).click();
    const lines = async () => (await page.locator('li .text').allTextContents()).map((t) => t.replace(/\s+/g, ' ').trim());
    await page.getByRole('heading', { name: 'Today' }).waitFor();
    const all = await lines();
    for (const l of ['lena changed plan.txt', 'lena added plan.txt', 'You shared song.wav with lena']) expect(all).toContain(l);
    expect(all.some((l) => /^You added \d\d files in My files$/.test(l))).toBe(true);
    await shot('activity');
    await page.getByLabel('By', { exact: true }).selectOption('lena');
    await expect.poll(async () => (await lines()).every((l) => l.startsWith('lena'))).toBe(true);
    await page.getByLabel('Show', { exact: true }).selectOption('Shared');
    await page.getByText('Nothing happened in this time.').waitFor();
    await page.getByLabel('Show', { exact: true }).selectOption('Changed');
    await page.getByRole('link', { name: 'plan.txt' }).click();
    await page.waitForURL(/plan|open=|files/);
  });

  it('fits on a phone', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [url, heading] of [['/photos', 'Photos'], ['/media', 'Media'], ['/activity', 'Activity']]) {
      await page.goto(web.url + url);
      await page.getByRole('heading', { name: heading!, exact: true }).waitFor();
      await page.waitForLoadState('networkidle');
      await shot(`phone-${heading}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), url).toBe(true);
    }
  });
});
