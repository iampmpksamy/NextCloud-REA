import type { Request } from 'express';
import type { AppConfig } from '../config';

/** How a request presented its token. Cookies open browser sessions, bearer tokens open devices. */
export type CredentialSource = 'cookie' | 'bearer';

export function readCookie(req: Request, name: string): string | undefined {
  return ((req.cookies ?? {}) as Record<string, string | undefined>)[name];
}

/** Devices send a bearer token, browsers a cookie. A bearer token is never replaced by the cookie. */
export function readSessionCredential(
  req: Request,
  config: AppConfig
): { token: string; source: CredentialSource } | undefined {
  const header = req.headers.authorization;
  if (header !== undefined) {
    const token = /^Bearer (\S+)$/i.exec(header)?.[1];
    return token ? { token, source: 'bearer' } : undefined;
  }
  const token = readCookie(req, config.sessionCookieName);
  return token ? { token, source: 'cookie' } : undefined;
}
