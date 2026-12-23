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
import { API_RUNTIME_CONFIG, type ApiRuntimeConfig } from '../providers/runtime-config';

export interface RateLimitRule {
  /** Requests allowed per window and client address. */
  max: number;
  windowSeconds: number;
  /** Body fields that identify the target. Adds a second limit that other addresses share. */
  sharedBy?: { fields: string[]; max: number };
}

const RULE = 'dainas:rate-limit';
export const RateLimit = (rule: RateLimitRule) => SetMetadata(RULE, rule);

const DEFAULT_WRITE_RULE: RateLimitRule = { max: 120, windowSeconds: 60 };
const MAX_KEYS = 20_000;

/** Counts in memory, which is enough while the API runs as one process. */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(
    @Inject(API_RUNTIME_CONFIG) private readonly config: ApiRuntimeConfig,
    @Inject(Reflector) private readonly reflector: Reflector
  ) {}

  canActivate(context: ExecutionContext): boolean {
    if (!this.config.rateLimitEnabled) return true;
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const own = this.reflector.get<RateLimitRule | undefined>(RULE, context.getHandler());
    const rule = own ?? (req.method === 'GET' || req.method === 'HEAD' ? undefined : DEFAULT_WRITE_RULE);
    if (!rule) return true;

    const route = own ? `${context.getClass().name}.${context.getHandler().name}` : 'write';
    let wait = this.hit(`${route}|ip|${req.ip ?? 'unknown'}`, rule.max, rule.windowSeconds);
    if (rule.sharedBy) {
      const body = (req.body ?? {}) as Record<string, unknown>;
      const target = rule.sharedBy.fields.map((f) => String(body[f] ?? '').trim().toLowerCase().slice(0, 300));
      wait = Math.max(
        wait,
        this.hit(`${route}|to|${JSON.stringify(target)}`, rule.sharedBy.max, rule.windowSeconds)
      );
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
  private hit(key: string, max: number, windowSeconds: number): number {
    const now = Date.now();
    let entry = this.windows.get(key);
    if (!entry || entry.resetAt <= now) {
      if (this.windows.size >= MAX_KEYS) this.makeRoom(now);
      entry = { count: 0, resetAt: now + windowSeconds * 1000 };
      this.windows.set(key, entry);
    }
    entry.count += 1;
    return entry.count > max ? Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) : 0;
  }

  private makeRoom(now: number): void {
    for (const [key, entry] of this.windows) {
      if (entry.resetAt <= now) this.windows.delete(key);
    }
    for (const key of this.windows.keys()) {
      if (this.windows.size < MAX_KEYS) break;
      this.windows.delete(key); // Oldest first
    }
  }
}
