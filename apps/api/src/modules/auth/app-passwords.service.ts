import { Inject, Injectable } from '@nestjs/common';
import { type AppOpens, type AppPassword, CreateAppPasswordSchema, type NewAppPassword } from '@dainas/shared-types';
import { hashToken, readableCode } from '../../common/crypto.util';
import { conflict, notFound } from '../../common/errors';
import { Database } from '../../database/database.service';
import { MailService } from '../mail/mail.service';
import { AuditService } from '../system/audit.service';
import { type ActiveSession, SessionsService } from './sessions.service';

const MOST = 50;
type Row = Record<string, unknown>;
const toAppPassword = (r: Row): AppPassword => ({
  id: String(r['id']),
  name: String(r['name']),
  opens: r['opens'] as AppOpens,
  createdAt: (r['created_at'] as Date).toISOString(),
  lastUsedAt: r['last_used_at'] ? (r['last_used_at'] as Date).toISOString() : null
});
/** Typed by hand into some programs: neither the case nor the lines between the groups matter. */
const plain = (password: string) => password.replace(/[\s-]/g, '').toUpperCase();

/**
 * For programs that use an open standard and know only a name and a password. The password of the account never works
 * there: it could not be taken back from one program alone, and would go around the second factor.
 */
@Injectable()
export class AppPasswordsService {
  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  async list(userId: string): Promise<AppPassword[]> {
    return (await this.db.query('SELECT * FROM app_passwords WHERE user_id = $1 ORDER BY created_at DESC, id', [userId])).map(toAppPassword);
  }

  async create(session: ActiveSession, body: unknown): Promise<NewAppPassword> {
    const { name, opens } = CreateAppPasswordSchema.parse(body);
    // 24 signs out of 30: 117 random bits, so a fast hash is enough, as for sessions
    const password = readableCode(6);
    const made = await this.db.tx(async (tx) => {
      await this.sessions.hold(tx, session);
      const { rows: count } = await tx.query('SELECT COUNT(*) AS n FROM app_passwords WHERE user_id = $1', [session.userId]);
      if (Number(count[0]!['n']) >= MOST) conflict('TOO_MANY_APP_PASSWORDS', 'Remove an app password first.');
      const { rows } = await tx.query('INSERT INTO app_passwords (user_id, name, password_hash, opens) VALUES ($1, $2, $3, $4) RETURNING *', [session.userId, name, hashToken(plain(password)), opens]);
      await this.audit.record(session.userId, 'account.app_password_added', name, tx);
      return toAppPassword(rows[0] as Row);
    });
    this.mail.tell(session.userId, 'App password added', `The app password "${name}" can now open ${opens === 'files' ? 'your files' : 'your calendars, tasks and contacts'}. Was this not you? Change your password in Settings and remove all app passwords.`);
    return { ...made, password };
  }

  /** Its locks go with it. */
  async remove(session: ActiveSession, id: string): Promise<void> {
    await this.db.tx(async (tx) => {
      await this.sessions.hold(tx, session);
      const { rows } = await tx.query('DELETE FROM app_passwords WHERE id = $1 AND user_id = $2 RETURNING name', [id, session.userId]);
      if (!rows[0]) notFound('This app password does not exist any more.');
      await this.audit.record(session.userId, 'account.app_password_removed', String(rows[0]['name']), tx);
    });
  }

  /** Something long has begun with it. Was it removed meanwhile? */
  async stillWorks(id: string): Promise<boolean> {
    const rows = await this.db.query('SELECT 1 FROM app_passwords a JOIN users u ON u.id = a.user_id WHERE a.id = $1 AND u.disabled_at IS NULL AND NOT u.password_given', [id]);
    return rows.length > 0;
  }

  async signIn(username: string, password: string): Promise<{ id: string; userId: string; opens: AppOpens } | undefined> {
    const [r] = await this.db.query(
      `SELECT a.id, a.user_id, a.opens, a.last_used_at IS NULL OR a.last_used_at < NOW() - INTERVAL '5 minutes' AS stale
       FROM app_passwords a JOIN users u ON u.id = a.user_id WHERE a.password_hash = $1 AND LOWER(u.username) = LOWER($2) AND u.disabled_at IS NULL AND NOT u.password_given`,
      [hashToken(plain(password)), username.trim()]
    );
    if (!r) return undefined;
    if (r['stale']) await this.db.query('UPDATE app_passwords SET last_used_at = NOW() WHERE id = $1', [r['id']]);
    return { id: String(r['id']), userId: String(r['user_id']), opens: r['opens'] as AppOpens };
  }
}
