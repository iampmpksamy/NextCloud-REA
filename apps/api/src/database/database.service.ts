import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  type OnApplicationShutdown
} from '@nestjs/common';
import { Pool, type PoolClient, type QueryResultRow } from 'pg';
import { redactString } from '@dainas/shared-types';
import { APP_CONFIG, type AppConfig } from '../config';
import { MIGRATIONS } from './migrations';
import { migrateUp } from './migrator';
import { copyBeforeUpgrade } from './snapshot';

const START_ATTEMPTS = 15;
/** Shared by every transaction. Whoever replaces the whole server holds it alone, after all others have finished. */
export const SERVER_GATE = 620_114_008;

/**
 * A program whose container or machine is gone may not say goodbye. Without these, the database would believe for two
 * hours that it is still there, and keep its locks: no new worker could begin. So the database asks, and gives up after 25 seconds.
 */
export const STILL_THERE = '-c tcp_keepalives_idle=10 -c tcp_keepalives_interval=5 -c tcp_keepalives_count=3';

/** Pool or open transaction. */
export type Queryable = Pick<PoolClient, 'query'>;

function isConnectivityError(err: unknown): boolean {
  const { code, message } = (err ?? {}) as { code?: unknown; message?: unknown };
  return (
    (typeof code === 'string' && (/^(08|57P)/.test(code) || /^(ECONN|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|EPIPE|EAI_)/.test(code))) ||
    (typeof message === 'string' && /Connection terminated|timeout exceeded|timeout expired|not queryable/i.test(message))
  );
}

@Injectable()
export class Database implements OnApplicationShutdown {
  private readonly logger = new Logger(Database.name);
  private readonly pool: Pool;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    this.pool = new Pool({ ...(config.databaseUrl ? { connectionString: config.databaseUrl } : {}), connectionTimeoutMillis: 4000, max: 15, options: STILL_THERE });
    this.pool.on('error', (err) => this.logger.error(`Connection lost: ${redactString(err.message)}`));
  }

  /** Waits for the database, brings the schema up to date, and stops the start if that fails. */
  async start(): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await this.pool.query('SELECT 1');
        break;
      } catch (err) {
        if (!isConnectivityError(err) || attempt >= START_ATTEMPTS) throw err;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    const old = await this.pool.query(`SELECT to_regclass('public.server_connections') AS t`);
    if (old.rows[0]?.t) {
      throw new Error(
        'FATAL: This database belongs to 6DAiNAS Cloud 0.1 or 0.2, which connected to another server. ' +
          'Use a new, empty database. Nothing was changed.'
      );
    }
    await migrateUp(this.pool, MIGRATIONS, copyBeforeUpgrade(this.config.dataDir, (text) => this.logger.log(text)));
  }

  /** For the backup, which needs whole connections and streams. */
  get connections(): Pool {
    return this.pool;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }

  async query<R extends QueryResultRow = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<R[]> {
    try {
      return (await this.pool.query<R>(sql, params)).rows;
    } catch (err) {
      throw this.translate(err);
    }
  }

  async tx<T>(work: (client: Queryable) => Promise<T>): Promise<T> {
    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch (err) {
      throw this.translate(err);
    }
    let broken = false;
    // Without a listener, a connection that breaks between two queries would end the whole process.
    const onError = (err: Error) => {
      broken = true;
      this.logger.error(`Connection lost: ${redactString(err.message)}`);
    };
    client.on('error', onError);
    try {
      await client.query(`BEGIN; SELECT pg_advisory_xact_lock_shared(${SERVER_GATE})`);
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {
        broken = true;
      });
      throw this.translate(err);
    } finally {
      client.removeListener('error', onError);
      client.release(broken);
    }
  }

  private translate(err: unknown): unknown {
    if (!isConnectivityError(err)) return err;
    this.logger.error(redactString(err instanceof Error ? err.message : 'Database unavailable'));
    return new ServiceUnavailableException({
      code: 'DATABASE_UNAVAILABLE',
      message: 'The server cannot reach its database. Try again in a moment.'
    });
  }
}
