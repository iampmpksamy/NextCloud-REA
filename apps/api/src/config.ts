import path from 'node:path';

export const APP_CONFIG = Symbol('APP_CONFIG');
export const APP_VERSION = '0.3.0-dev';

export interface AppConfig {
  nodeEnv: string;
  port: number;
  /** Address people open in the browser. */
  webOrigin: string;
  databaseUrl: string;
  /** Holds every file. Must be backed up together with the database. */
  dataDir: string;
  sessionCookieName: string;
  sessionCookieSecure: boolean;
  trustProxyHops: number;
  rateLimitEnabled: boolean;
  apiDocsEnabled: boolean;
  /** Uploads are refused when less than this would stay free on the disk. */
  reservedDiskBytes: number;
}

function flag(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  return raw ? raw === 'true' : fallback;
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
    port: overrides.port ?? Number.parseInt(env['API_PORT'] ?? '3000', 10),
    webOrigin,
    databaseUrl: required('DATABASE_URL', overrides.databaseUrl ?? env['DATABASE_URL']),
    dataDir: path.resolve(required('DATA_DIR', overrides.dataDir ?? env['DATA_DIR'])),
    sessionCookieName: overrides.sessionCookieName ?? 'dainas_sid',
    sessionCookieSecure: overrides.sessionCookieSecure ?? flag('SESSION_COOKIE_SECURE', production),
    trustProxyHops: overrides.trustProxyHops ?? Number.parseInt(env['TRUST_PROXY_HOPS'] ?? '0', 10),
    rateLimitEnabled: overrides.rateLimitEnabled ?? flag('RATE_LIMIT_ENABLED', true),
    apiDocsEnabled: overrides.apiDocsEnabled ?? flag('API_DOCS_ENABLED', !production),
    reservedDiskBytes:
      overrides.reservedDiskBytes ?? Number.parseInt(env['RESERVED_DISK_BYTES'] ?? String(1024 ** 3), 10)
  };
}
