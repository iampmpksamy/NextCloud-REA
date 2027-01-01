import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {
  checkUrl,
  OutgoingRequestError,
  resolveHost,
  type LookupAllFn,
  type OutgoingPolicy
} from './address-guard';

export interface SafeRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD';
  url: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  policy: OutgoingPolicy;
  /** For tests. */
  lookupAll?: LookupAllFn;
  maxRedirects?: number;
}

export interface SafeResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  finalUrl: string;
}

const TLS_ERROR = /^(CERT_|ERR_TLS_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_)/;

function sendOnce(url: URL, request: SafeRequest, timeoutMs: number): Promise<SafeResponse> {
  const { policy, lookupAll } = request;
  const maxBytes = policy.maxResponseBytes ?? 5 * 1024 * 1024;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const secure = url.protocol === 'https:';

  return new Promise((resolve, reject) => {
    const finish = (err: unknown) => {
      clearTimeout(timer);
      reject(err instanceof OutgoingRequestError ? err : translate(err));
      req.destroy();
    };
    const timer = setTimeout(
      () => finish(new OutgoingRequestError('TIMEOUT', `No complete answer within ${timeoutMs} ms.`)),
      timeoutMs
    );
    const req = (secure ? https : http).request(
      url,
      {
        method: request.method ?? 'GET',
        headers: request.headers,
        // A shared agent could reuse a connection that was opened under other rules.
        agent: false,
        // Checked again at the moment of connecting: the name may resolve differently by now.
        lookup: (name, options, done) => {
          resolveHost(name, policy, lookupAll).then(
            (records) =>
              options.all ? done(null, records) : done(null, records[0]!.address, records[0]!.family),
            (err: NodeJS.ErrnoException) => done(err, '')
          );
        },
        ...(secure ? { rejectUnauthorized: true, servername: net.isIP(host) ? '' : host } : {})
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBytes) {
            finish(new OutgoingRequestError('RESPONSE_TOO_LARGE', `The answer is larger than ${maxBytes} bytes.`));
          } else {
            chunks.push(chunk);
          }
        });
        res.on('error', finish);
        res.on('end', () => {
          clearTimeout(timer);
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks), finalUrl: url.href });
        });
      }
    );
    req.on('error', finish);
    req.end(request.body);
  });
}

function translate(err: unknown): OutgoingRequestError {
  const { code, message } = (err ?? {}) as { code?: string; message?: string };
  return code && TLS_ERROR.test(code)
    ? new OutgoingRequestError('TLS_VERIFICATION_FAILED', `The certificate of the other server is not trusted (${code}).`)
    : new OutgoingRequestError('NETWORK_ERROR', `The other server could not be reached (${code ?? message ?? 'unknown'}).`);
}

/** A slow name server must not hold the caller longer than the whole request may take. */
async function inTime<T>(work: Promise<T>, deadline: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new OutgoingRequestError('TIMEOUT', 'The address was not found in time.')),
      Math.max(1, deadline - Date.now())
    );
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The only way this server calls an address that somebody typed in. */
export async function safeRequest(request: SafeRequest): Promise<SafeResponse> {
  const deadline = Date.now() + (request.policy.timeoutMs ?? 10_000);
  const maxRedirects = request.maxRedirects ?? 3;
  let current = request;

  for (let hop = 0; ; hop += 1) {
    const url = await inTime(checkUrl(current.url, current.policy, current.lookupAll), deadline);
    const res = await sendOnce(url, current, Math.max(1, deadline - Date.now()));
    const location = res.headers.location;
    if (res.status < 300 || res.status >= 400 || !location) return res;

    if (hop >= maxRedirects) throw new OutgoingRequestError('REDIRECT_BLOCKED', 'Too many redirects.');
    const next = new URL(location, url);
    if (url.protocol === 'https:' && next.protocol !== 'https:') {
      throw new OutgoingRequestError('REDIRECT_BLOCKED', 'A redirect from HTTPS to an insecure address was blocked.');
    }
    // Secrets can be in any header or in the body, so nothing but a bare request may change hosts.
    if (next.origin !== url.origin && (current.headers || current.body)) {
      throw new OutgoingRequestError('REDIRECT_BLOCKED', 'A redirect to another server was blocked.');
    }
    const keepMethod = res.status === 307 || res.status === 308 || current.method === 'HEAD';
    current = { ...current, url: next.href, ...(keepMethod ? {} : { method: 'GET' as const, body: undefined }) };
  }
}

