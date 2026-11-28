import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { LookupAddress } from 'node:dns';
import type { ProviderRequestPolicy } from '@dainas/cloud-sdk';
import {
  assertIpAllowed,
  ProviderNetworkError,
  validateAndResolveTarget,
  type LookupAllFn
} from './ssrf-guard';

export interface SafeHttpRequestOptions {
  method: 'GET' | 'POST' | 'DELETE' | 'PROPFIND';
  url: string;
  headers?: Record<string, string>;
  body?: string;
  policy: ProviderRequestPolicy;
  lookupAll?: LookupAllFn;
  maxRedirects?: number;
}

export interface SafeHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  finalUrl: string;
  tlsVerified: boolean;
  isPrivateLan: boolean;
  latencyMs: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;
const TLS_ERROR_CODES = new Set([
  'CERT_HAS_EXPIRED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'CERT_UNTRUSTED',
  'CERT_REVOKED'
]);

function stripSensitiveHeaders(headers?: Record<string, string>): Record<string, string> | undefined {
  if (!headers) return undefined;
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (lower === 'authorization' || lower === 'cookie' || lower === 'proxy-authorization') {
      continue;
    }
    out[key] = val;
  }
  return out;
}

function executeSingleRequest(
  targetUrl: URL,
  isPrivateLan: boolean,
  options: SafeHttpRequestOptions,
  timeoutMs: number,
  maxBytes: number,
  lookupAll?: LookupAllFn
): Promise<Omit<SafeHttpResponse, 'latencyMs'>> {
  return new Promise((resolve, reject) => {
    const isHttps = targetUrl.protocol === 'https:';
    const mod = isHttps ? https : http;
    let settled = false;
    let req: http.ClientRequest | undefined;

    const finishError = (err: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(overallTimer);
      reject(err);
    };

    const finishSuccess = (res: Omit<SafeHttpResponse, 'latencyMs'>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(overallTimer);
      resolve(res);
    };

    const overallTimer = setTimeout(() => {
      const timeoutErr = new ProviderNetworkError(
        'TIMEOUT',
        `Upstream request exceeded total deadline of ${timeoutMs} ms.`,
        504
      );
      if (req) {
        req.destroy(timeoutErr);
      }
      finishError(timeoutErr);
    }, timeoutMs);

    const customLookup: http.RequestOptions['lookup'] = (hostname, opts, cb) => {
      const done = cb as unknown as (
        err: NodeJS.ErrnoException | null,
        address: string | LookupAddress[],
        family?: number
      ) => void;
      const resolveHost = lookupAll
        ? lookupAll(hostname)
        : import('node:dns/promises').then(({ default: dns }) =>
            dns.lookup(hostname, { all: true, verbatim: true }).then((rows) =>
              rows.map((r) => ({ address: r.address, family: (r.family === 6 ? 6 : 4) as 4 | 6 }))
            )
          );

      resolveHost
        .then((records) => {
          if (records.length === 0) {
            done(
              new ProviderNetworkError(
                'NETWORK_ERROR',
                `No DNS records for ${hostname}`,
                502
              ) as unknown as NodeJS.ErrnoException,
              ''
            );
            return;
          }
          for (const rec of records) {
            assertIpAllowed(rec.address, options.policy);
          }
          const wantsAll = typeof opts === 'object' && opts !== null && opts.all === true;
          if (wantsAll) {
            done(
              null,
              records.map((r) => ({ address: r.address, family: r.family }))
            );
          } else {
            const first = records[0]!;
            done(null, first.address, first.family);
          }
        })
        .catch((err) => {
          done(err as NodeJS.ErrnoException, '');
        });
    };

    const cleanHost = targetUrl.hostname.replace(/^\[|\]$/g, '');

    try {
      req = mod.request(
        {
          protocol: targetUrl.protocol,
          hostname: cleanHost,
          port: targetUrl.port || (isHttps ? 443 : 80),
          path: `${targetUrl.pathname}${targetUrl.search}`,
          method: options.method,
          headers: options.headers,
          timeout: timeoutMs,
          lookup: customLookup,
          ...(isHttps
            ? {
                rejectUnauthorized: true,
                ...(net.isIP(cleanHost) === 0 ? { servername: cleanHost } : {})
              }
            : {})
        },
        (res) => {
          const chunks: Buffer[] = [];
          let total = 0;

          res.on('data', (chunk: Buffer) => {
            total += chunk.length;
            if (total > maxBytes) {
              const sizeErr = new ProviderNetworkError(
                'RESPONSE_TOO_LARGE',
                `Upstream response exceeded maximum allowed ${maxBytes} bytes.`,
                502
              );
              req?.destroy(sizeErr);
              finishError(sizeErr);
              return;
            }
            chunks.push(chunk);
          });

          res.on('end', () => {
            const flatHeaders: Record<string, string> = {};
            for (const [k, v] of Object.entries(res.headers)) {
              if (typeof v === 'string') {
                flatHeaders[k.toLowerCase()] = v;
              } else if (Array.isArray(v)) {
                flatHeaders[k.toLowerCase()] = v.join(', ');
              }
            }
            finishSuccess({
              status: res.statusCode ?? 502,
              headers: flatHeaders,
              body: Buffer.concat(chunks).toString('utf8'),
              finalUrl: targetUrl.toString(),
              tlsVerified: isHttps,
              isPrivateLan
            });
          });

          res.on('error', (err) => {
            finishError(
              new ProviderNetworkError('NETWORK_ERROR', `Upstream stream error: ${err.message}`, 502)
            );
          });
        }
      );

      req.on('timeout', () => {
        const timeoutErr = new ProviderNetworkError(
          'TIMEOUT',
          `Upstream request timed out after ${timeoutMs} ms.`,
          504
        );
        req?.destroy(timeoutErr);
        finishError(timeoutErr);
      });

      req.on('error', (err: NodeJS.ErrnoException) => {
        if (err instanceof ProviderNetworkError) {
          finishError(err);
          return;
        }
        if (err.code && TLS_ERROR_CODES.has(err.code)) {
          finishError(
            new ProviderNetworkError(
              'TLS_VERIFICATION_FAILED',
              `TLS certificate verification failed (${err.code}). Self-signed or untrusted certificates are rejected.`,
              502
            )
          );
          return;
        }
        finishError(
          new ProviderNetworkError(
            'NETWORK_ERROR',
            `Failed to connect to upstream server (${err.code ?? err.message}).`,
            502
          )
        );
      });

      if (options.body) {
        req.write(options.body);
      }
      req.end();
    } catch (err) {
      finishError(
        err instanceof ProviderNetworkError
          ? err
          : new ProviderNetworkError(
              'NETWORK_ERROR',
              `Invalid upstream request: ${err instanceof Error ? err.message : 'Unknown error'}`,
              400
            )
      );
    }
  });
}

