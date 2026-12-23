import { Inject, Injectable } from '@nestjs/common';
import { hashToken, newToken } from '../../common/crypto.util';
import { Database, type Queryable } from '../../database/database.service';

export type TicketKind =
  | 'second_factor'
  | 'first_password'
  | 'second_factor_setup'
  | 'recovery_codes'
  | 'passkey'
  | 'passkey_setup'
  | 'password_reset'
  | 'email'
  | 'mail_test';

export interface Ticket {
  hash: string;
  userId: string | null;
  data: string;
}

const MINUTES: Record<TicketKind, number> = {
  second_factor: 10,
  first_password: 15,
  second_factor_setup: 30,
  recovery_codes: 30,
  passkey: 5,
  passkey_setup: 10,
  password_reset: 30,
  email: 30,
  mail_test: 30
};

/**
 * Something that was begun and is finished once. The client holds the token, the database its hash.
 * Whoever changes a person locks the person first and the ticket second, so that nobody waits in a circle.
 */
@Injectable()
export class TicketsService {
  constructor(@Inject(Database) private readonly db: Database) {}

  async issue(q: Queryable, kind: TicketKind, userId: string | null, data: string, token = newToken('tkt')): Promise<string> {
    await q.query(
      `INSERT INTO tickets (token_hash, kind, user_id, data, expires_at)
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '${MINUTES[kind]} minutes')
       ON CONFLICT (token_hash) DO UPDATE SET data = EXCLUDED.data, expires_at = EXCLUDED.expires_at`,
      [hashToken(token), kind, userId, data]
    );
    return token;
  }

  /** Looks without taking it. */
  async peek(q: Queryable, kind: TicketKind, token: string): Promise<Ticket | undefined> {
    const { rows } = await q.query(
      'SELECT token_hash, user_id, data FROM tickets WHERE token_hash = $1 AND kind = $2 AND expires_at > NOW()',
      [hashToken(token), kind]
    );
    const r = rows[0];
    return r && { hash: String(r['token_hash']), userId: (r['user_id'] as string | null) ?? null, data: String(r['data']) };
  }

  /** Takes it. Only one caller gets it, however many try at the same moment. */
  async take(q: Queryable, kind: TicketKind, token: string): Promise<Ticket | undefined> {
    const { rows } = await q.query(
      'DELETE FROM tickets WHERE token_hash = $1 AND kind = $2 AND expires_at > NOW() RETURNING token_hash, user_id, data',
      [hashToken(token), kind]
    );
    const r = rows[0];
    return r && { hash: String(r['token_hash']), userId: (r['user_id'] as string | null) ?? null, data: String(r['data']) };
  }

  async drop(q: Queryable, kind: TicketKind, userId: string | null): Promise<void> {
    await q.query('DELETE FROM tickets WHERE kind = $1 AND user_id IS NOT DISTINCT FROM $2', [kind, userId]);
  }

  async cleanUp(): Promise<void> {
    await this.db.query('DELETE FROM tickets WHERE expires_at <= NOW()');
  }
}
