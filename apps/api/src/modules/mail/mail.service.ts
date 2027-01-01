import crypto from 'node:crypto';
import net from 'node:net';
import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import nodemailer from 'nodemailer';
import { OutgoingRequestError, resolveHost } from '@dainas/safe-http';
import { MailSettingsSchema, MailTestSchema, type MailSettings } from '@dainas/shared-types';
import { readableCode } from '../../common/crypto.util';
import { conflict, fail } from '../../common/errors';
import { ServerKey } from '../../common/server-key';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database, type Queryable } from '../../database/database.service';
import { type ActiveSession, SessionsService } from '../auth/sessions.service';
import { TicketsService } from '../auth/tickets.service';
import { AuditService } from '../system/audit.service';

interface Stored {
  host: string;
  port: number;
  encryption: 'tls' | 'starttls';
  username: string | null;
  sender: string;
  /** Encrypted with the server key. */
  password: string | null;
  verified: boolean;
}

/** An invitation: the calendar of the receiver reads it. */
export interface EventMail {
  method: 'REQUEST' | 'CANCEL';
  content: string;
  replyTo: { name: string; address: string };
}

const SETTING = 'mail';
const cleanCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');
const versionOf = (s: Stored) => crypto.createHash('sha256').update(JSON.stringify({ ...s, verified: false })).digest('hex');

/** The answer of the mail server is not repeated: it could show what runs at that address. */
function explain(err: unknown): string {
  if (err instanceof OutgoingRequestError) return err.message;
  const { code, message } = err as { code?: string; message?: string };
  if (code === 'EAUTH' || code === 'ENOAUTH') return 'The mail server refused the username or password.';
  if (code === 'ETLS' || /certificate|self.signed|altname|STARTTLS|SSL|TLS/i.test(message ?? '')) {
    return 'There is no safe connection to the mail server. Check encryption, port and its certificate.';
  }
  if (code === 'EENVELOPE' || code === 'EMESSAGE') return 'The mail server refused the sender or the receiver.';
  return 'The mail server did not answer. Check its name and port.';
}

