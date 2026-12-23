import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { API_RUNTIME_CONFIG, type ApiRuntimeConfig } from '../providers/runtime-config';
import { csrfTokenFor, deriveKey, safeEqual } from './crypto.util';

export const CSRF_HEADER = 'x-csrf-token';
const BEFORE_SIGN_IN = 'dainas:before-sign-in';

/** For writes that start a session: there is no token yet, so only the origin is checked. */
export const BeforeSignIn = () => SetMetadata(BEFORE_SIGN_IN, true);

/**
 * Applies to every write. The request must come from our own pages, and a request that carries a
 * session cookie must also carry the token of that session.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  private readonly key: Buffer;
  private readonly webOrigin: string;

  constructor(
    @Inject(API_RUNTIME_CONFIG) private readonly config: ApiRuntimeConfig,
    @Inject(Reflector) private readonly reflector: Reflector
  ) {
    this.key = deriveKey(config.sessionEncryptionKey);
    this.webOrigin = new URL(config.webOrigin).origin;
  }

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;

    if (!this.isOwnOrigin(req)) {
      throw new ForbiddenException({
        code: 'CROSS_SITE_BLOCKED',
        message: 'This request did not come from 6DAiNAS Cloud and was refused.'
      });
    }
    if (this.reflector.getAllAndOverride<boolean>(BEFORE_SIGN_IN, [context.getHandler(), context.getClass()])) {
      return true;
    }

    const cookies = (req.cookies ?? {}) as Record<string, string | undefined>;
    const sessionToken = cookies[this.config.sessionCookieName];
    if (!sessionToken) return true; // Nothing to abuse; SessionGuard answers where a session is needed.

    const sent = req.headers[CSRF_HEADER];
    if (typeof sent !== 'string' || !safeEqual(sent, csrfTokenFor(sessionToken, this.key))) {
      throw new ForbiddenException({
        code: 'CSRF_INVALID',
        message: 'The page is out of date. Reload it and try again.'
      });
    }
    return true;
  }

  private isOwnOrigin(req: Request): boolean {
    const site = req.headers['sec-fetch-site'];
    if (typeof site === 'string' && site !== 'same-origin' && site !== 'none') {
      // The development server runs on another port, which browsers call same-site or cross-site.
      return req.headers.origin === this.webOrigin;
    }
    const origin = req.headers.origin;
    if (!origin || origin === this.webOrigin) return true; // Without Origin it is not a browser page.
    try {
      return new URL(origin).host === req.headers.host || site === 'same-origin';
    } catch {
      return false;
    }
  }
}
