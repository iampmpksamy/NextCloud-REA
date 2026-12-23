import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable
} from '@nestjs/common';
import type { Request } from 'express';
import { fail } from '../../common/errors';
import { readSessionCredential } from '../../common/session-credential';
import { APP_CONFIG, type AppConfig } from '../../config';
import { type ActiveSession, SessionsService } from './sessions.service';

export interface AuthenticatedRequest extends Request {
  auth?: ActiveSession;
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SessionsService) private readonly sessions: SessionsService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const credential = readSessionCredential(req, this.config);
    const session = credential && (await this.sessions.find(credential.token, credential.source));
    if (!session) fail(HttpStatus.UNAUTHORIZED, 'SESSION_REQUIRED', 'Sign in to continue.');
    // An old tab still shows one person while another has signed in: nothing may land in the wrong account.
    const expected = req.headers['x-account'];
    if (expected && expected !== session.userId) {
      fail(HttpStatus.CONFLICT, 'ACCOUNT_CHANGED', 'Somebody else has signed in in this browser. Reload the page.');
    }
    req.auth = session;
    return true;
  }
}

/** Use after SessionGuard. The role is read with every request, so a change applies at once. */
@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (req.auth?.role !== 'admin') fail(HttpStatus.FORBIDDEN, 'ADMIN_ONLY', 'Only administrators can do this.');
    return true;
  }
}