export interface StreamRequest {
  method: 'GET' | 'PUT' | 'POST' | 'DELETE' | 'HEAD';
  url: string;
  headers?: Record<string, string>;
  body?: Buffer;
  /** Called whenever bytes move, in either direction. */
  moved?: () => void;
  /** For work that the other side does in silence. */
  timeoutMs?: number;
}
export interface StreamResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  /** Read it to its end or destroy it: until then its connection is taken. */
  body: http.IncomingMessage;
}

const SLICE = 256 * 1024;

/**
 * For many and large requests to one place. The same rules as `safeRequest`, but connections are used
 * again, answers are not held in memory, and only silence ends a request, not its length. Redirects
 * are given back to the caller, never followed.
 */
export class SafeClient {
  private readonly agents: { 'http:': http.Agent; 'https:': https.Agent };

  constructor(
    private readonly policy: OutgoingPolicy,
    private readonly lookupAll?: LookupAllFn
  ) {
    // Only of this client, so each of its connections was opened under these rules
    const options = { keepAlive: true, maxFreeSockets: 4 };
    this.agents = { 'http:': new http.Agent(options), 'https:': new https.Agent(options) };
  }

  async send(request: StreamRequest): Promise<StreamResponse> {
    const quiet = request.timeoutMs ?? this.policy.timeoutMs ?? 60_000;
    const url = await inTime(checkUrl(request.url, this.policy, this.lookupAll), Date.now() + quiet);
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const secure = url.protocol === 'https:';
    return new Promise((resolve, reject) => {
      const silence = () => req.destroy(new OutgoingRequestError('TIMEOUT', `Nothing came for ${quiet} ms.`));
      let timer: NodeJS.Timeout | undefined;
      const moved = () => {
        clearTimeout(timer);
        timer = setTimeout(silence, quiet);
        request.moved?.();
      };
      const req = (secure ? https : http).request(
        url,
        {
          method: request.method,
          headers: { ...request.headers, ...(request.body ? { 'Content-Length': String(request.body.length) } : {}) },
          agent: this.agents[url.protocol as 'http:' | 'https:'],
          lookup: (name, options, done) => {
            resolveHost(name, this.policy, this.lookupAll).then(
              (records) => (options.all ? done(null, records) : done(null, records[0]!.address, records[0]!.family)),
              (err: NodeJS.ErrnoException) => done(err, '')
            );
          },
          ...(secure ? { rejectUnauthorized: true, servername: net.isIP(host) ? '' : host } : {})
        },
        (res) => {
          moved();
          res.on('data', moved);
          res.pause(); // Until somebody reads
          res.on('error', () => undefined); // Whoever reads hears it too
          res.once('close', () => clearTimeout(timer));
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: res });
        }
      );
      req.on('error', (err) => {
        clearTimeout(timer);
        reject(err instanceof OutgoingRequestError ? err : translate(err));
      });
      // Only now: with a wrong character in a header there is no request at all
      timer = setTimeout(silence, quiet);
      const body = request.body;
      if (!body) return void req.end();
      // In slices, so that a slow line can be told from a dead one
      const next = (at: number): void => {
        if (at >= body.length) return void req.end();
        req.write(body.subarray(at, at + SLICE), (err) => {
          if (err) return; // 'error' says it
          moved();
          next(at + SLICE);
        });
      };
      next(0);
    });
  }

  close(): void {
    this.agents['http:'].destroy();
    this.agents['https:'].destroy();
  }
}
