import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable
} from '@nestjs/common';
import type { Request } from 'express';
import { fail } from '../../common/errors';
import { generationChanged, serverGeneration } from '../../common/generation';
import { readSessionCredential } from '../../common/session-credential';
import { APP_CONFIG, type AppConfig } from '../../config';
import { Database } from '../../database/database.service';
import { SecurityService } from './security.service';
import { type ActiveSession, SessionsService } from './sessions.service';

export interface AuthenticatedRequest extends Request {
  auth?: ActiveSession;
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(Database) private readonly db: Database
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const credential = readSessionCredential(req, this.config);
    // Only for this one question, so that nothing else can be done unseen
    const quietly = req.headers['x-quiet'] === '1' && req.method === 'GET' && req.path === '/api/v1/notifications';
    const session = credential && (await this.sessions.find(credential.token, credential.source, quietly));
    if (!session) fail(HttpStatus.UNAUTHORIZED, 'SESSION_REQUIRED', 'Sign in to continue.');
    // An old tab still shows one person while another has signed in: nothing may land in the wrong account.
    const expected = req.headers['x-account'];
    if (expected && expected !== session.userId) {
      fail(HttpStatus.CONFLICT, 'ACCOUNT_CHANGED', 'Somebody else has signed in in this browser. Reload the page.');
    }
    // From devices that work through what they noted while they were away
    const known = req.headers['x-server-generation'];
    if (known !== undefined && known !== (await serverGeneration(this.db))) generationChanged();
    req.auth = session;
    return true;
  }
}

/** Use after SessionGuard, for actions that could give somebody else lasting access. */
@Injectable()
export class RecentSignInGuard implements CanActivate {
  constructor(@Inject(SecurityService) private readonly security: SecurityService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { auth } = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (auth?.kind !== 'web') fail(HttpStatus.FORBIDDEN, 'BROWSER_ONLY', 'Do this in the browser.');
    if (auth.recent) return true;
    const { secondFactor, passkeys } = await this.security.overview(auth.userId);
    fail(HttpStatus.FORBIDDEN, 'CONFIRM_SIGN_IN', 'Confirm that it is you.', { secondFactor, passkey: passkeys > 0 });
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
