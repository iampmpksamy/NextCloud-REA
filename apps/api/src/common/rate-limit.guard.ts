import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  SetMetadata
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { APP_CONFIG, type AppConfig } from '../config';
import { SessionsService } from '../modules/auth/sessions.service';
import { readSessionCredential } from './session-credential';

export interface RateLimitRule {
  /** Requests allowed per window and client address. */
  max: number;
  windowSeconds: number;
  /** Body fields, and parts of the address, that identify the target. Adds a second limit that other addresses share. */
  sharedBy?: { fields: string[]; params?: string[]; max: number };
  /** Parts of the address that are counted apart, for example each link. */
  apart?: string[];
  /** The same limit for one session, from whatever address. For guessing a password with a stolen session. */
  perSession?: boolean;
}

const RULE = 'dainas:rate-limit';
export const RateLimit = (rule: RateLimitRule) => SetMetadata(RULE, rule);

const DEFAULT_WRITE_RULE: RateLimitRule = { max: 1200, windowSeconds: 60 };
const MAX_KEYS = 20_000;

/** One home connection gets a whole IPv6 network, so its first half counts as one address. */
export function clientKey(ip: string | undefined): string {
  const address = (ip ?? 'unknown').replace(/^::ffff:(?=\d+\.)/i, '');
  if (!address.includes(':')) return address;
  const [head = '', tail] = address.split('%')[0]!.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const zeros = tail === undefined ? [] : Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0');
  return [...left, ...zeros, ...right].slice(0, 4).map((g) => Number.parseInt(g, 16).toString(16)).join(':');
}

/** Counts in memory, which is enough while the API runs as one process. */
@Injectable()
export class RateLimitGuard implements CanActivate {
  /** One list per rule: all its windows are equally long, so the oldest entry also ends first. */
  private readonly lists = new Map<string, Map<string, { count: number; resetAt: number }>>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(SessionsService) private readonly sessions: SessionsService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.config.rateLimitEnabled) return true;
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const own = this.reflector.get<RateLimitRule | undefined>(RULE, context.getHandler());
    const rule = own ?? (req.method === 'GET' || req.method === 'HEAD' ? undefined : DEFAULT_WRITE_RULE);
    if (!rule) return true;

    const route = own ? `${context.getClass().name}.${context.getHandler().name}` : 'write';
    const apart = (rule.apart ?? []).map((p) => ` ${String(req.params[p] ?? '').slice(0, 100)}`).join('');
    let wait = this.hit(`${route}|ip`, clientKey(req.ip) + apart, rule.max, rule.windowSeconds);
    const credential = rule.perSession && wait === 0 ? readSessionCredential(req, this.config) : undefined;
    // By its ID: the token changes when the person switches between accounts.
    const session = credential && (await this.sessions.find(credential.token, credential.source));
    if (session) wait = this.hit(`${route}|session`, session.sessionId, rule.max, rule.windowSeconds);
    // Refused requests do not count against the target: one address could lock somebody out with them.
    if (rule.sharedBy && wait === 0) {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const target = [
        ...rule.sharedBy.fields.map((f) => String(body[f] ?? '').trim().toLowerCase().slice(0, 300)),
        ...(rule.sharedBy.params ?? []).map((p) => String(req.params[p] ?? '').slice(0, 300))
      ];
      wait = this.hit(`${route}|to`, JSON.stringify(target), rule.sharedBy.max, rule.windowSeconds);
    }
    if (wait > 0) {
      http.getResponse<Response>().setHeader('Retry-After', String(wait));
      throw new HttpException(
        { code: 'RATE_LIMITED', message: `Too many attempts. Try again in ${wait} seconds.` },
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
    return true;
  }

  /** Returns the seconds to wait, or 0 when the request is allowed. */
  private hit(list: string, key: string, max: number, windowSeconds: number): number {
    const now = Date.now();
    let windows = this.lists.get(list);
    if (!windows) this.lists.set(list, (windows = new Map()));
    let entry = windows.get(key);
    if (!entry || entry.resetAt <= now) {
      windows.delete(key); // So that it moves to the end
      for (const [oldKey, old] of windows) {
        if (old.resetAt > now && windows.size < MAX_KEYS) break;
        windows.delete(oldKey);
      }
      entry = { count: 0, resetAt: now + windowSeconds * 1000 };
      windows.set(key, entry);
    }
    entry.count += 1;
    return entry.count > max ? Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) : 0;
  }
}
