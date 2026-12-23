import crypto from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
  type OnModuleDestroy,
  type OnModuleInit
} from '@nestjs/common';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import {
  redactString,
  type AuthMethod,
  type DeviceKind,
  type DiagnosticEvent,
  type ServerCapabilitiesSummary,
  type UserPreferences
} from '@dainas/shared-types';
import { API_RUNTIME_CONFIG, type ApiRuntimeConfig } from '../providers/runtime-config';
import { migrateUp } from './migrator';

/** The browser holds the token; the store only ever sees its hash. */
export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

/** How a request presented its token. Cookies open browser sessions, bearer tokens open devices. */
export type CredentialSource = 'cookie' | 'bearer';

export interface StoredSessionRecord {
  id: string;
  sessionHash: string;
  deviceKind: DeviceKind;
  deviceName: string;
  /** Groups the accounts signed in on one browser. Null for devices and after signing out. */
  browserHash: string | null;
  lastSeenAt: string;
  serverUrl: string;
  serverProductName: string;
  serverVersion: string;
  userId: string;
  loginName: string;
  displayName: string;
  email: string | null;
  quotaUsedBytes: number | null;
  quotaTotalBytes: number | null;
  authMethod: AuthMethod;
  encryptedSecret: string;
  capabilities?: ServerCapabilitiesSummary;
  allowPrivateLan: boolean;
  createdAt: string;
  expiresAt: string;
  revokedAt?: string;
}

/** An ended session whose upstream app password still has to be revoked. */
export interface PendingRevocation {
  session: StoredSessionRecord;
  attempts: number;
}

interface MemorySession {
  record: StoredSessionRecord;
  secretErased: boolean;
  attempts: number;
  nextRevocationAt: number;
}

/** Ended sessions are kept this long without their secret, for diagnostics. */
const ENDED_SESSION_RETENTION_DAYS = 30;
const TOUCH_INTERVAL_MS = 5 * 60_000;
/** A device stays signed in while it is used at least this often. */
export const DEVICE_LIFETIME_MS = 90 * 24 * 60 * 60_000;

/** Last-used account data plus whether its secret still waits for upstream revocation. */
export interface ListedSession {
  session: StoredSessionRecord;
  live: boolean;
  revocationPending: boolean;
}

export interface PendingLoginFlowRecord {
  flowId: string;
  serverUrl: string;
  loginUrl: string;
  pollEndpoint: string;
  encryptedPollToken: string;
  allowPrivateLan: boolean;
  expiresAt: string;
  /** Set when a desktop or mobile app is signing in instead of a browser. */
  deviceKind?: DeviceKind;
  deviceName?: string;
}


function isPgConnectivityError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  if (typeof code === 'string') {
    if (
      code.startsWith('08') ||
      code.startsWith('57P') ||
      code === 'ECONNREFUSED' ||
      code === 'ECONNRESET' ||
      code === 'ETIMEDOUT' ||
      code === 'ENOTFOUND' ||
      code === 'EHOSTUNREACH'
    ) {
      return true;
    }
  }
  const msg = (err as { message?: unknown }).message;
  return (
    typeof msg === 'string' &&
    /ECONNREFUSED|Connection terminated|terminating connection|timeout expired/i.test(msg)
  );
}

