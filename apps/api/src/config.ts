import path from 'node:path';

export const APP_CONFIG = Symbol('APP_CONFIG');
export const APP_VERSION = '0.2.0-dev';

export interface AppConfig {
  nodeEnv: string;
  port: number;
  /** Address people open in the browser. */
  webOrigin: string;
  /** Empty: the standard PGHOST, PGUSER, PGPASSWORD and PGDATABASE variables are used. */
  databaseUrl: string;
  /** Holds every file. Must be backed up together with the database. */
  dataDir: string;
  sessionCookieName: string;
  sessionCookieSecure: boolean;
  trustProxyHops: number;
  rateLimitEnabled: boolean;
  apiDocsEnabled: boolean;
  /** Hosts in the own network that this server may call, for example a mail server. Exact names only. */
  allowedPrivateHosts: string[];
  /** Uploads are refused when less than this would stay free on the disk. */
  reservedDiskBytes: number;
  /**
   * Most that this version stores in total. There is no backup yet, so it must not become the only
   * home of real files. Not a setting on purpose; it goes when a restore has been proved (M03).
   */
  storageLimitBytes: number;
}

function flag(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  if (!raw) return fallback;
  // "1" or "yes" must not silently mean "off" for a protection.
  if (raw !== 'true' && raw !== 'false') throw new Error(`FATAL: ${name} must be true or false.`);
  return raw === 'true';
}

function whole(name: string, fallback: number, max = Number.MAX_SAFE_INTEGER): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) > max) throw new Error(`FATAL: ${name} must be a whole number up to ${max}.`);
  return Number(raw);
}

function required(name: string, value: string | undefined): string {
  if (!value?.trim()) throw new Error(`FATAL: ${name} must be set.`);
  return value.trim();
}

export function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const env = process.env;
  const nodeEnv = overrides.nodeEnv ?? env['NODE_ENV'] ?? 'development';
  const production = nodeEnv === 'production';
  const webOrigin = new URL(overrides.webOrigin ?? env['WEB_ORIGIN'] ?? 'http://localhost:4200').origin;
  return {
    nodeEnv,
    port: overrides.port ?? whole('API_PORT', 3000, 65_535),
    webOrigin,
    databaseUrl: env['PGHOST'] && !overrides.databaseUrl ? '' : required('DATABASE_URL', overrides.databaseUrl ?? env['DATABASE_URL']),
    dataDir: path.resolve(required('DATA_DIR', overrides.dataDir ?? env['DATA_DIR'])),
    sessionCookieName: overrides.sessionCookieName ?? 'dainas_sid',
    sessionCookieSecure: overrides.sessionCookieSecure ?? flag('SESSION_COOKIE_SECURE', production),
    trustProxyHops: overrides.trustProxyHops ?? whole('TRUST_PROXY_HOPS', 0, 10),
    rateLimitEnabled: overrides.rateLimitEnabled ?? flag('RATE_LIMIT_ENABLED', true),
    apiDocsEnabled: overrides.apiDocsEnabled ?? flag('API_DOCS_ENABLED', !production),
    allowedPrivateHosts:
      overrides.allowedPrivateHosts ?? (env['ALLOWED_PRIVATE_HOSTS'] ?? '').split(',').map((h) => h.trim()).filter(Boolean),
    reservedDiskBytes: overrides.reservedDiskBytes ?? whole('RESERVED_DISK_BYTES', 1024 ** 3),
    storageLimitBytes: overrides.storageLimitBytes ?? 5 * 1024 ** 3
  };
}
