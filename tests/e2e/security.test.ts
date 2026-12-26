import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { codeAt, fromBase32, stepAt } from '../../apps/api/src/common/totp';
import { MailService } from '../../apps/api/src/modules/mail/mail.service';
import { type MailServer, startMailServer } from '../helpers/mail-server';
import { PASSWORD, startServer, type TestServer } from '../helpers/test-server';
import { startWeb } from '../helpers/web';

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });

describe('Protecting an account in the browser', () => {
  let server: TestServer;
  let web: { url: string; close(): Promise<void> };
  let mail: MailServer;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let secret = '';
  let recoveryCodes: string[] = [];
  const problems: string[] = [];

  const shot = async (name: string) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await page.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const field = (name: string) => page.getByLabel(name, { exact: true });
  const heading = (name: string) => page.getByRole('heading', { name, exact: true });
  const open = (address: string) => page.goto(web.url + address);
  const query = (sql: string, values: unknown[] = []) => server.storage.pool.query(sql, values);
  const code = async () => {
    await query('UPDATE second_factors SET last_step = 0');
    return codeAt(fromBase32(secret), stepAt(Date.now()));
  };
  const signOut = async () => {
    await context.clearCookies();
    await open('/sign-in');
  };
  const typePassword = async (username: string, password = PASSWORD) => {
    await field('Username').fill(username);
    await field('Password').fill(password);
    await button('Sign in').click();
  };
  const settled = () => server.app.get(MailService).settled();

  beforeAll(async () => {
    const port = await freePort();
    server = await startServer({
      people: ['meera', 'tom'],
      // Passkeys need a name: browsers trust localhost without HTTPS
      config: { webOrigin: `http://localhost:${port}`, sessionCookieSecure: false, allowedPrivateHosts: ['localhost'] }
    });
    await server.app.listen(0, '127.0.0.1');
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port, 'localhost', port);
    mail = await startMailServer({ password: 'mail secret' });
    browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
    context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
    page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('console', (m) => {
      if (/Content Security Policy/i.test(m.text())) problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
    const devices = await context.newCDPSession(page);
    await devices.send('WebAuthn.enable');
    await devices.send('WebAuthn.addVirtualAuthenticator', {
      options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
    });
  });
  afterAll(async () => {
    await browser?.close();
    await web?.close();
    await server?.close();
    await mail?.close();
    expect(problems).toEqual([]);
  });

  it('turns on the second factor only after the codes are saved', async () => {
    await open('/sign-in');
    await typePassword('meera');
    await page.waitForURL('**/home');
    await open('/settings/devices');
    await page.getByRole('link', { name: 'Turn on second factor' }).click();
    await button('Set it up').click();
    secret = (await page.locator('#second-factor-secret').innerText()).replace(/\s/g, '');
    recoveryCodes = await page.getByRole('list', { name: 'Recovery codes' }).getByRole('listitem').allInnerTexts();
    expect(recoveryCodes).toHaveLength(10);
    await shot('second-factor-setup');
    await field('2. Enter the code it shows').fill(codeAt(fromBase32(secret), stepAt(Date.now())));
    expect(await button('Finish').isDisabled()).toBe(true);
    const [file] = await Promise.all([page.waitForEvent('download'), button('Download').click()]);
    expect(file.suggestedFilename()).toBe('6dainas-recovery-codes.txt');
    await field('I have saved the codes').check();
    await button('Finish').click();
    await heading('The second factor is on').waitFor();
  });

  it('asks for the code when signing in, and takes a recovery code instead', async () => {
    await signOut();
    await typePassword('meera');
    await heading('Second factor').waitFor();
    await shot('sign-in-second-factor');
    await field('Code').fill('12');
    await button('Continue').click();
    await page.getByRole('alert').getByText('This code is not right').waitFor();
    await field('Code').fill(await code());
    await button('Continue').click();
    await page.waitForURL('**/home');

    await signOut();
    await typePassword('meera');
    await button('Use a recovery code').click();
    await field('Recovery code').fill(recoveryCodes[0]!.toLowerCase());
    await button('Continue').click();
    await page.waitForURL('**/home');
  });

  it('confirms once more before a risky action, then continues with it', async () => {
    await query(`UPDATE sessions SET confirmed_at = NOW() - INTERVAL '11 minutes'`);
    await open('/settings/security/passkeys');
    await page.getByText('No passkeys yet.').waitFor();
    await button('Add a passkey').click();
    await field('Name').fill('This laptop');
    await button('Continue').click();
    await heading('Confirm it is you').waitFor();
    await shot('confirm');
    await field('Password').fill('not my password');
    await field('Code from your authenticator app').fill('000000');
    await button('Confirm').click();
    await page.getByRole('alert').getByText('The password is not right.').waitFor();
    await field('Password').fill(PASSWORD);
    await field('Code from your authenticator app').fill(await code());
    await button('Confirm').click();
    await page.getByText('The passkey is ready.').waitFor();
    await page.getByRole('list', { name: 'Passkeys' }).getByText('This laptop').waitFor();
    await shot('passkeys');
  });

  it('signs in and confirms with the passkey alone', async () => {
    await signOut();
    await button('Use a passkey').click();
    await page.waitForURL('**/home');
    await query(`UPDATE sessions SET confirmed_at = NOW() - INTERVAL '11 minutes'`);
    await open('/settings/security/second-factor');
    await button('New recovery codes').click();
    // Cancelled: nothing happens
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await page.getByText('Confirm that it is you.').waitFor();
    await button('New recovery codes').click();
    await button('Use a passkey').click();
    await heading('New recovery codes').waitFor();
    expect(await page.getByText(recoveryCodes[1]!).count()).toBe(0);
    await button('Cancel').click();
    await page.getByText('9 recovery codes left.').waitFor(); // The old ones stay
    await button('New recovery codes').click();
    await field('I have saved the codes').check();
    await button('Use these codes').click();
    await page.getByText('10 recovery codes left.').waitFor();

    // Leaving the page takes the question and the action back
    await query(`UPDATE sessions SET confirmed_at = NOW() - INTERVAL '11 minutes'`);
    await button('Turn off').click();
    await button('Turn it off').click();
    await heading('Confirm it is you').waitFor();
    await page.evaluate(() => {
      history.pushState(null, '', '/settings/devices');
      dispatchEvent(new PopStateEvent('popstate'));
    });
    await heading('Security and devices').waitFor();
    expect(await heading('Confirm it is you').count()).toBe(0);
    expect((await query('SELECT 1 FROM second_factors')).rowCount).toBe(1);
    await query('UPDATE sessions SET confirmed_at = NOW()');
  });

  it('sets up mail, but uses it only after a test message arrived', async () => {
    await open('/sign-in/forgotten');
    await page.getByText('This server cannot send mail.').waitFor();
    await open('/admin/mail');
    await field('Mail server').fill('localhost');
    await field('Port').fill(String(mail.port));
    await field('Username').fill('cloud');
    await field('Password').fill('mail secret');
    await field('Sender address').fill('cloud@example.com');
    await button('Save').click();
    await field('Send a test to').fill('meera@example.com');
    await button('Send a test').click();
    await field('Code from the message').waitFor();
    await field('Code from the message').fill(/[A-Z0-9]{4}-[A-Z0-9]{4}/.exec(mail.mails.at(-1)!.text)![0]);
    await button('It arrived').click();
    await page.getByText('Mail is ready.', { exact: true }).waitFor();
    await shot('outgoing-mail');
  });

  it('replaces a forgotten password with a link by mail', async () => {
    await open('/settings/account');
    await page.getByRole('link', { name: 'Change', exact: true }).click();
    await field('New address').fill('meera@example.com');
    await button('Send a code').click();
    await field('Code').waitFor();
    await field('Code').fill(/^[A-Z0-9]{4}-[A-Z0-9]{4}/m.exec(mail.mails.at(-1)!.text)![0]);
    await button('Confirm').click();
    await page.getByText('Your mail address is confirmed.').waitFor();

    await signOut();
    await page.getByRole('link', { name: 'Forgotten your password?' }).click();
    await field('Username or mail address').fill('meera@example.com');
    await button('Send a link').click();
    await page.getByText('If the account exists').waitFor();
    await shot('forgotten');
    await settled();
    const link = /http:\S+new-password#\S+/.exec(mail.mails.at(-1)!.text)![0];
    await page.goto(link);
    await field('New password').fill('a completely new password');
    expect(page.url()).toBe(`${web.url}/sign-in/new-password`); // The token left the address bar
    await button('Save').click();
    await page.getByText('Your password is changed.').waitFor();
    await page.getByRole('link', { name: 'Sign in', exact: true }).click();
    await typePassword('meera', 'a completely new password');
    await field('Code').fill(await code());
    await button('Continue').click();
    await page.waitForURL('**/home');
  });

  it('lets somebody whose session ended continue with a code', async () => {
    await open('/settings/devices');
    await page.getByRole('list', { name: 'Signed-in devices' }).getByText('This device').waitFor();
    await query('DELETE FROM sessions');
    await page.getByRole('link', { name: 'Manage passkeys' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Password').fill('a completely new password');
    await dialog.getByRole('button', { name: 'Sign in again' }).click();
    await dialog.getByLabel('Code', { exact: true }).fill(await code());
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.getByText('No passkeys yet.').waitFor(); // The new password removed the passkey
  });

  it('fits on a phone', async () => {
    await page.setViewportSize({ width: 360, height: 740 });
    for (const address of ['/settings/security/second-factor', '/settings/security/passkeys', '/settings/account/mail', '/admin/mail', '/sign-in/forgotten', '/sign-in/new-password']) {
      await open(address);
      await page.locator('h1').waitFor();
      if (address.endsWith('second-factor')) {
        await button('Change the app').click();
        await field('2. Enter the code it shows').waitFor();
        await shot('second-factor-phone');
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth), address).toBeLessThanOrEqual(360);
    }
  });
});
