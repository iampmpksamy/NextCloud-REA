import { Inject, Injectable } from '@nestjs/common';
import type { Job, JobKind } from '@dainas/shared-types';
import { conflict } from '../../common/errors';
import { Database } from '../../database/database.service';

type Row = Record<string, unknown>;
const iso = (v: unknown) => (v ? (v as Date).toISOString() : null);

function toJob(r: Row): Job {
  return {
    id: String(r['id']),
    kind: r['kind'] as JobKind,
    state: r['state'] as Job['state'],
    progress: (r['progress'] as string | null) ?? null,
    error: (r['error'] as string | null) ?? null,
    result: (r['result'] as Record<string, unknown> | null) ?? null,
    createdAt: iso(r['created_at'])!,
    finishedAt: iso(r['finished_at'])
  };
}

/** Hands work to the worker and shows how far it is. */
@Injectable()
export class JobsService {
  constructor(@Inject(Database) private readonly db: Database) {}

  /** One of a kind at a time. */
  async add(kind: JobKind, input: Record<string, unknown> = {}, createdBy: string | null = null): Promise<Job> {
    return this.db.tx(async (tx) => {
      await tx.query('LOCK TABLE jobs IN SHARE ROW EXCLUSIVE MODE');
      const { rowCount } = await tx.query(`SELECT 1 FROM jobs WHERE kind = $1 AND state IN ('queued', 'running')`, [kind]);
      if (rowCount) conflict('ALREADY_RUNNING', 'This is running already.');
      const { rows } = await tx.query('INSERT INTO jobs (kind, input, created_by) VALUES ($1, $2, $3) RETURNING *', [kind, input, createdBy]);
      return toJob(rows[0]!);
    });
  }

  async get(id: string): Promise<Job | null> {
    const [r] = await this.db.query('SELECT * FROM jobs WHERE id = $1', [id]);
    return r ? toJob(r) : null;
  }

  async active(kinds: JobKind[]): Promise<Job | null> {
    const [r] = await this.db.query(`SELECT * FROM jobs WHERE kind = ANY($1::text[]) AND state IN ('queued', 'running') ORDER BY created_at LIMIT 1`, [kinds]);
    return r ? toJob(r) : null;
  }
}
