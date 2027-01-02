import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ChangeEmailSchema, NewPasswordSchema, PasswordResetSchema } from '@dainas/shared-types';
import { hashPassword, readableCode } from '../../common/crypto.util';
import { conflict, fail } from '../../common/errors';
import { ServerKey } from '../../common/server-key';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database } from '../../database/database.service';
import { MailService } from '../mail/mail.service';
import { AuditService } from '../system/audit.service';
import { type ActiveSession, SessionsService } from './sessions.service';
import { TicketsService } from './tickets.service';

/** Links of one person that are valid at the same time. */
const MAX_LINKS = 3;
const cleanCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** The mail address of a person, and what it is for: a new password. */
@Injectable()
export class AccountService {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Database) private readonly db: Database,
    @Inject(ServerKey) private readonly key: ServerKey,
    @Inject(TicketsService) private readonly tickets: TicketsService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  /** A new address counts only after the code from the message was entered. Null removes the address. */
  async changeEmail(session: ActiveSession, body: unknown): Promise<void> {
    const { email } = ChangeEmailSchema.parse(body);
    const { userId } = session;
    if (email === null) return this.saveEmail(session, null);
    const code = readableCode(2);
    await this.db.tx(async (tx) => {
      await this.sessions.hold(tx, session);
      await this.tickets.drop(tx, 'email', userId);
      await this.tickets.issue(tx, 'email', userId, email, this.key.mac(`email:${userId}`, cleanCode(code)));
    });
    await this.mail.send(email, 'Confirm your mail address', `Enter this code in Settings, Mail address. It is valid for 30 minutes:\n\n${code}`);
  }

  async confirmEmail(session: ActiveSession, code: string): Promise<void> {
    await this.saveEmail(session, cleanCode(code));
  }

  private async saveEmail(session: ActiveSession, code: string | null): Promise<void> {
    const { userId } = session;
    const old = await this.db.tx(async (tx) => {
      await this.sessions.hold(tx, session);
      const { rows } = await tx.query('SELECT email FROM users WHERE id = $1', [userId]);
      let next: string | null = null;
      if (code !== null) {
        const ticket = await this.tickets.take(tx, 'email', this.key.mac(`email:${userId}`, code));
        if (!ticket) fail(HttpStatus.FORBIDDEN, 'WRONG_CODE', 'This code is not right or has expired.');
        next = ticket.data;
      } else {
        await this.tickets.drop(tx, 'email', userId);
      }
      // A link that was sent to the old address must not work any more.
      await this.tickets.drop(tx, 'password_reset', userId);
      await tx.query('UPDATE users SET email = $2 WHERE id = $1', [userId, next]).catch((err: { code?: string }) => {
        if (err.code === '23505') conflict('EMAIL_TAKEN', 'Another account uses this address.');
        throw err;
      });
      await this.audit.record(userId, next ? 'account.email_changed' : 'account.email_removed', undefined, tx);
      const before = (rows[0]?.['email'] as string | null) ?? null;
      return before?.toLowerCase() === next?.toLowerCase() ? null : before;
    });
    if (old) {
      this.mail.inBackground(async () => {
        if (await this.mail.isReady()) {
          await this.mail.sendNotice(old, 'Mail address changed', 'This address no longer belongs to your account.');
        }
      });
    }
  }

  /** The answer is the same for every name, and comes before anything is looked up. */
  async requestReset(body: unknown): Promise<void> {
    const { account } = PasswordResetSchema.parse(body);
    if (!(await this.mail.isReady())) conflict('NO_MAIL', 'This server cannot send mail. Ask an administrator for a new password.');
    this.mail.inBackground(() => this.sendReset(account));
  }

  private async sendReset(account: string): Promise<void> {
    // A username never contains "@", so a name cannot pass for the address of somebody else.
    const [r] = await this.db.query(
      `SELECT id, username FROM users
       WHERE (LOWER(username) = LOWER($1) OR LOWER(email) = LOWER($1)) AND email IS NOT NULL AND disabled_at IS NULL`,
      [account]
    );
    if (!r) return;
    const userId = String(r['id']);
    const link = await this.db.tx(async (tx) => {
      // Read again under the lock: the address may have changed a moment ago.
      const { rows } = await tx.query('SELECT email FROM users WHERE id = $1 AND disabled_at IS NULL FOR NO KEY UPDATE', [userId]);
      const email = rows[0]?.['email'] as string | null | undefined;
      // Earlier links stay valid, and only a few are sent. So a stranger who keeps asking cannot get in the way.
      const sent = await tx.query(
        `SELECT COUNT(*) AS n, COALESCE(BOOL_OR(expires_at > NOW() + INTERVAL '25 minutes'), FALSE) AS just_now
         FROM tickets WHERE kind = 'password_reset' AND user_id = $1 AND expires_at > NOW()`,
        [userId]
      );
      if (!email || sent.rows[0]!['just_now'] || Number(sent.rows[0]!['n']) >= MAX_LINKS) return null;
      await this.audit.record(userId, 'account.reset_requested', undefined, tx);
      return { email, token: await this.tickets.issue(tx, 'password_reset', userId, '') };
    });
    if (!link) return;
    // After "#", so that the token reaches no server log
    await this.mail.send(
      link.email,
      'New password',
      `Somebody asked for a new password for "${String(r['username'])}". Open this link within 30 minutes. It works once:\n\n` +
        `${this.config.webOrigin}/sign-in/new-password#${link.token}\n\nWas this not you? Then do nothing: your password stays as it is.`
    );
  }

  /** Ends every session and removes passkeys and app passwords, because a stranger may have added one. The second factor stays. */
  async completeReset(body: unknown): Promise<void> {
    const { token, password } = NewPasswordSchema.parse(body);
    const expired = () => fail(HttpStatus.FORBIDDEN, 'LINK_EXPIRED', 'This link was used already or has expired. If you have just changed your password, sign in with the new one. Otherwise ask for a new link.');
    const known = await this.db.tx((tx) => this.tickets.peek(tx, 'password_reset', token));
    if (!known?.userId) return expired();
    const userId = known.userId;
    const hash = await hashPassword(password);
    await this.db.tx(async (tx) => {
      const { rowCount } = await tx.query('SELECT 1 FROM users WHERE id = $1 AND disabled_at IS NULL FOR NO KEY UPDATE', [userId]);
      if (!rowCount || !(await this.tickets.take(tx, 'password_reset', token))) return expired();
      await tx.query('UPDATE users SET password_hash = $2, password_given = FALSE WHERE id = $1', [userId, hash]);
      await tx.query('DELETE FROM passkeys WHERE user_id = $1', [userId]);
      await tx.query('DELETE FROM app_passwords WHERE user_id = $1', [userId]);
      await this.sessions.endOthers(tx, userId, null);
      // Locked codes stay locked: whoever reads the mail could otherwise go on guessing without end
      await this.audit.record(userId, 'account.password_reset', undefined, tx);
    });
    this.mail.tell(userId, 'Password changed', 'Your password was changed with a link sent to this address.');
  }
}