async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('This took too long.')), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Password links and notices. Always encrypted on the way to the mail server. */
@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail');
  longestDelivery = 60_000;
  private readonly running = new Set<Promise<void>>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Database) private readonly db: Database,
    @Inject(ServerKey) private readonly key: ServerKey,
    @Inject(TicketsService) private readonly tickets: TicketsService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  private async load(q: Queryable | Database = this.db, lock = false): Promise<Stored | null> {
    const sql = `SELECT value FROM settings WHERE key = '${SETTING}'${lock ? ' FOR UPDATE' : ''}`;
    const answer: unknown = await (q as Queryable).query(sql);
    const rows = Array.isArray(answer) ? answer : (answer as { rows: Array<{ value: string }> }).rows;
    return rows[0] ? (JSON.parse(String(rows[0].value)) as Stored) : null;
  }

  private async store(tx: Queryable, value: Stored): Promise<void> {
    await tx.query('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [
      SETTING,
      JSON.stringify(value)
    ]);
  }

  /** A test message arrived, so links by mail can be offered. */
  async isReady(): Promise<boolean> {
    return (await this.load())?.verified ?? false;
  }

  async settings(): Promise<MailSettings | null> {
    const s = await this.load();
    if (!s) return null;
    const { password, ...rest } = s;
    return { ...rest, hasPassword: password !== null };
  }

  async save(admin: ActiveSession, body: unknown): Promise<MailSettings | null> {
    const { password, ...input } = MailSettingsSchema.parse(body);
    await this.checkHost(input.host).catch((err: unknown) => fail(HttpStatus.BAD_REQUEST, 'MAIL_SERVER_REFUSED', explain(err)));
    await this.db.tx(async (tx) => {
      await this.sessions.holdAdmin(tx, admin);
      await this.key.assertCurrent(tx);
      const old = await this.load(tx, true);
      const sameServer =
        old?.host === input.host && old.port === input.port && old.encryption === input.encryption && old.username === input.username;
      // Otherwise the stored password could be sent to any server that somebody enters here.
      if (input.username && password === undefined && !(sameServer && old.password)) {
        fail(HttpStatus.BAD_REQUEST, 'PASSWORD_NEEDED', 'Enter the password of the mail account.');
      }
      const next: Stored = {
        ...input,
        password: !input.username ? null : password === undefined ? old!.password : this.key.seal('mail-password', password),
        verified: false
      };
      if (old && versionOf(old) === versionOf(next)) next.verified = old.verified;
      await this.store(tx, next);
      await this.audit.record(admin.userId, 'mail.changed', `${input.host}:${input.port}`, tx);
    });
    return this.settings();
  }

  /** The message carries a code. Only entering it proves that it arrived. */
  async sendTest(adminId: string, body: unknown): Promise<void> {
    const { to } = MailTestSchema.parse(body);
    const settings = (await this.load()) ?? conflict('NO_MAIL', 'Save the mail server first.');
    const code = readableCode(2);
    await this.db.tx(async (tx) => {
      await this.tickets.drop(tx, 'mail_test', adminId);
      await this.tickets.issue(tx, 'mail_test', adminId, versionOf(settings), this.key.mac(`mail-test:${adminId}`, cleanCode(code)));
    });
    await this.deliver(settings, to, 'Test message', `Mail from your server works. Enter this code on the page "Outgoing mail":\n\n${code}`).catch(
      (err: unknown) => {
        this.logger.warn(`Test message failed: ${explain(err)}`);
        fail(HttpStatus.BAD_GATEWAY, 'MAIL_FAILED', explain(err));
      }
    );
  }

  async confirmTest(admin: ActiveSession, code: string): Promise<MailSettings | null> {
    const adminId = admin.userId;
    await this.db.tx(async (tx) => {
      await this.sessions.holdAdmin(tx, admin);
      const settings = await this.load(tx, true);
      const ticket = await this.tickets.take(tx, 'mail_test', this.key.mac(`mail-test:${adminId}`, cleanCode(code)));
      if (!settings || ticket?.data !== versionOf(settings)) {
        fail(HttpStatus.FORBIDDEN, 'WRONG_CODE', 'This is not the code of the last test message.');
      }
      await this.store(tx, { ...settings, verified: true });
      await this.audit.record(adminId, 'mail.verified', settings.host, tx);
    });
    return this.settings();
  }

  /** Throws when mail is not ready or the message could not be handed over. */
  async send(to: string, subject: string, text: string, event?: EventMail): Promise<void> {
    const settings = await this.load();
    if (!settings?.verified) conflict('NO_MAIL', 'This server cannot send mail yet. An administrator can set it up.');
    try {
      await this.deliver(settings, to, subject, text, event);
    } catch (err) {
      this.logger.warn(`A message was not sent: ${explain(err)}`);
      fail(HttpStatus.BAD_GATEWAY, 'MAIL_FAILED', 'The message could not be sent. Try again later.');
    }
  }

  /** Works on after the answer, so that its duration tells nothing. Errors go to the log only. */
  inBackground(work: () => Promise<void>): void {
    const job: Promise<void> = work()
      .catch((err: unknown) => this.logger.warn(err instanceof Error ? err.message : 'A message was not sent.'))
      .finally(() => this.running.delete(job));
    this.running.add(job);
  }

  /** Before the server stops, and in tests. */
  async settled(withinMs = 10_000): Promise<void> {
    await within(withinMs, Promise.all(this.running)).catch(() => this.logger.warn('A message was still on its way.'));
  }

  /** Tells people about changes to their account, in case it was not them. */
  tell(userId: string, subject: string, text: string): void {
    this.inBackground(async () => {
      if (!(await this.isReady())) return;
      const [r] = await this.db.query('SELECT email FROM users WHERE id = $1', [userId]);
      if (r?.['email']) await this.sendNotice(String(r['email']), subject, text);
    });
  }

  /** For an address that no longer belongs to the account. */
  tellAddress(to: string | null, subject: string, text: string): void {
    if (!to) return;
    this.inBackground(async () => {
      if (await this.isReady()) await this.sendNotice(to, subject, text);
    });
  }

  sendNotice(to: string, subject: string, text: string): Promise<void> {
    return this.send(to, subject, `${text}\n\nWas this not you? Change your password and ask the administrator of ${this.config.webOrigin}.`);
  }

  private async checkHost(host: string): Promise<string> {
    const found = await resolveHost(host, { allowedPrivateHosts: this.config.allowedPrivateHosts });
    return (found.find((r) => r.family === 4) ?? found[0]!).address;
  }

  private async deliver(s: Stored, to: string, subject: string, text: string, event?: EventMail): Promise<void> {
    // Connects to the address that was checked. A second lookup could lead somewhere else.
    const address = await this.checkHost(s.host);
    const transport = nodemailer.createTransport({
      host: address,
      port: s.port,
      name: new URL(this.config.webOrigin).hostname,
      secure: s.encryption === 'tls',
      requireTLS: true,
      tls: { minVersion: 'TLSv1.2', ...(net.isIP(s.host) ? {} : { servername: s.host }) },
      ...(s.username ? { auth: { user: s.username, pass: this.key.open('mail-password', s.password!) } } : {}),
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      disableFileAccess: true,
      disableUrlAccess: true
    });
    try {
      const message = transport.sendMail({
        from: { name: '6DAiNAS Cloud', address: s.sender },
        to: { name: '', address: to },
        subject: event ? subject : `6DAiNAS Cloud: ${subject}`,
        ...(event ? { replyTo: event.replyTo, icalEvent: { method: event.method, filename: 'event.ics', content: event.content } } : {}),
        text: `${text}\n`,
        headers: { 'Auto-Submitted': 'auto-generated' }
      });
      // A server that sends a byte now and then would otherwise hold this for ever.
      await within(this.longestDelivery, message);
    } finally {
      transport.close();
    }
  }
}
