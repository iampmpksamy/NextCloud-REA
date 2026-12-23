import type { Request } from 'express';
import type { CredentialSource } from '../database/metadata-store.service';
import type { ApiRuntimeConfig } from '../providers/runtime-config';

export function readCookie(req: Request, name: string): string | undefined {
  return ((req.cookies ?? {}) as Record<string, string | undefined>)[name];
}

/** Devices send a bearer token, browsers a cookie. A bearer token is never replaced by the cookie. */
export function readSessionCredential(
  req: Request,
  config: ApiRuntimeConfig
): { token: string; source: CredentialSource } | undefined {
  const header = req.headers.authorization;
  if (header !== undefined) {
    const token = /^Bearer (\S+)$/i.exec(header)?.[1];
    return token ? { token, source: 'bearer' } : undefined;
  }
  const token = readCookie(req, config.sessionCookieName);
  return token ? { token, source: 'cookie' } : undefined;
}
