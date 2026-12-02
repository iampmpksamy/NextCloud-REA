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
  type DiagnosticEvent,
  type ServerCapabilitiesSummary,
  type UserPreferences
} from '@dainas/shared-types';
import { API_RUNTIME_CONFIG, type ApiRuntimeConfig } from '../providers/runtime-config';

export interface StoredSessionRecord {
  sessionId: string;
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

export interface PendingLoginFlowRecord {
  flowId: string;
  serverUrl: string;
  loginUrl: string;
  pollEndpoint: string;
  pollToken: string;
  allowPrivateLan: boolean;
  expiresAt: string;
}

const DDL_SQL = `
CREATE TABLE IF NOT EXISTS server_connections (
  normalized_origin TEXT PRIMARY KEY,
  product_name TEXT NOT NULL,
  server_version TEXT NOT NULL,
  allow_private_lan BOOLEAN NOT NULL DEFAULT FALSE,
  last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pending_login_flows (
  flow_id TEXT PRIMARY KEY,
  server_url TEXT NOT NULL,
  login_url TEXT NOT NULL,
  poll_endpoint TEXT NOT NULL,
  poll_token TEXT NOT NULL,
  allow_private_lan BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS cloud_sessions (
  session_id TEXT PRIMARY KEY,
  server_url TEXT NOT NULL,
  server_product_name TEXT NOT NULL,
  server_version TEXT NOT NULL,
  user_id TEXT NOT NULL,
  login_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  email TEXT,
  quota_used_bytes BIGINT,
  quota_total_bytes BIGINT,
  auth_method TEXT NOT NULL,
  encrypted_secret TEXT NOT NULL,
  capabilities_json JSONB,
  allow_private_lan BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS user_preferences (
  user_scope_key TEXT PRIMARY KEY,
  theme TEXT NOT NULL DEFAULT 'system',
  density TEXT NOT NULL DEFAULT 'comfortable',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS diagnostic_events (
  id TEXT PRIMARY KEY,
  user_scope_key TEXT NOT NULL,
  event_type TEXT NOT NULL,
  target_origin TEXT NOT NULL,
  status_code INTEGER,
  latency_ms INTEGER NOT NULL,
  ok BOOLEAN NOT NULL,
  summary TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cloud_sessions_auth_method') THEN
    ALTER TABLE cloud_sessions ADD CONSTRAINT chk_cloud_sessions_auth_method CHECK (auth_method IN ('login_flow_v2', 'app_password', 'basic'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_cloud_sessions_expiry') THEN
    ALTER TABLE cloud_sessions ADD CONSTRAINT chk_cloud_sessions_expiry CHECK (expires_at > created_at);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_user_preferences_theme') THEN
    ALTER TABLE user_preferences ADD CONSTRAINT chk_user_preferences_theme CHECK (theme IN ('light', 'dark', 'system'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_user_preferences_density') THEN
    ALTER TABLE user_preferences ADD CONSTRAINT chk_user_preferences_density CHECK (density IN ('comfortable', 'compact'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_diagnostic_events_latency') THEN
    ALTER TABLE diagnostic_events ADD CONSTRAINT chk_diagnostic_events_latency CHECK (latency_ms >= 0);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_cloud_sessions_expires_at ON cloud_sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_diagnostic_events_scope_created ON diagnostic_events (user_scope_key, created_at DESC);
`;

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

  private readonly memSessions = new Map<string, StoredSessionRecord>();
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
          await this.pool.query(DDL_SQL);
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
        await candidate.query(DDL_SQL);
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
      `INSERT INTO pending_login_flows (flow_id, server_url, login_url, poll_endpoint, poll_token, allow_private_lan, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        flow.flowId,
        flow.serverUrl,
        flow.loginUrl,
        flow.pollEndpoint,
        flow.pollToken,
        flow.allowPrivateLan,
        flow.expiresAt
      ]
    );
    if (res !== null) {
      return;
    }
    this.memFlows.set(flow.flowId, flow);
  }

  async getPendingLoginFlow(flowId: string): Promise<PendingLoginFlowRecord | undefined> {
    const res = await this.runPgQuery(
      `SELECT flow_id, server_url, login_url, poll_endpoint, poll_token, allow_private_lan, expires_at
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
        pollToken: String(row['poll_token']),
        allowPrivateLan: Boolean(row['allow_private_lan']),
        expiresAt: new Date(String(row['expires_at'])).toISOString()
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
        session_id, server_url, server_product_name, server_version, user_id, login_name,
        display_name, email, quota_used_bytes, quota_total_bytes, auth_method, encrypted_secret,
        capabilities_json, allow_private_lan, created_at, expires_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [
        session.sessionId,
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
        session.expiresAt
      ]
    );
    if (res !== null) {
      return;
    }
    this.memSessions.set(session.sessionId, session);
  }

  async getSession(sessionId: string): Promise<StoredSessionRecord | undefined> {
    const res = await this.runPgQuery(
      `SELECT * FROM cloud_sessions WHERE session_id = $1 AND revoked_at IS NULL AND expires_at > NOW()`,
      [sessionId]
    );
    if (res !== null) {
      const row = res.rows[0];
      if (!row) return undefined;
      return {
        sessionId: String(row['session_id']),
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

    const rec = this.memSessions.get(sessionId);
    if (!rec || rec.revokedAt) return undefined;
    if (new Date(rec.expiresAt).getTime() <= Date.now()) {
      this.memSessions.delete(sessionId);
      return undefined;
    }
    return rec;
  }

  async revokeSession(sessionId: string): Promise<void> {
    const res = await this.runPgQuery(`UPDATE cloud_sessions SET revoked_at = NOW() WHERE session_id = $1`, [
      sessionId
    ]);
    if (res !== null) {
      return;
    }
    const existing = this.memSessions.get(sessionId);
    if (existing) {
      existing.revokedAt = new Date().toISOString();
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
