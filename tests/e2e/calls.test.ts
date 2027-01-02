import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startServices, type TestServices } from '../helpers/services';
import { PASSWORD, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

/** With the camera and the microphone that Chromium brings for tests. Voices and pictures really go from page to page. */
describe('Calls in the browser', () => {
  let server: TestServer;
  let services: TestServices;
  let settings: Parameters<typeof startServices>[1];
  let web: TestWeb;
  let browser: Browser;
  let tom: Page;
  let lena: Page;
  let pair: string;
  let group: string;
  const problems: string[] = [];
  /** A real coturn, see tests/helpers/coturn.sh */
  const turn = process.env['TEST_TURN_ADDRESS'];
  const shot = async (name: string, on: Page) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await on.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string, on: Page) => on.getByRole('button', { name, exact: true });
  const ringing = (on: Page) => on.getByRole('dialog', { name: 'Incoming call' });
  const signIn = async (who: string, context?: BrowserContext, viewport = { width: 1440, height: 900 }) => {
    const p = await (context ?? (await browser.newContext({ viewport, locale: 'en-GB', permissions: ['microphone', 'camera'] }))).newPage();
    p.setDefaultTimeout(8000);
    await p.addInitScript(() => {
      const voices: HTMLAudioElement[] = [];
      window.Audio = class extends Audio {
        constructor() {
          super();
          voices.push(this);
        }
      } as typeof Audio;
      const calls: RTCPeerConnection[] = [];
      window.RTCPeerConnection = class extends RTCPeerConnection {
        constructor(settings?: RTCConfiguration) {
          super(settings);
          calls.push(this);
        }
      };
      const tracks: MediaStreamTrack[] = [];
      const devices = navigator.mediaDevices;
      for (const name of ['getUserMedia', 'getDisplayMedia'] as const) {
        const ask = devices[name].bind(devices);
        devices[name] = async (wish?: MediaStreamConstraints) => {
          await new Promise((r) => setTimeout(r, (window as unknown as { slow?: number }).slow ?? 0));
          const stream = await ask(wish);
          tracks.push(...stream.getTracks());
          return stream;
        };
      }
      Object.assign(window, { voices, calls, tracks });
    });
    p.on('console', (m) => void (/Content Security Policy|Permissions policy/i.test(m.text()) && problems.push(m.text())));
    p.on('pageerror', (e) => problems.push(e.message));
    await p.goto(`${web.url}/talk`);
    if (!context) {
      await p.getByLabel('Username').fill(who);
      await p.getByLabel('Password', { exact: true }).fill(PASSWORD);
      await p.getByRole('button', { name: 'Sign in', exact: true }).click();
    }
    await p.getByRole('heading', { name: 'Talk', exact: true }).waitFor();
    return p;
  };
  const begin = async (on: Page, room: string) => {
    await on.goto(`${web.url}/talk/${room}`);
    await button('Call', on).click();
  };
  /** Pictures that really arrive, and not only an empty frame */
  const moves = (on: Page, label: string) =>
    on.getByLabel(label).evaluate(async (v: HTMLVideoElement) => {
      const before = v.currentTime;
      await new Promise((r) => setTimeout(r, 600));
      return v.videoWidth > 0 && v.currentTime > before;
    });
  /** What the page plays. Its sound elements are in no document, so they are noted when they are made. */
  const loud = (on: Page) =>
    on.evaluate(async () => {
      for (const voice of (window as unknown as { voices: HTMLAudioElement[] }).voices) {
        if (!(voice.srcObject instanceof MediaStream) || voice.paused) continue;
        const audio = new AudioContext();
        const look = audio.createAnalyser();
        audio.createMediaStreamSource(voice.srcObject).connect(look);
        const wave = new Uint8Array(look.fftSize);
        for (let i = 0; i < 30; i += 1) {
          await new Promise((r) => setTimeout(r, 50));
          look.getByteTimeDomainData(wave);
          if (wave.some((v) => Math.abs(v - 128) > 10)) return true;
        }
      }
      return false;
    });
  /** Microphones, cameras and screens that are on */
  const live = (on: Page) => on.evaluate(() => (window as unknown as { tracks: MediaStreamTrack[] }).tracks.filter((t) => t.readyState === 'live').map((t) => t.kind));
  const slowly = (on: Page, slow: number) => on.evaluate((ms) => Object.assign(window, { slow: ms }), slow);
  const notes = (on: Page) => on.locator('[role=log] .note').allInnerTexts();

  beforeAll(async () => {
    server = await startServer({ people: ['tom', 'lena', 'mira'] });
    settings = { talkRingsMs: 6000, ...(turn ? { turn: { urls: `turn:${turn}:3478?transport=udp,turn:${turn}:3478?transport=tcp`, secret: process.env['TEST_TURN_SECRET']! } } : {}) };
    services = await startServices(server, settings);
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port, '127.0.0.1', 0, services.port);
    browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--auto-select-desktop-capture-source=Entire screen', '--no-proxy-server'] });
    const people = Object.fromEntries((await server.storage.pool.query('SELECT username, id FROM users')).rows.map((r) => [r.username, r.id]));
    const room = async (body: string) => {
      await tom.reload();
      return tom.evaluate(async (wish) => {
        const { csrfToken } = await (await fetch('/api/v1/auth/session')).json();
        return (await (await fetch('/api/v1/talk/rooms', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken }, body: wish })).json()).id as string;
      }, body);
    };
    [tom, lena] = [await signIn('tom'), await signIn('lena')];
    pair = await room(JSON.stringify({ person: people['lena'] }));
    group = await room(JSON.stringify({ name: 'Project team', people: [people['lena'], people['mira']] }));
  }, 90_000);
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await services?.close();
    await server?.close();
    expect(problems).toEqual([]);
  });

  it('rings, connects, and carries voice and picture', async () => {
    await lena.goto(`${web.url}/files`);
    const tablet = await signIn('lena', lena.context());
    await lena.getByLabel('Search files').focus();
    await begin(tom, pair);
    await tom.getByText('Calling…').waitFor();
    await ringing(lena).getByText('Calls you').waitFor();
    await ringing(tablet).waitFor();
    await shot('call-incoming', lena);
    // Whoever is typing at this moment does not answer with the next key
    await lena.keyboard.press('Enter');
    await lena.keyboard.press('Space');
    expect(await ringing(lena).isVisible()).toBe(true);
    await lena.keyboard.press('Tab');
    await lena.keyboard.press('Enter');
    await lena.getByRole('heading', { name: 'tom' }).waitFor();
    await expect.poll(() => ringing(tablet).count()).toBe(0);
    await tablet.close();
    for (const [on, name] of [[tom, 'lena'], [lena, 'tom']] as const) await on.getByText(name, { exact: true }).and(on.locator('.tile p')).waitFor();
    // The fake microphone beeps
    await expect.poll(() => loud(lena), { timeout: 8000 }).toBe(true);
    await button('Start video', tom).click();
    await lena.getByLabel('Picture of tom').waitFor();
    await expect.poll(() => moves(lena, 'Picture of tom')).toBe(true);
    await button('Start video', lena).click();
    await expect.poll(() => moves(tom, 'Picture of lena').catch(() => false)).toBe(true);
    await button('Mute', lena).click();
    await tom.getByText('lena, muted').waitFor();
    await button('Raise hand', lena).click();
    await tom.getByText('lena, muted, hand raised').waitFor();
    await shot('call', tom);
    await button('Stop video', tom).click();
    await expect.poll(() => lena.getByLabel('Picture of tom').count()).toBe(0);
    await button('Share screen', tom).click();
    await tom.getByText('You are sharing your screen').waitFor();
    await expect.poll(() => moves(lena, 'Screen of tom').catch(() => false), { timeout: 8000 }).toBe(true);
    await shot('call-shared', lena);
    await tom.locator('header').getByRole('button', { name: 'Stop sharing' }).click();
    await expect.poll(() => lena.getByLabel('Screen of tom').count()).toBe(0);
  });

  it('goes on while somebody does something else, and while the line to the server is gone', async () => {
    await tom.getByRole('link', { name: 'Chat' }).click();
    await tom.locator('textarea').fill('Written during the call');
    await tom.locator('textarea').press('Enter');
    await tom.getByRole('navigation', { name: 'Workspace' }).getByRole('link', { name: 'Notes' }).click();
    await tom.getByLabel('Your call').getByText('lena').waitFor();
    await shot('call-bar', tom);
    web.cut();
    await expect.poll(async () => (await server.storage.pool.query("SELECT 1 FROM talk_messages WHERE kind = 'call'")).rowCount).toBe(0);
    await button('Mute', tom).click();
    await lena.getByText('tom, muted').waitFor({ timeout: 15_000 });
    await tom.getByRole('link', { name: 'Back to the call' }).click();
    await expect.poll(() => moves(tom, 'Picture of lena').catch(() => false)).toBe(true);
    // The server starts anew, and knows nothing of this call
    const { port } = services;
    const made = (on: Page) => on.evaluate(() => (window as unknown as { calls: unknown[] }).calls.length);
    const before = await Promise.all([tom, lena].map(made));
    await services.close();
    services = await startServices(server, { ...settings, port });
    for (const [i, on] of [tom, lena].entries()) await expect.poll(() => made(on), { timeout: 20_000 }).toBeGreaterThan(before[i]!);
    for (const [on, name] of [[tom, 'lena'], [lena, 'tom']] as const) await expect.poll(() => on.locator('.tile p').first().innerText(), { timeout: 20_000 }).toMatch(new RegExp(`^${name}, muted(, hand raised)?$`));
    await expect.poll(() => moves(tom, 'Picture of lena').catch(() => false), { timeout: 15_000 }).toBe(true);
    const sent = () => lena.evaluate(async () => {
      for (const pc of (window as unknown as { calls: RTCPeerConnection[] }).calls) if (pc.connectionState === 'connected') return pc.getSenders().find((s) => s.track?.kind === 'video')?.getParameters().encodings[0]?.maxBitrate;
      return 0;
    });
    await expect.poll(sent).toBe(1_000_000);
    await button('Leave', lena).click();
    // Over for both, and both are at the messages
    await tom.getByText('The call has ended.').waitFor();
    await expect.poll(() => notes(tom).then((n) => n.at(-1))).toMatch(/^Call, less than a minute, /);
    await expect.poll(() => notes(lena).then((n) => n.at(-1))).toMatch(/^Call, less than a minute, /);
    expect(await lena.evaluate(() => document.querySelectorAll('video').length)).toBe(0);
  });

  it('says that nobody answered, and that somebody declined', async () => {
    await begin(tom, pair);
    await ringing(lena).waitFor();
    await lena.keyboard.press('Escape');
    await tom.getByText('Nobody answered.').waitFor({ timeout: 10_000 });
    await expect.poll(() => notes(tom).then((n) => n.at(-1))).toMatch(/^Nobody answered your call, /);
    await expect.poll(() => notes(lena).then((n) => n.at(-1))).toMatch(/^Missed call from tom, /);
    await begin(tom, pair);
    await ringing(lena).getByRole('button', { name: 'Reply with a message' }).click();
    await tom.getByText('Declined.').waitFor();
    await expect.poll(() => lena.url()).toBe(`${web.url}/talk/${pair}`);
  });

  it('connects three, and lets somebody listen who has no microphone', async () => {
    const mira = await signIn('mira', undefined, { width: 390, height: 844 });
    await mira.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('', 'NotAllowedError'));
    });
    await mira.goto(`${web.url}/talk/${group}`);
    await begin(tom, group);
    await ringing(lena).getByText('Call in Project team').waitFor();
    await button('Answer', lena).click();
    await button('Start video', lena).click();
    await button('Answer', mira).click();
    await mira.getByText('The microphone is not allowed. You can listen.').waitFor();
    await tom.getByText('mira, muted', { exact: true }).waitFor();
    for (const on of [tom, mira]) await expect.poll(() => moves(on, 'Picture of lena').catch(() => false), { timeout: 10_000 }).toBe(true);
    expect(await mira.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await shot('call-phone', mira);
    await shot('call-three', tom);
    // A page that is closed is gone at once, and the others go on
    await mira.close();
    await expect.poll(() => tom.locator('.tile').count()).toBe(2);
    await button('Leave', lena).click();
    await tom.getByText('Nobody else is here.').waitFor();
    await lena.getByRole('button', { name: 'Join call' }).click();
    await tom.getByText('lena', { exact: true }).and(tom.locator('.tile p')).waitFor();
    for (const on of [tom, lena]) await button('Leave', on).click();
    await expect.poll(() => notes(tom).then((n) => n.at(-1))).toMatch(/^Call, /);
  });

  it.skipIf(!turn)('goes over a TURN server if there is no other way, and nobody gets into the network through it', async () => {
    // Nothing goes directly to tom
    for (const on of [tom]) {
      await on.addInitScript(() => {
        window.RTCPeerConnection = class extends RTCPeerConnection {
          constructor(settings?: RTCConfiguration) {
            super({ ...settings, iceTransportPolicy: 'relay' });
            Object.assign(window, { ice: settings?.iceServers });
          }
        };
      });
    }
    await lena.goto(`${web.url}/files`);
    await begin(tom, pair);
    await button('Answer', lena).click();
    await button('Start video', tom).click();
    await expect.poll(() => moves(lena, 'Picture of tom').catch(() => false), { timeout: 10_000 }).toBe(true);
    const [{ username, credential }] = await tom.evaluate(() => (window as unknown as { ice: [{ username: string; credential: string }] }).ice);
    const passOn = (to: string, password = credential) => {
      try {
        return execFileSync('docker', ['exec', 'dainas-test-turn-turn-1', 'timeout', '3', 'turnutils_uclient', '-v', '-u', username, '-w', password, '-e', to, '-n', '1', '-m', '1', turn!], { encoding: 'utf8', stdio: 'pipe' });
      } catch (err) {
        return String((err as { stdout: string }).stdout) + String((err as { stderr: string }).stderr);
      }
    };
    for (const inside of ['127.0.0.1', '10.1.2.3', '172.17.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1']) expect(passOn(inside), inside).toContain('Forbidden IP');
    // Nor to the machine on which it runs, which would take it for its own
    expect(passOn(turn!)).toContain('Forbidden IP');
    const far = passOn(process.env['TEST_TURN_FAR']!);
    expect(far).toContain('channel bind sent');
    expect(far).not.toContain('Forbidden IP');
    expect(passOn(turn!, 'something else')).toContain('Cannot complete Allocation');
    await button('Leave', tom).click();
  });

  it('turns microphone and camera off with the call, whatever was pressed', async () => {
    await begin(tom, pair);
    await button('Answer', lena).click();
    await tom.getByText('lena', { exact: true }).and(tom.locator('.tile p')).waitFor();
    await slowly(tom, 700);
    await button('Start video', tom).dblclick();
    await expect.poll(() => live(tom)).toEqual(['audio', 'video']);
    await button('Share screen', tom).dblclick();
    await expect.poll(() => live(tom)).toEqual(['audio', 'video', 'video']);
    await new Promise((r) => setTimeout(r, 1000));
    expect(await live(tom)).toHaveLength(3);
    await button('Leave', tom).click();
    await expect.poll(() => live(tom)).toEqual([]);
    await expect.poll(() => live(lena)).toEqual([]);
  });

  it('does not ring back when the call was over before somebody had answered, or was declined meanwhile', async () => {
    await begin(tom, pair);
    await ringing(lena).waitFor();
    await slowly(lena, 1500);
    await button('Answer', lena).click();
    await lena.getByText('Your browser may ask for the microphone.').waitFor();
    expect(await ringing(lena).count()).toBe(0);
    await button('Leave', tom).click();
    await lena.getByText('This call is over.').waitFor();
    expect(await ringing(tom).count()).toBe(0);
    expect(await live(lena)).toEqual([]);

    await begin(tom, pair);
    await button('Answer', lena).click();
    await button('Cancel', lena).click();
    await new Promise((r) => setTimeout(r, 1800));
    expect(await live(lena)).toEqual([]);
    await tom.getByText('Calling…').waitFor();
    await button('Leave', tom).click();
    await slowly(lena, 0);
  });

  it('goes on although the server makes an error when the page comes back', async () => {
    await begin(tom, pair);
    await button('Answer', lena).click();
    await tom.getByText('lena', { exact: true }).and(tom.locator('.tile p')).waitFor();
    let errors = 0;
    await tom.route('**/api/v1/talk/rooms/*/call', (route) => ((errors += 1) < 3 ? route.fulfill({ status: 503, json: { error: { code: 'X', message: 'x' } } }) : route.continue()));
    web.cut();
    await expect.poll(() => errors, { timeout: 15_000 }).toBeGreaterThan(2);
    await tom.unroute('**/api/v1/talk/rooms/*/call');
    await new Promise((r) => setTimeout(r, 1000));
    for (const on of [tom, lena]) expect(await on.locator('.tile').count()).toBe(2);
    await button('Leave', tom).click();
  });

  it('ends the call of whoever signs out, here or from somewhere else', async () => {
    await begin(tom, pair);
    await button('Answer', lena).click();
    await tom.getByText('lena', { exact: true }).and(tom.locator('.tile p')).waitFor();
    await server.storage.pool.query("DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = 'lena')");
    await tom.getByText('The call has ended.').waitFor({ timeout: 10_000 });
    await lena.getByRole('heading', { name: 'Your session ended' }).waitFor();
    expect(await live(lena)).toEqual([]);
    await lena.getByLabel('Password', { exact: true }).fill(PASSWORD);
    await lena.getByRole('button', { name: 'Sign in again', exact: true }).click();

    await begin(tom, pair);
    await button('Answer', lena).click();
    await tom.getByText('lena', { exact: true }).and(tom.locator('.tile p')).waitFor();
    await lena.getByRole('link', { name: 'Chat' }).click();
    await button('Account menu, lena', lena).click();
    await lena.getByRole('button', { name: 'Sign out of this browser' }).click();
    // At once, and not as if the line were lost
    await tom.getByText('The call has ended.').waitFor({ timeout: 3000 });
    expect(await live(lena)).toEqual([]);
  });
});
