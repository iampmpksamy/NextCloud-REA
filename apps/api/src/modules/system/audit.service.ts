import { Inject, Injectable } from '@nestjs/common';
import type { AuditEvent, AuditFilter } from '@dainas/shared-types';
import { clientAddress } from '../../common/client-address';
import { Database, type Queryable } from '../../database/database.service';

const MAX_EXPORT = 50_000;
/** A spreadsheet would run a cell that begins like this. */
const cell = (value: string | null) => {
  const text = value ?? '';
  return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`;
};

/** Who did what. Never holds passwords, tokens or file content. */
@Injectable()
export class AuditService {
  constructor(@Inject(Database) private readonly db: Database) {}

  /** Pass the transaction of the action, so that neither exists without the other. */
  async record(userId: string | null, action: string, target?: string, tx?: Queryable): Promise<void> {
    await ((tx ?? this.db) as Queryable).query(
      `INSERT INTO audit_events (user_id, username, action, target, address)
       VALUES ($1, (SELECT username FROM users WHERE id = $1), $2, $3, $4)`,
      [userId, action, target ?? null, clientAddress.getStore() ?? null]
    );
  }

  async cleanUp(): Promise<void> {
    await this.db.query("DELETE FROM audit_events WHERE at < NOW() - INTERVAL '1 year'");
  }

  async list(filter: AuditFilter, limit = 100): Promise<AuditEvent[]> {
    const rows = await this.db.query(
      `SELECT * FROM (
         SELECT a.id, a.at, a.action, a.target, a.address, COALESCE(u.username, a.username) AS username,
           a.action LIKE '%.failed' AS failed
         FROM audit_events a LEFT JOIN users u ON u.id = a.user_id) e
       WHERE ($1::bigint IS NULL OR id < $1) AND ($2::text IS NULL OR action = $2) AND (NOT $3::boolean OR failed)
         AND ($4::text IS NULL OR POSITION(LOWER($4) IN LOWER(CONCAT_WS(' ', username, target, address))) > 0)
       ORDER BY id DESC LIMIT $5`,
      [filter.before ?? null, filter.action ?? null, filter.failed ?? false, filter.search ?? null, limit]
    );
    return rows.map((r) => ({
      id: Number(r['id']),
      at: (r['at'] as Date).toISOString(),
      user: (r['username'] as string | null) ?? null,
      action: String(r['action']),
      target: (r['target'] as string | null) ?? null,
      address: (r['address'] as string | null) ?? null,
      failed: Boolean(r['failed'])
    }));
  }

  async export(filter: AuditFilter): Promise<string> {
    const rows = await this.list(filter, MAX_EXPORT);
    const lines = rows.map((e) => [e.at, e.user, e.action, e.failed ? 'failed' : 'ok', e.target, e.address].map(cell).join(','));
    return ['time,person,action,result,target,address', ...lines, ''].join('\r\n');
  }
}
