import crypto from 'node:crypto';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { FolderListing } from '@dainas/shared-types';
import { dovecot, ImapClient } from '../helpers/imap';
import { call, put } from '../helpers/machine';
import { type MailServer, startMailServer } from '../helpers/mail-server';
import { startServices, type TestServices } from '../helpers/services';
import { PASSWORD, type Person, startServer, type TestServer } from '../helpers/test-server';
import { startWeb, type TestWeb } from '../helpers/web';

const imap = dovecot();
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

describe('Mail in the browser', () => {
  let server: TestServer;
  let services: TestServices;
  let smtp: MailServer;
  let pictures: https.Server;
  const asked: string[] = [];
  let web: TestWeb;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let tom: Person;
  /** Another program at the same mailbox */
  let other: ImapClient;
  const user = `tom-${crypto.randomBytes(4).toString('hex')}`;
  const problems: string[] = [];
  const shot = async (name: string, on = page) => {
    const dir = process.env['E2E_SCREENSHOTS'];
    if (dir) await on.screenshot({ path: path.join(dir, `${name}.png`) });
  };
  const button = (name: string, on = page) => on.getByRole('button', { name, exact: true });
  const list = (on = page) => on.getByRole('list', { name: 'Mails' }).getByRole('link');
  const text = (on = page) => on.frameLocator('iframe[title="Text of the mail"]');
  const status = (on = page) => on.locator('app-mail-sending');
  const mail = (subject: string, body: string, more = '', from = 'Halden Supply <accounts@halden.example>') =>
    `From: ${from}\r\nTo: Tom <${user}@example.com>\r\nSubject: ${subject}\r\nDate: ${new Date().toUTCString()}\r\nMessage-ID: <${crypto.randomUUID()}@halden.example>\r\nMIME-Version: 1.0\r\n${more}\r\n${body}\r\n`;
  const signIn = async (who: string, url: string, viewport = { width: 1440, height: 900 }) => {
    const c = await browser.newContext({ viewport, locale: 'en-GB' });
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
    smtp = await startMailServer({ password: imap.password, refuses: 'nobody@example.org' });
    pictures = https.createServer({ key: imap.key, cert: imap.certificate }, (req, res) => {
      asked.push(req.url!);
      res.writeHead(200, { 'Content-Type': 'image/png' }).end(PNG);
    });
    await new Promise<void>((resolve) => pictures.listen(0, '127.0.0.1', resolve));
    services = await startServices(server, { certificates: [imap.certificate, smtp.certificate] });
    web = await startWeb((server.app.getHttpServer().address() as AddressInfo).port, '127.0.0.1', 0, services.port);
    browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge' } : {});
    tom = await server.signIn('tom');
    other = await ImapClient.open(user);
    page = await signIn('tom', '/mail');
    context = page.context();
  }, 60_000);
  afterEach(() => web.release());
  afterAll(async () => {
    other.close();
    await browser.close();
    await web.close();
    await services.close();
    await smtp.close();
    await new Promise((resolve) => pictures.close(resolve));
    await server.close();
    expect(problems).toEqual([]);
  });

  it('connects a mailbox after both servers have answered', async () => {
    await page.getByRole('link', { name: 'Connect a mailbox' }).click();
    await page.getByLabel('Mail address').fill('tom@outlook.com');
    await page.getByLabel('Your name').fill('Tom Okafor');
    await page.getByText('Microsoft lets programs in only').waitFor();
    for (const label of ['Incoming server (IMAP)', 'Outgoing server (SMTP)', 'Username']) await page.getByLabel(label).fill('');
    // What was guessed from a slip goes, what was typed would stay
    await page.getByLabel('Mail address').fill(`${user}@exmaple.com`);
    await page.getByLabel('Mail address').blur();
    await expect.poll(() => page.getByLabel('Username').inputValue()).toBe(`${user}@exmaple.com`);
    await page.getByLabel('Mail address').fill(`${user}@example.com`);
    await page.getByLabel('Mail address').blur();
    await expect.poll(() => page.getByLabel('Incoming server (IMAP)').inputValue()).toBe('imap.example.com');
    expect(await page.getByLabel('Outgoing server (SMTP)').inputValue()).toBe('smtp.example.com');
    expect(await page.getByLabel('Username').inputValue()).toBe(`${user}@example.com`);
    await button('Connect').click();
    await page.getByText('Fill in all fields first.').waitFor();
    for (const label of ['Incoming server (IMAP)', 'Outgoing server (SMTP)']) await page.getByLabel(label).fill('localhost');
    await page.getByLabel('Username').fill(user);
    await page.getByText('Ports and encryption').click();
    await page.getByLabel('Incoming, encryption').selectOption('starttls');
    // The page writes the port a moment after the choice
    const port = () => page.getByLabel('Incoming, port').inputValue();
    await expect.poll(port).toBe('143');
    await page.getByLabel('Incoming, encryption').selectOption('tls');
    await expect.poll(port).toBe('993');
    await page.getByLabel('Incoming, port').fill(String(imap.port));
    await page.getByLabel('Outgoing, port').fill(String(smtp.port));
    await page.getByLabel('Password', { exact: true }).fill('wrong');
    await button('Test').click();
    await page.getByText('Incoming mail (IMAP): ').waitFor();
    await page.getByLabel('Password', { exact: true }).fill(imap.password);
    await button('Test').click();
    await page.getByText('Both servers answered. The connection is encrypted.').waitFor();
    await shot('mail-connect');
    await button('Connect').click();
    await page.getByText('There is nothing in this folder.').waitFor();
  });

  it('shows mails without running or loading anything that a stranger wrote', async () => {
    const address = `https://localhost:${(pictures.address() as AddressInfo).port}/seen.png`;
    await other.add('INBOX', mail('Survey, page 3', 'The access road is missing from page 3.\r\nSee https://example.org/plan.', '', 'Lena Sato <lena@example.org>'));
    await other.add(
      'INBOX',
      mail(
        'Invoice 221',
        [
          '--b', 'Content-Type: text/html; charset=utf-8', '',
          `<p>Hello <b>Tom</b>,</p><script>parent.document.title='taken'</script><p onclick="alert(1)">Please find attached our invoice.</p><form action="https://evil.example"><input name=q></form><img src="${address}" width="40" height="40" alt="Logo"><a href="mailto:pay@halden.example?subject=Payment&bcc=spy@evil.example">Write to us</a> <a href="javascript:alert(1)">bad</a>`,
          '--b', 'Content-Type: application/pdf; name="Halden Supply 221.pdf"', 'Content-Disposition: attachment; filename="Halden Supply 221.pdf"', 'Content-Transfer-Encoding: base64', '', Buffer.from('%PDF-1.4 invoice').toString('base64'),
          '--b--'
        ].join('\r\n'),
        'Cc: Paulo Reis <paulo@example.org>\r\nContent-Type: multipart/mixed; boundary=b\r\n'
      )
    );
    await page.reload();
    await expect.poll(() => list().count()).toBe(2);
    await page.getByLabel('2 unread').waitFor();
    await list().filter({ hasText: 'Invoice 221' }).click();
    await page.getByRole('heading', { name: 'Invoice 221' }).waitFor();
    await text().getByText('Please find attached our invoice.').waitFor();
    expect(await text().locator('script, form, input, [onclick]').count()).toBe(0);
    expect(await text().locator('a').evaluateAll((all) => all.map((a) => a.getAttribute('href')))).toEqual(['mailto:pay@halden.example?subject=Payment&bcc=spy@evil.example', null]);
    expect(asked).toEqual([]);
    await page.getByText('Remote images are blocked').waitFor();
    await page.getByLabel('1 unread').waitFor();
    await shot('mail');
    await expect.poll(async () => (await other.all('INBOX'))[1]).toContain('\\Seen');
    await button('Show images').click();
    await expect.poll(() => text().locator('img').evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1);
    expect(asked).toEqual(['/seen.png']);
    expect(await page.title()).toBe('Mail · 6DAiNAS Cloud');
  });

  it('fills the form from a link in a mail, without hidden recipients', async () => {
    await text().getByText('Write to us').click();
    await page.getByRole('dialog', { name: 'New message' }).waitFor();
    expect(await page.getByLabel('To', { exact: true }).inputValue()).toBe('pay@halden.example');
    expect(await page.getByLabel('Subject').inputValue()).toBe('Payment');
    expect(await page.getByText('spy@evil.example').count()).toBe(0);
    await button('Cc and Bcc').click();
    expect(await page.getByLabel('Bcc, hidden from the others').inputValue()).toBe('');
    // Nothing was changed, so nothing is stored
    await button('Close').click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await page.getByRole('heading', { name: 'Invoice 221' }).waitFor();
  });

  it('saves an attachment to the files', async () => {
    await button('Save Halden Supply 221.pdf to files').click();
    await button('Save here').click();
    await expect
      .poll(async () => ((await call(tom, 'get', '/files').expect(200)).body as FolderListing).items.map((i) => [i.name, i.size]))
      .toEqual([['Halden Supply 221.pdf', 16]]);
  });

  it('keeps what is written as a draft, and goes on with it', async () => {
    await put(tom, 'Offer.txt', 'offer');
    await page.getByRole('link', { name: 'Reply', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Reply' });
    await dialog.waitFor();
    expect(await page.getByLabel('To', { exact: true }).inputValue()).toBe('Halden Supply <accounts@halden.example>');
    expect(await page.getByLabel('Subject').inputValue()).toBe('Re: Invoice 221');
    await expect.poll(() => page.getByLabel('Message', { exact: true }).evaluate((a) => a === document.activeElement)).toBe(true);
    await page.keyboard.type('Thank you, the invoice is fine.');
    expect(await page.getByLabel('Message', { exact: true }).inputValue()).toMatch(/^Thank you, the invoice is fine\.\n\nOn .* Halden Supply wrote:\n> Hello Tom,/);
    await page.getByText(/^Draft saved \d/).waitFor();
    await button('Attach from files').click();
    await page.getByLabel('Offer.txt').check();
    await shot('mail-attach');
    await button('Attach').click();
    await page.getByText(/^Draft saved \d/).waitFor();
    await shot('mail-write');
    await button('Close').click();
    await dialog.waitFor({ state: 'detached' });
    expect(await other.all('Drafts')).toHaveLength(1);
    await button('Drafts').click();
    await list().filter({ hasText: 'Re: Invoice 221' }).click();
    await page.getByRole('dialog', { name: 'Draft' }).waitFor();
    expect(await page.getByLabel('Message', { exact: true }).inputValue()).toMatch(/^Thank you/);
    await page.getByRole('list', { name: 'Attachments' }).getByText('Offer.txt').waitFor();
  });

  it('calls a mail back, and sends it', async () => {
    await button('Send').click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await status().getByText('Is sent in a few seconds.').waitFor();
    // Also from another page
    await page.getByRole('link', { name: 'Notes', exact: true }).click();
    await page.getByRole('heading', { name: 'Notes' }).waitFor();
    await button('Undo').click();
    await page.getByLabel('Message', { exact: true }).waitFor();
    expect(smtp.mails).toHaveLength(0);
    expect(await page.getByLabel('Message', { exact: true }).inputValue()).toMatch(/^Thank you/);
    await page.getByRole('list', { name: 'Attachments' }).getByText('Offer.txt').waitFor();
    await button('Send').click();
    await shot('mail-sending');
    await status().getByText('Sent.', { exact: true }).waitFor({ timeout: 15_000 });
    expect(smtp.mails).toHaveLength(1);
    expect(smtp.mails[0]!.recipients).toEqual(['accounts@halden.example']);
    expect(smtp.mails[0]!.raw).toMatch(/Offer\.txt[^]*\noffer/);
    await expect.poll(() => other.all('Drafts')).toEqual([]);
    expect(await other.all('Sent')).toHaveLength(1);
    await expect.poll(async () => (await other.all('INBOX'))[1]).toContain('\\Answered');
    await button('Sent').click();
    await list().filter({ hasText: 'To Halden Supply' }).waitFor();
  });

  it('says when a mail was refused, and gives the text back', async () => {
    await page.getByRole('link', { name: 'New message' }).click();
    await page.getByLabel('To', { exact: true }).fill('nobody@');
    await page.getByLabel('Subject').fill('Hello?');
    await button('Send').click();
    await page.getByText('"nobody@" is not a valid email address.').waitFor();
    await page.getByLabel('To', { exact: true }).fill('nobody@example.org');
    await button('Send').click();
    await status().getByText(/^Not sent\./).waitFor({ timeout: 15_000 });
    await button('Open the draft').click();
    expect(await page.getByLabel('Subject').inputValue()).toBe('Hello?');
    await button('Discard').click();
    await page.getByRole('dialog', { name: 'Discard this draft?' }).getByRole('button', { name: 'Discard' }).click();
    await page.getByLabel('Subject').waitFor({ state: 'detached' });
    expect(await other.all('Drafts')).toEqual([]);
  });

  it('keeps the text when a draft cannot be stored', async () => {
    const works = web.fail(/\/drafts$/);
    await page.getByRole('link', { name: 'New message' }).click();
    await page.getByLabel('Message', { exact: true }).fill('Written in a tunnel');
    await page.getByText(/^Draft not saved\./).waitFor();
    await button('Close').click();
    await page.getByText('Your text is still here.').waitFor();
    await page.goBack().catch(() => undefined);
    expect(await page.getByLabel('Message', { exact: true }).inputValue()).toBe('Written in a tunnel');
    works();
    await button('Close').click();
    await page.getByLabel('Message', { exact: true }).waitFor({ state: 'detached' });
    expect((await other.all('Drafts')).join()).toContain('Written in a tunnel');
  });

  it('forwards with the attachments of the mail', async () => {
    await page.getByRole('button', { name: /^Inbox/ }).click();
    await list().filter({ hasText: 'Invoice 221' }).click();
    await page.getByRole('link', { name: 'Forward' }).click();
    await page.getByLabel('To', { exact: true }).fill('paulo@example.org');
    await page.getByRole('list', { name: 'Attachments' }).getByText('Halden Supply 221.pdf').waitFor();
    await button('Send').click();
    await status().getByText('Sent.', { exact: true }).waitFor({ timeout: 15_000 });
    const sent = smtp.mails.at(-1)!;
    expect(sent.raw).toContain(Buffer.from('%PDF-1.4 invoice').toString('base64'));
    expect(sent.text).toContain('Fwd: Invoice 221');
  });

  it('searches, stars, moves and deletes', async () => {
    await page.getByLabel('Search mail').fill('access road');
    await expect.poll(() => list().allInnerTexts().then((t) => t.join())).not.toContain('Invoice');
    await list().filter({ hasText: 'Survey' }).click();
    await text().getByRole('link', { name: 'https://example.org/plan' }).waitFor();
    await button('Star').click();
    await expect.poll(async () => (await other.all('INBOX'))[0]).toContain('\\Flagged');
    await button('Mark as unread').click();
    await page.getByLabel('1 unread').waitFor();
    await list().filter({ hasText: 'Survey' }).click();
    await button('Archive').click();
    await page.getByText('Moved to “Archive”.').waitFor();
    await page.getByText('No mail fits these words.').waitFor();
    expect(await other.all('Archive')).toHaveLength(1);
    await page.getByLabel('Search mail').fill('');
    await list().filter({ hasText: 'Invoice 221' }).click();
    await page.getByRole('heading', { name: 'Invoice 221' }).waitFor();
    await button('Delete').click();
    await page.getByText('Moved to “Trash”.').waitFor();
    await page.getByLabel('Other folders').selectOption({ label: 'Trash' });
    await list().filter({ hasText: 'Invoice 221' }).click();
    await button('Delete').click();
    await page.getByRole('dialog', { name: 'Delete this mail for good?' }).getByRole('button', { name: 'Delete' }).click();
    await page.getByText('There is nothing in this folder.').waitFor();
    expect(await other.all('Trash')).toEqual([]);
  });

  it('works on a phone, and shows nobody the mailbox of somebody else', async () => {
    await other.add('INBOX', mail('A long <b>subject</b> that does not fit beside anything', 'x'.repeat(300)));
    const phone = await signIn('tom', '/mail', { width: 390, height: 844 });
    await list(phone).first().click();
    await phone.getByRole('heading', { name: 'A long <b>subject</b>' }).waitFor();
    await text(phone).getByText('xxx').waitFor();
    await shot('mail-phone', phone);
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await phone.getByRole('link', { name: 'All mails' }).click();
    await list(phone).first().waitFor();
    await phone.context().close();

    const box = ((await (await page.request.get(`${web.url}/api/v1/mail/accounts`)).json()) as Array<{ id: string }>)[0]!.id;
    const strange = await signIn('lena', `/mail?box=${box}`);
    await strange.getByRole('link', { name: 'Connect a mailbox' }).waitFor();
    expect((await strange.request.get(`${web.url}/api/v1/mail/accounts/${box}/folders`)).status()).toBe(404);
    await strange.context().close();
  });

  describe('What could have gone wrong', () => {
    const to = () => page.getByLabel('To', { exact: true });
    const message = (on = page) => on.getByLabel('Message', { exact: true });
    const write = async (address: string, subject: string, body: string) => {
      await page.getByRole('link', { name: 'New message' }).click();
      await to().fill(address);
      await page.getByLabel('Subject').fill(subject);
      await message().fill(body);
    };
    const saved = (on = page) => on.getByText(/^Draft saved \d/).waitFor();
    const closed = () => message().waitFor({ state: 'detached' });
    const discard = async () => {
      await button('Discard').click();
      await page.getByRole('dialog', { name: 'Discard this draft?' }).getByRole('button', { name: 'Discard' }).click();
      await closed();
    };
    const subjects = () => list().locator('.subject').allInnerTexts();
    const tell = async (subject: string) => {
      const before = smtp.mails.length;
      await status().getByText(subject).waitFor({ state: 'detached', timeout: 25_000 });
      return smtp.mails.slice(before);
    };
    const start = async (...subjects: string[]) => {
      for (const s of subjects) await other.add('INBOX', mail(s, `Text of ${s}`));
      await page.goto(`${web.url}/mail`);
      await list().filter({ hasText: subjects.at(-1)! }).waitFor();
    };

    it('does not send because of Enter, and asks before an empty mail', async () => {
      await page.goto(`${web.url}/mail`);
      await page.getByRole('link', { name: 'New message' }).click();
      await to().fill('boss@example.org');
      await to().press('Enter');
      await page.getByLabel('Subject').press('Enter');
      await saved();
      expect(await status().getByText('Mail without a subject').count()).toBe(0);
      await button('Send').click();
      await page.getByRole('dialog', { name: 'Send an empty mail?' }).getByRole('button', { name: 'Cancel' }).click();
      await discard();
    });

    it('finds out what became of a mail when the answer got lost', async () => {
      await write('anna@example.org', 'Lost answer', 'One');
      web.lose(/\/send$/);
      await button('Send').click();
      await closed();
      await status().getByText('Is sent in a few seconds.').waitFor();
      web.release();
      await button('Undo').click();
      await message().waitFor();
      // Now nothing can be asked either
      web.lose(/\/send$/);
      web.fail(/\/sending/);
      await button('Send').click();
      await page.getByText('This mail may be on its way all the same.').waitFor();
      web.release();
      await to().fill('right@example.org');
      await message().fill('Two');
      await button('Send').click();
      await closed();
      const sent = await tell('Lost answer');
      expect(sent.map((m) => [m.recipients, m.text.includes('Two')])).toEqual([[['right@example.org'], true]]);

      await write('anna@example.org', 'Not at all', 'x');
      web.lose(/\/send$/);
      web.fail(/\/sending/);
      await button('Send').click();
      await page.getByText('This mail may be on its way all the same.').waitFor();
      web.release();
      await discard();
      await page.waitForTimeout(11_000);
      expect(smtp.mails.some((m) => m.text.includes('Not at all'))).toBe(false);
      expect((await other.all('Drafts')).join()).not.toContain('Not at all');
    }, 60_000);

    it('asks when closed while it still saves, and locks the text while it sends', async () => {
      const go = web.hold(/\/drafts$/);
      await write('anna@example.org', 'Held', 'Before');
      await page.getByText('Saving…').waitFor();
      await page.keyboard.press('Escape');
      await button('Keep editing').click();
      go();
      await saved();
      const on = web.hold(/\/send$/);
      await button('Send').click();
      await expect.poll(() => message().getAttribute('readonly')).not.toBeNull();
      on();
      await closed();
      await button('Undo').click();
      await message().waitFor();
      await discard();
    });

    it('tries again by itself to store a draft', async () => {
      const works = web.fail(/\/drafts$/);
      await write('', 'Tunnel', 'Again');
      await page.getByText(/^Draft not saved\./).waitFor();
      works();
      await saved();
      // The address names the draft as it is now
      await page.reload();
      await message().waitFor();
      expect(await message().inputValue()).toBe('Again');
      await discard();
    });

    it('keeps both texts when a draft is changed in two places', async () => {
      await write('', 'Two places', 'One');
      await saved();
      const second = await context.newPage();
      await second.goto(page.url());
      await message(second).fill('Two');
      await saved(second);
      await button('Close', second).click();
      await message(second).waitFor({ state: 'detached' });
      await second.close();
      await message().fill('One and more');
      await page.getByText('This draft was changed in another window').waitFor();
      await button('Keep mine as a draft of its own').click();
      await saved();
      await button('Close').click();
      await closed();
      const drafts = (await other.all('Drafts')).join();
      expect([/\nOne and more\)/.test(drafts), /\nTwo\)/.test(drafts)], drafts).toEqual([true, true]);
      await button('Drafts').click();
      const left = list().filter({ hasText: 'Two places' });
      for (let n = 2; n; n -= 1) {
        await expect.poll(() => left.count()).toBe(n);
        await left.first().click();
        await message().waitFor();
        await discard();
      }
    });

    it('gives a mail that was called back only to its own form, also from inside another one', async () => {
      await write('one@example.org', 'First mail', 'One');
      await button('Send').click();
      await closed();
      await write('two@example.org', 'Second mail', 'Two');
      await button('Undo').click();
      await expect.poll(() => message().inputValue()).toBe('One');
      expect(await to().inputValue()).toBe('one@example.org');
      await discard();
      // The one that was open lies among the drafts
      await button('Drafts').click();
      await list().filter({ hasText: 'Second mail' }).click();
      await discard();
    });

    it('still says that a mail was refused after the page was loaded anew', async () => {
      await write('nobody@example.org', 'Refused', 'x');
      await button('Send').click();
      await closed();
      await page.reload();
      await status().getByText(/^Not sent\./).waitFor({ timeout: 15_000 });
      await button('Open the draft').click();
      expect(await page.getByLabel('Subject').inputValue()).toBe('Refused');
      await discard();
      await page.reload();
      await page.getByRole('heading', { name: 'Mail', exact: true }).waitFor();
      expect(await status().getByText('Refused').count()).toBe(0);
    });

    it('keeps two mails apart when one is called back while the other is being sent', async () => {
      await write('one@example.org', 'Mail X', 'X');
      await button('Send').click();
      await closed();
      await write('two@example.org', 'Mail Y', 'Y');
      await saved();
      const go = web.hold(/\/send$/);
      await button('Send').click();
      await button('Undo').click();
      await page.waitForTimeout(500);
      go();
      await expect.poll(() => message().inputValue()).toBe('X');
      // The other one has its own notice, and leaves
      await status().getByText('Mail Y').waitFor();
      await discard();
      expect((await tell('Mail Y')).map((m) => m.recipients)).toEqual([['two@example.org']]);
    }, 60_000);

    it('says so when a mail was called back without this page knowing', async () => {
      await write('one@example.org', 'Called back', 'Text');
      await button('Send').click();
      await closed();
      web.lose(/\/sending\/[^/]+$/);
      await button('Undo').click();
      await status().getByText(/^It could not be called back/).waitFor();
      web.release();
      await status().getByText('Not sent. It lies among the drafts.').waitFor({ timeout: 15_000 });
      await button('Open the draft').click();
      await expect.poll(() => message().inputValue()).toBe('Text');
      // The same form as before, so nobody else has changed it
      await message().fill('Text 2');
      await saved();
      await discard();
    }, 60_000);

    it('throws away also a draft of which no answer told', async () => {
      await page.goto(`${web.url}/mail`);
      web.lose(/\/drafts$/);
      await write('', 'Never heard of', 'x');
      await page.getByText(/^Draft not saved\./).waitFor();
      web.release();
      await discard();
      expect((await other.all('Drafts')).filter((m) => !m.includes('\\Deleted')).join()).not.toContain('Never heard of');
    });

    it('deletes for good only the mail that it has asked about', async () => {
      await start('Keep me', 'Erase me');
      for (const s of ['Erase me', 'Keep me']) {
        await list().filter({ hasText: s }).click();
        await page.getByRole('heading', { name: s }).waitFor();
        await button('Delete').click();
        await expect.poll(subjects).not.toContain(s);
      }
      await page.getByLabel('Other folders').selectOption({ label: 'Trash' });
      for (const s of ['Keep me', 'Erase me']) {
        await list().filter({ hasText: s }).click();
        await page.getByRole('heading', { name: s }).waitFor();
      }
      await button('Delete').click();
      const dialog = page.getByRole('dialog', { name: 'Delete this mail for good?' });
      await dialog.getByText('“Erase me”').waitFor();
      await page.goBack();
      await dialog.waitFor({ state: 'detached' });
      await page.getByRole('heading', { name: 'Keep me' }).waitFor();
      expect(await other.all('Trash')).toHaveLength(2);
    });

    it('does not take the person away from what they opened meanwhile', async () => {
      await start('M1', 'M2', 'M3', 'M4');
      await list().filter({ hasText: 'M3' }).click();
      await page.getByRole('heading', { name: 'M3' }).waitFor();
      let go = web.hold(/\/change$/);
      await button('Archive').click();
      await list().filter({ hasText: 'M4' }).click();
      await page.getByRole('heading', { name: 'M4' }).waitFor();
      go();
      await expect.poll(subjects).not.toContain('M3');
      expect(await page.getByRole('heading', { level: 2 }).innerText()).toBe('M4');
      go = web.hold(/\/change$/);
      await button('Archive').click();
      await button('Sent').click();
      await list().filter({ hasText: 'Re: Invoice 221' }).waitFor();
      go();
      await page.getByText('Moved to “Archive”.').waitFor();
      await page.waitForTimeout(300);
      expect([await page.getByText('Choose a mail from the list.').count(), await page.getByRole('alert').count()]).toEqual([1, 0]);
    });

    it('forwards the pictures inside a mail, and keeps a mail as high as its text', async () => {
      const inner = ['--r', 'Content-Type: text/html', '', '<div style="height:100vh"><p>Look</p><img src="cid:one@x"></div>', '--r', 'Content-Type: image/png; name="beach.png"', 'Content-ID: <one@x>', 'Content-Transfer-Encoding: base64', '', PNG.toString('base64'), '--r--'].join('\r\n');
      await other.add('INBOX', mail('Beach', inner, 'Content-Type: multipart/related; boundary=r\r\n'));
      await page.goto(`${web.url}/mail`);
      await list().filter({ hasText: 'Beach' }).click();
      await text().getByText('Look').waitFor();
      await page.waitForTimeout(500);
      expect(await page.locator('iframe[title="Text of the mail"]').evaluate((f) => (f as HTMLElement).offsetHeight)).toBeLessThan(400);
      await page.getByRole('link', { name: 'Forward' }).click();
      await page.getByRole('list', { name: 'Attachments' }).getByText('beach.png').waitFor();
      // Nothing was written yet, so there is nothing to ask
      await button('Discard').click();
      await closed();
    });

    it('keeps the search when folders change, and the focus on a phone', async () => {
      await start('Needle 1', 'Needle 2', 'Hay');
      await page.getByLabel('Search mail').fill('Needle');
      await expect.poll(subjects).toEqual(['Unread: Needle 2', 'Unread: Needle 1'].map((s) => expect.stringContaining(s.slice(8))));
      await other.say('CREATE Projects');
      await list().filter({ hasText: 'Needle 2' }).click();
      await page.getByRole('heading', { name: 'Needle 2' }).waitFor();
      await button('Archive').click();
      await page.getByText('Moved to “Archive”.').waitFor();
      await page.getByLabel('Other folders').locator('option', { hasText: 'Projects' }).waitFor({ state: 'attached' });
      expect([await page.getByLabel('Search mail').inputValue(), (await subjects()).length]).toEqual(['Needle', 1]);

      const phone = await signIn('tom', '/mail', { width: 390, height: 844 });
      await list(phone).filter({ hasText: 'Hay' }).click();
      await phone.getByRole('heading', { name: 'Hay' }).waitFor();
      await phone.getByRole('link', { name: 'All mails' }).click();
      await expect.poll(() => phone.evaluate(() => document.activeElement?.textContent)).toContain('Hay');
      await phone.context().close();
    });
  });

  it('disconnects the mailbox', async () => {
    await page.goto(`${web.url}/settings/mail`);
    await button(`Change ${user}@example.com`).click();
    await page.getByLabel('Your name').fill('Tom O.');
    await button('Save').click();
    await page.getByText('Saved.').waitFor();
    await shot('mailboxes');
    await button(`Disconnect ${user}@example.com`).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Disconnect' }).click();
    await page.getByText('is no longer connected.').waitFor();
    await page.goto(`${web.url}/mail`);
    await page.getByRole('link', { name: 'Connect a mailbox' }).waitFor();
    expect(context.pages()).toHaveLength(1);
  });
});