export async function safeHttpRequest(options: SafeHttpRequestOptions): Promise<SafeHttpResponse> {
  const started = Date.now();
  const timeoutMs = options.policy.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = options.policy.maxResponseBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? 3;

  let currentUrl = options.url;
  let currentMethod = options.method;
  let currentBody = options.body;
  let currentHeaders = options.headers;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const validated = await validateAndResolveTarget(currentUrl, options.policy, options.lookupAll);
    const remainingMs = Math.max(100, timeoutMs - (Date.now() - started));
    const res = await executeSingleRequest(
      validated.parsedUrl,
      validated.isPrivateLan,
      {
        ...options,
        method: currentMethod,
        body: currentBody,
        headers: currentHeaders,
        url: validated.parsedUrl.toString()
      },
      remainingMs,
      maxBytes,
      options.lookupAll
    );

    if (res.status >= 300 && res.status < 400 && res.headers['location']) {
      if (hop >= maxRedirects) {
        throw new ProviderNetworkError(
          'REDIRECT_BLOCKED',
          `Exceeded maximum allowed redirects (${maxRedirects}).`,
          502
        );
      }

      const nextUrl = new URL(res.headers['location'], validated.parsedUrl);
      if (validated.parsedUrl.protocol === 'https:' && nextUrl.protocol === 'http:') {
        throw new ProviderNetworkError(
          'REDIRECT_BLOCKED',
          'HTTPS to HTTP protocol downgrade redirect was blocked.',
          403
        );
      }

      // Never forward sensitive Authorization or Cookie headers across origin changes
      if (nextUrl.origin !== validated.parsedUrl.origin) {
        const hadAuth = Boolean(
          currentHeaders &&
            Object.keys(currentHeaders).some(
              (k) => k.toLowerCase() === 'authorization' || k.toLowerCase() === 'cookie'
            )
        );
        if (hadAuth) {
          throw new ProviderNetworkError(
            'REDIRECT_BLOCKED',
            'Cross-origin redirect on authenticated upstream request was blocked.',
            403
          );
        }
        currentHeaders = stripSensitiveHeaders(currentHeaders);
      }

      currentUrl = nextUrl.toString();
      if (res.status === 301 || res.status === 302 || res.status === 303) {
        currentMethod = 'GET';
        currentBody = undefined;
      }
      continue;
    }

    return {
      ...res,
      latencyMs: Math.max(0, Date.now() - started)
    };
  }

  throw new ProviderNetworkError('REDIRECT_BLOCKED', 'Redirect resolution terminated unexpectedly.', 502);
}