@Injectable()
export class MetadataStoreService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MetadataStoreService.name);
  private pool: Pool | null = null;
  private dbConnected = false;
  private connectPromise: Promise<Pool | null> | null = null;

  private readonly memSessions = new Map<string, MemorySession>();
  private readonly memFlows = new Map<string, PendingLoginFlowRecord>();
  private readonly memPrefs = new Map<string, UserPreferences>();
  private readonly memDiagnostics: Array<DiagnosticEvent & { userScopeKey: string }> = [];

  constructor(@Inject(API_RUNTIME_CONFIG) private readonly config: ApiRuntimeConfig) {}

  private isPostgresConfigured(): boolean {
    return Boolean(this.config.databaseUrl);
  }

  private async runPgQuery<R extends QueryResultRow = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<R> | null> {
    const db = await this.ensureDbReady();
    if (!db) {
      return null;
    }
    try {
      const res = await db.query<R>(sql, params);
      this.dbConnected = true;
      return res;
    } catch (err) {
      if (isPgConnectivityError(err)) {
        this.dbConnected = false;
        this.logger.error(
          `PostgreSQL query failed (fail-closed): ${
            err instanceof Error ? redactString(err.message) : 'Connection error'
          }`
        );
        throw new ServiceUnavailableException({
          code: 'DATABASE_UNAVAILABLE',
          message: 'PostgreSQL metadata store is configured but unavailable.'
        });
      }
      throw err;
    }
  }

  private async ensureDbReady(): Promise<Pool | null> {
    if (!this.isPostgresConfigured()) {
      return null;
    }
    if (this.pool && this.dbConnected) {
      return this.pool;
    }
    const connectedPool = await this.connectPostgresPool();
    if (!connectedPool) {
      throw new ServiceUnavailableException({
        code: 'DATABASE_UNAVAILABLE',
        message: 'PostgreSQL metadata store is configured but unavailable.'
      });
    }
    return connectedPool;
  }

  private async connectPostgresPool(): Promise<Pool | null> {
    if (!this.config.databaseUrl) {
      return null;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    this.connectPromise = (async () => {
      if (this.pool) {
        try {
          await migrateUp(this.pool);
          this.dbConnected = true;
          return this.pool;
        } catch (err) {
          this.dbConnected = false;
          this.logger.error(
            `PostgreSQL reconnect ping failed (fail-closed): ${
              err instanceof Error ? redactString(err.message) : 'Connection error'
            }`
          );
          return null;
        }
      }

      const candidate = new Pool({
        connectionString: this.config.databaseUrl,
        connectionTimeoutMillis: 4000
      });
      candidate.on('error', (err) => {
        this.dbConnected = false;
        this.logger.error(`PostgreSQL pool connection error: ${redactString(err.message)}`);
      });

      try {
        await migrateUp(candidate);
        this.pool = candidate;
        this.dbConnected = true;
        return candidate;
      } catch (err) {
        this.dbConnected = false;
        this.pool = null;
        await candidate.end().catch(() => undefined);
        this.logger.error(
          `PostgreSQL initialization failed (fail-closed, no silent fallback): ${
            err instanceof Error ? redactString(err.message) : 'Connection error'
          }`
        );
        return null;
      }
    })().finally(() => {
      this.connectPromise = null;
    });

    return this.connectPromise;
  }

  async onModuleInit(): Promise<void> {
    if (!this.config.databaseUrl) {
      return;
    }
    await this.connectPostgresPool();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
      this.dbConnected = false;
    }
  }

  getDatabaseStatus(): { mode: 'postgres' | 'memory'; connected: boolean } {
    if (this.isPostgresConfigured()) {
      return {
        mode: 'postgres',
        connected: Boolean(this.pool && this.dbConnected)
      };
    }
    return {
      mode: 'memory',
      connected: true
    };
  }

  async checkDatabaseHealth(): Promise<{ mode: 'postgres' | 'memory'; connected: boolean }> {
    if (!this.isPostgresConfigured()) {
      return { mode: 'memory', connected: true };
    }
    const db = await this.connectPostgresPool();
    if (!db) {
      return { mode: 'postgres', connected: false };
    }
    try {
      await db.query('SELECT 1');
      this.dbConnected = true;
      return { mode: 'postgres', connected: true };
    } catch {
      this.dbConnected = false;
      return { mode: 'postgres', connected: false };
    }
  }

  async upsertServerConnection(
    normalizedOrigin: string,
    productName: string,
    serverVersion: string,
    allowPrivateLan: boolean
  ): Promise<void> {
    await this.runPgQuery(
      `INSERT INTO server_connections (normalized_origin, product_name, server_version, allow_private_lan, last_checked_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (normalized_origin)
       DO UPDATE SET product_name = EXCLUDED.product_name, server_version = EXCLUDED.server_version, allow_private_lan = EXCLUDED.allow_private_lan, last_checked_at = NOW()`,
      [normalizedOrigin, productName, serverVersion, allowPrivateLan]
    );
  }

  async savePendingLoginFlow(flow: PendingLoginFlowRecord): Promise<void> {
    const res = await this.runPgQuery(
      `INSERT INTO pending_login_flows (flow_id, server_url, login_url, poll_endpoint, encrypted_poll_token, allow_private_lan, expires_at, device_kind, device_name)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        flow.flowId,
        flow.serverUrl,
        flow.loginUrl,
        flow.pollEndpoint,
        flow.encryptedPollToken,
        flow.allowPrivateLan,
        flow.expiresAt,
        flow.deviceKind ?? null,
        flow.deviceName ?? null
      ]
    );
    if (res !== null) {
      return;
    }
    this.memFlows.set(flow.flowId, flow);
  }

  async getPendingLoginFlow(flowId: string): Promise<PendingLoginFlowRecord | undefined> {
    const res = await this.runPgQuery(
      `SELECT flow_id, server_url, login_url, poll_endpoint, encrypted_poll_token, allow_private_lan, expires_at, device_kind, device_name
       FROM pending_login_flows WHERE flow_id = $1`,
      [flowId]
    );
    if (res !== null) {
      const row = res.rows[0];
      if (!row) return undefined;
      return {
        flowId: String(row['flow_id']),
        serverUrl: String(row['server_url']),
        loginUrl: String(row['login_url']),
        pollEndpoint: String(row['poll_endpoint']),
        encryptedPollToken: String(row['encrypted_poll_token']),
        allowPrivateLan: Boolean(row['allow_private_lan']),
        expiresAt: new Date(String(row['expires_at'])).toISOString(),
        deviceKind: (row['device_kind'] as DeviceKind | null) ?? undefined,
        deviceName: (row['device_name'] as string | null) ?? undefined
      };
    }
    return this.memFlows.get(flowId);
  }

  async deletePendingLoginFlow(flowId: string): Promise<void> {
    const res = await this.runPgQuery(`DELETE FROM pending_login_flows WHERE flow_id = $1`, [flowId]);
    if (res !== null) {
      return;
    }
    this.memFlows.delete(flowId);
  }

  async saveSession(session: StoredSessionRecord): Promise<void> {
    const res = await this.runPgQuery(
      `INSERT INTO cloud_sessions (
        session_hash, server_url, server_product_name, server_version, user_id, login_name,
        display_name, email, quota_used_bytes, quota_total_bytes, auth_method, encrypted_secret,
        capabilities_json, allow_private_lan, created_at, expires_at,
        id, device_kind, device_name, browser_hash, last_seen_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
      [
        session.sessionHash,
        session.serverUrl,
        session.serverProductName,
        session.serverVersion,
        session.userId,
        session.loginName,
        session.displayName,
        session.email,
        session.quotaUsedBytes,
        session.quotaTotalBytes,
        session.authMethod,
        session.encryptedSecret,
        session.capabilities ? JSON.stringify(session.capabilities) : null,
        session.allowPrivateLan,
        session.createdAt,
        session.expiresAt,
        session.id,
        session.deviceKind,
        session.deviceName,
        session.browserHash,
        session.lastSeenAt
      ]
    );
    if (res !== null) {
      return;
    }
    this.memSessions.set(session.sessionHash, {
      record: session,
      secretErased: false,
      attempts: 0,
      nextRevocationAt: 0
    });
  }

  async getSession(token: string, source: CredentialSource): Promise<StoredSessionRecord | undefined> {
    const sessionHash = hashSessionToken(token);
    const res = await this.runPgQuery(
      `SELECT * FROM cloud_sessions WHERE session_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()`,
      [sessionHash]
    );
    let session: StoredSessionRecord | undefined;
    if (res !== null) {
      session = res.rows[0] && this.toSessionRecord(res.rows[0]);
    } else {
      const mem = this.memSessions.get(sessionHash);
      session = mem && this.isLive(mem) ? mem.record : undefined;
    }
    if (!session || (session.deviceKind === 'web') !== (source === 'cookie')) return undefined;
    if (Date.now() - new Date(session.lastSeenAt).getTime() > TOUCH_INTERVAL_MS) await this.touch(session);
    return session;
  }

  /** Records use, and keeps a device that is in use signed in. Browser sessions have a fixed end. */
  private async touch(session: StoredSessionRecord): Promise<void> {
    const now = Date.now();
    session.lastSeenAt = new Date(now).toISOString();
    if (session.deviceKind !== 'web') session.expiresAt = new Date(now + DEVICE_LIFETIME_MS).toISOString();
    await this.runPgQuery(
      `UPDATE cloud_sessions SET last_seen_at = $2, expires_at = $3 WHERE session_hash = $1 AND revoked_at IS NULL`,
      [session.sessionHash, session.lastSeenAt, session.expiresAt]
    );
  }

  private isLive(mem: MemorySession): boolean {
    return !mem.record.revokedAt && new Date(mem.record.expiresAt).getTime() > Date.now();
  }

  private async listSessions(where: string, params: string[], inMemory: (r: StoredSessionRecord) => boolean) {
    const res = await this.runPgQuery(
      `SELECT *, (revoked_at IS NULL AND expires_at > NOW()) AS live FROM cloud_sessions
       WHERE ${where} ORDER BY last_seen_at DESC LIMIT 200`,
      params
    );
    if (res !== null) {
      return res.rows.map((row): ListedSession => {
        const live = Boolean(row['live']);
        return { session: this.toSessionRecord(row), live, revocationPending: !live && row['encrypted_secret'] !== null };
      });
    }
    return [...this.memSessions.values()]
      .filter((m) => inMemory(m.record))
      .map((m): ListedSession => {
        const live = this.isLive(m);
        return { session: m.record, live, revocationPending: !live && !m.secretErased };
      })
      .sort((a, b) => b.session.lastSeenAt.localeCompare(a.session.lastSeenAt));
  }

  /** Every browser and device of one account. */
  listAccountSessions(account: Pick<StoredSessionRecord, 'serverUrl' | 'userId'>): Promise<ListedSession[]> {
    return this.listSessions(
      'server_url = $1 AND user_id = $2',
      [account.serverUrl, account.userId],
      (r) => r.serverUrl === account.serverUrl && r.userId === account.userId
    );
  }

  /** Every account signed in on one browser, including those whose session ran out. */
  listBrowserSessions(browserHash: string): Promise<ListedSession[]> {
    return this.listSessions('browser_hash = $1', [browserHash], (r) => r.browserHash === browserHash);
  }

  /** Gives a live session of this browser a new token. Returns nothing if it is not one of them. */
  async rotateSessionToken(
    id: string,
    browserHash: string,
    newToken: string
  ): Promise<StoredSessionRecord | undefined> {
    const newHash = hashSessionToken(newToken);
    const res = await this.runPgQuery(
      `UPDATE cloud_sessions SET session_hash = $3, last_seen_at = NOW()
       WHERE id = $1 AND browser_hash = $2 AND revoked_at IS NULL AND expires_at > NOW() RETURNING *`,
      [id, browserHash, newHash]
    );
    if (res !== null) return res.rows[0] && this.toSessionRecord(res.rows[0]);
    const mem = [...this.memSessions.values()].find(
      (m) => m.record.id === id && m.record.browserHash === browserHash && this.isLive(m)
    );
    if (!mem) return undefined;
    this.memSessions.delete(mem.record.sessionHash);
    mem.record.sessionHash = newHash;
    mem.record.lastSeenAt = new Date().toISOString();
    this.memSessions.set(newHash, mem);
    return mem.record;
  }

  /** Takes a session off the account menu of its browser. */
  async detachFromBrowser(sessionHash: string): Promise<void> {
    const res = await this.runPgQuery(`UPDATE cloud_sessions SET browser_hash = NULL WHERE session_hash = $1`, [
      sessionHash
    ]);
    const mem = res === null ? this.memSessions.get(sessionHash) : undefined;
    if (mem) mem.record.browserHash = null;
  }

  private toSessionRecord(row: Record<string, unknown>): StoredSessionRecord {
    return {
      id: String(row['id']),
      sessionHash: String(row['session_hash']),
      deviceKind: row['device_kind'] as DeviceKind,
      deviceName: String(row['device_name']),
      browserHash: row['browser_hash'] ? String(row['browser_hash']) : null,
      lastSeenAt: new Date(String(row['last_seen_at'])).toISOString(),
      serverUrl: String(row['server_url']),
      serverProductName: String(row['server_product_name']),
      serverVersion: String(row['server_version']),
      userId: String(row['user_id']),
      loginName: String(row['login_name']),
      displayName: String(row['display_name']),
      email: row['email'] ? String(row['email']) : null,
      quotaUsedBytes: row['quota_used_bytes'] != null ? Number(row['quota_used_bytes']) : null,
      quotaTotalBytes: row['quota_total_bytes'] != null ? Number(row['quota_total_bytes']) : null,
      authMethod: row['auth_method'] as AuthMethod,
      encryptedSecret: String(row['encrypted_secret']),
      capabilities: (row['capabilities_json'] as ServerCapabilitiesSummary | null) ?? undefined,
      allowPrivateLan: Boolean(row['allow_private_lan']),
      createdAt: new Date(String(row['created_at'])).toISOString(),
      expiresAt: new Date(String(row['expires_at'])).toISOString()
    };
  }

  /** Ends the session at once. The secret stays only until the upstream app password is revoked. */
  async endSession(sessionHash: string): Promise<void> {
    const res = await this.runPgQuery(
      `UPDATE cloud_sessions
       SET revoked_at = COALESCE(revoked_at, NOW()), next_revocation_at = NOW() + INTERVAL '1 minute'
       WHERE session_hash = $1`,
      [sessionHash]
    );
    if (res !== null) return;
    const mem = this.memSessions.get(sessionHash);
    if (mem) {
      mem.record.revokedAt ??= new Date().toISOString();
      mem.nextRevocationAt = Date.now() + 60_000;
    }
  }

  async eraseSessionSecret(sessionHash: string): Promise<void> {
    const res = await this.runPgQuery(
      `UPDATE cloud_sessions
       SET revoked_at = COALESCE(revoked_at, NOW()), encrypted_secret = NULL, next_revocation_at = NULL
       WHERE session_hash = $1`,
      [sessionHash]
    );
    if (res !== null) return;
    const mem = this.memSessions.get(sessionHash);
    if (mem) {
      mem.record.revokedAt ??= new Date().toISOString();
      mem.record.encryptedSecret = '';
      mem.secretErased = true;
    }
  }

  /**
   * Takes ended or expired sessions whose secret is still stored. Each one is pushed back
   * (2, 4, 8 … minutes) as it is taken, so parallel processes and crashes cannot repeat it at once.
   */
  async claimPendingRevocations(limit = 20): Promise<PendingRevocation[]> {
    const res = await this.runPgQuery(
      `UPDATE cloud_sessions
       SET revocation_attempts = revocation_attempts + 1,
           next_revocation_at = NOW() + INTERVAL '1 minute' * POWER(2, LEAST(revocation_attempts + 1, 10))
       WHERE session_hash IN (
         SELECT session_hash FROM cloud_sessions
         WHERE encrypted_secret IS NOT NULL
           AND (revoked_at IS NOT NULL OR expires_at <= NOW())
           AND (next_revocation_at IS NULL OR next_revocation_at <= NOW())
         ORDER BY expires_at LIMIT $1 FOR UPDATE SKIP LOCKED
       )
       RETURNING *`,
      [limit]
    );
    if (res !== null) {
      return res.rows.map((row) => ({
        session: this.toSessionRecord(row),
        attempts: Number(row['revocation_attempts'])
      }));
    }
    const now = Date.now();
    return [...this.memSessions.values()]
      .filter(
        (m) =>
          !m.secretErased &&
          (m.record.revokedAt || new Date(m.record.expiresAt).getTime() <= now) &&
          m.nextRevocationAt <= now
      )
      .slice(0, limit)
      .map((m) => {
        m.attempts += 1;
        m.nextRevocationAt = now + 60_000 * 2 ** Math.min(m.attempts, 10);
        return { session: m.record, attempts: m.attempts };
      });
  }

  /** Removes unfinished sign-ins that ran out, and ended sessions past their retention. */
  async purgeExpired(): Promise<void> {
    const res = await this.runPgQuery(`DELETE FROM pending_login_flows WHERE expires_at <= NOW()`);
    if (res !== null) {
      await this.runPgQuery(
        `DELETE FROM cloud_sessions
         WHERE encrypted_secret IS NULL AND revoked_at < NOW() - INTERVAL '1 day' * $1`,
        [ENDED_SESSION_RETENTION_DAYS]
      );
      return;
    }
    const now = Date.now();
    for (const [id, flow] of this.memFlows) {
      if (new Date(flow.expiresAt).getTime() <= now) this.memFlows.delete(id);
    }
    for (const [hash, mem] of this.memSessions) {
      const ended = new Date(mem.record.revokedAt ?? 0).getTime();
      if (mem.secretErased && ended < now - ENDED_SESSION_RETENTION_DAYS * 86_400_000) {
        this.memSessions.delete(hash);
      }
    }
  }

  async getPreferences(userScopeKey: string): Promise<UserPreferences> {
    const res = await this.runPgQuery(
      `SELECT theme, density, updated_at FROM user_preferences WHERE user_scope_key = $1`,
      [userScopeKey]
    );
    if (res !== null) {
      const row = res.rows[0];
      if (row) {
        return {
          theme: row['theme'] as UserPreferences['theme'],
          density: row['density'] as UserPreferences['density'],
          updatedAt: new Date(String(row['updated_at'])).toISOString()
        };
      }
      return {
        theme: 'system',
        density: 'comfortable'
      };
    }
    return (
      this.memPrefs.get(userScopeKey) ?? {
        theme: 'system',
        density: 'comfortable'
      }
    );
  }

  async setPreferences(userScopeKey: string, prefs: UserPreferences): Promise<UserPreferences> {
    const saved: UserPreferences = {
      theme: prefs.theme,
      density: prefs.density,
      updatedAt: new Date().toISOString()
    };
    const res = await this.runPgQuery(
      `INSERT INTO user_preferences (user_scope_key, theme, density, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (user_scope_key)
       DO UPDATE SET theme = EXCLUDED.theme, density = EXCLUDED.density, updated_at = NOW()`,
      [userScopeKey, saved.theme, saved.density]
    );
    if (res !== null) {
      return saved;
    }
    this.memPrefs.set(userScopeKey, saved);
    return saved;
  }

  async recordDiagnostic(userScopeKey: string, event: DiagnosticEvent): Promise<void> {
    const clean: DiagnosticEvent = {
      ...event,
      targetOrigin: redactString(event.targetOrigin),
      summary: redactString(event.summary)
    };
    const res = await this.runPgQuery(
      `INSERT INTO diagnostic_events (id, user_scope_key, event_type, target_origin, status_code, latency_ms, ok, summary, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        clean.id,
        userScopeKey,
        clean.eventType,
        clean.targetOrigin,
        clean.statusCode,
        clean.latencyMs,
        clean.ok,
        clean.summary,
        clean.createdAt
      ]
    );
    if (res !== null) {
      return;
    }
    this.memDiagnostics.unshift({ ...clean, userScopeKey });
    if (this.memDiagnostics.length > 100) {
      this.memDiagnostics.length = 100;
    }
  }

  async getRecentDiagnostics(userScopeKey: string, limit = 20): Promise<DiagnosticEvent[]> {
    const res = await this.runPgQuery(
      `SELECT id, event_type, target_origin, status_code, latency_ms, ok, summary, created_at
       FROM diagnostic_events WHERE user_scope_key = $1 ORDER BY created_at DESC LIMIT $2`,
      [userScopeKey, limit]
    );
    if (res !== null) {
      return res.rows.map((r) => ({
        id: String(r['id']),
        eventType: String(r['event_type']),
        targetOrigin: String(r['target_origin']),
        statusCode: r['status_code'] != null ? Number(r['status_code']) : null,
        latencyMs: Number(r['latency_ms']),
        ok: Boolean(r['ok']),
        summary: String(r['summary']),
        createdAt: new Date(String(r['created_at'])).toISOString()
      }));
    }
    return this.memDiagnostics
      .filter((ev) => ev.userScopeKey === userScopeKey)
      .slice(0, limit)
      .map(({ userScopeKey: _ignored, ...rest }) => rest);
  }
}
