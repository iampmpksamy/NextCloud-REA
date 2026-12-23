import { Inject, Injectable } from '@nestjs/common';
import type { AuditEvent } from '@dainas/shared-types';
import { Database, type Queryable } from '../../database/database.service';

/** Who did what. Never holds passwords, tokens or file content. */
@Injectable()
export class AuditService {
  constructor(@Inject(Database) private readonly db: Database) {}

  /** Pass the transaction of the action, so that neither exists without the other. */
  async record(userId: string | null, action: string, target?: string, tx?: Queryable): Promise<void> {
    await ((tx ?? this.db) as Queryable).query('INSERT INTO audit_events (user_id, username, action, target) VALUES ($1, (SELECT username FROM users WHERE id = $1), $2, $3)', [
      userId,
      action,
      target ?? null
    ]);
  }

  async cleanUp(): Promise<void> {
    await this.db.query("DELETE FROM audit_events WHERE at < NOW() - INTERVAL '1 year'");
  }

  async list(before: number | null, limit = 100): Promise<AuditEvent[]> {
    const rows = await this.db.query(
      `SELECT a.id, a.at, a.action, a.target, COALESCE(u.username, a.username) AS username FROM audit_events a LEFT JOIN users u ON u.id = a.user_id
       WHERE $1::bigint IS NULL OR a.id < $1 ORDER BY a.id DESC LIMIT $2`,
      [before, limit]
    );
    return rows.map((r) => ({
      id: Number(r['id']),
      at: (r['at'] as Date).toISOString(),
      user: (r['username'] as string | null) ?? null,
      action: String(r['action']),
      target: (r['target'] as string | null) ?? null
    }));
  }
}
