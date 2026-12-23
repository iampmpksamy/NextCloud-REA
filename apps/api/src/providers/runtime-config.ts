import crypto from 'node:crypto';
import type { CloudStorageProvider, ProviderRequestPolicy } from '@dainas/cloud-sdk';
import { ProviderNetworkError } from '@dainas/nextcloud-provider';

export const CLOUD_STORAGE_PROVIDER = Symbol('CLOUD_STORAGE_PROVIDER');
export const API_RUNTIME_CONFIG = Symbol('API_RUNTIME_CONFIG');

const EXAMPLE_PLACEHOLDER_KEY =
  'dev-only-replace-with-64-char-random-hex-key-before-deployment!!';

export interface ApiRuntimeConfig {
  nodeEnv: string;
  port: number;
  webOrigin: string;
  databaseUrl?: string;
  sessionEncryptionKey: string;
  sessionCookieName: string;
  sessionCookieSecure: boolean;
  allowPrivateLanServers: boolean;
  allowInsecureHttpLan: boolean;
  requestTimeoutMs: number;
  maxResponseBytes: number;
  /** Optional address offered on the connect page. Empty: nothing is suggested. */
  suggestedReferenceServerUrl: string;
  /** Number of reverse proxies in front of the API whose X-Forwarded-For entry is trusted. */
  trustProxyHops: number;
  rateLimitEnabled: boolean;
  apiDocsEnabled: boolean;
}

function envFlag(name: string, fallback: boolean): boolean {
  const raw = process.env[name]?.trim().toLowerCase();
  return raw ? raw === 'true' : fallback;
}

export function loadApiRuntimeConfig(overrides: Partial<ApiRuntimeConfig> = {}): ApiRuntimeConfig {
  const nodeEnv = overrides.nodeEnv ?? process.env['NODE_ENV'] ?? 'development';
  const rawKey = (overrides.sessionEncryptionKey ?? process.env['SESSION_ENCRYPTION_KEY'])?.trim();

  if (rawKey === EXAMPLE_PLACEHOLDER_KEY && nodeEnv !== 'test') {
    throw new Error(
      'FATAL: Replace the example SESSION_ENCRYPTION_KEY placeholder from .env.example before running the server.'
    );
  }

  if (nodeEnv === 'production' || nodeEnv === 'staging') {
    if (!rawKey || rawKey.length < 32) {
      throw new Error(
        `FATAL: SESSION_ENCRYPTION_KEY must be set to a strong unique secret (>= 32 chars) when NODE_ENV=${nodeEnv}.`
      );
    }
  }

  if (nodeEnv === 'production' && !/^[0-9a-f]{64}$/i.test(rawKey ?? '')) {
    throw new Error(
      'FATAL: SESSION_ENCRYPTION_KEY must be 32 random bytes as 64 hex characters in production (openssl rand -hex 32).'
    );
  }

  const deployed = nodeEnv === 'production' || nodeEnv === 'staging';
  const databaseUrl = overrides.databaseUrl ?? (process.env['DATABASE_URL']?.trim() || undefined);
  if (deployed && !databaseUrl) {
    throw new Error(
      `FATAL: DATABASE_URL must be set when NODE_ENV=${nodeEnv}. The in-memory store loses every session on restart.`
    );
  }

  let sessionEncryptionKey: string;
  if (rawKey && rawKey.length >= 16) {
    sessionEncryptionKey = rawKey;
  } else {
    if (nodeEnv !== 'test') {
      console.warn(
        '[6DAiNAS Security Warning] SESSION_ENCRYPTION_KEY is missing or < 16 chars; generating an ephemeral key for this process only.'
      );
    }
    sessionEncryptionKey = crypto.randomBytes(32).toString('hex');
  }

  return {
    nodeEnv,
    port: overrides.port ?? Number.parseInt(process.env['API_PORT'] ?? '3000', 10),
    webOrigin: overrides.webOrigin ?? process.env['WEB_ORIGIN'] ?? 'http://localhost:4200',
    databaseUrl,
    sessionEncryptionKey,
    sessionCookieName: overrides.sessionCookieName ?? process.env['SESSION_COOKIE_NAME'] ?? 'dainas_sid',
    sessionCookieSecure:
      overrides.sessionCookieSecure ?? envFlag('SESSION_COOKIE_SECURE', deployed),
    allowPrivateLanServers:
      overrides.allowPrivateLanServers ?? process.env['ALLOW_PRIVATE_LAN_SERVERS'] === 'true',
    allowInsecureHttpLan:
      overrides.allowInsecureHttpLan ?? process.env['ALLOW_INSECURE_HTTP_LAN'] === 'true',
    requestTimeoutMs:
      overrides.requestTimeoutMs ??
      Number.parseInt(process.env['NEXTCLOUD_REQUEST_TIMEOUT_MS'] ?? '10000', 10),
    maxResponseBytes:
      overrides.maxResponseBytes ??
      Number.parseInt(process.env['NEXTCLOUD_MAX_RESPONSE_BYTES'] ?? '5242880', 10),
    suggestedReferenceServerUrl:
      overrides.suggestedReferenceServerUrl ??
      process.env['SUGGESTED_REFERENCE_SERVER_URL']?.trim() ??
      '',
    trustProxyHops:
      overrides.trustProxyHops ?? Number.parseInt(process.env['TRUST_PROXY_HOPS'] ?? '0', 10),
    rateLimitEnabled: overrides.rateLimitEnabled ?? envFlag('RATE_LIMIT_ENABLED', true),
    apiDocsEnabled: overrides.apiDocsEnabled ?? envFlag('API_DOCS_ENABLED', !deployed)
  };
}

export function toProviderPolicy(
  config: ApiRuntimeConfig,
  allowPrivateLanRequest?: boolean
): ProviderRequestPolicy {
  if (allowPrivateLanRequest === true && !config.allowPrivateLanServers) {
    throw new ProviderNetworkError(
      'SSRF_BLOCKED',
      'Private LAN server connections are disabled by administrator policy (ALLOW_PRIVATE_LAN_SERVERS=false).',
      403
    );
  }

  return {
    allowPrivateLan: Boolean(config.allowPrivateLanServers && allowPrivateLanRequest),
    allowInsecureHttpLan: Boolean(
      config.allowPrivateLanServers && config.allowInsecureHttpLan && allowPrivateLanRequest
    ),
    timeoutMs: config.requestTimeoutMs,
    maxResponseBytes: config.maxResponseBytes
  };
}

export type CloudProviderInstance = CloudStorageProvider;
