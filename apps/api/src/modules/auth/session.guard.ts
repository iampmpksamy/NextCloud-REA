import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException
} from '@nestjs/common';
import type { Request } from 'express';
import { readSessionCredential } from '../../common/session-credential';
import {
  MetadataStoreService,
  type StoredSessionRecord
} from '../../database/metadata-store.service';
import { API_RUNTIME_CONFIG, type ApiRuntimeConfig } from '../../providers/runtime-config';

export interface AuthenticatedRequest extends Request {
  cloudSession?: StoredSessionRecord;
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    @Inject(API_RUNTIME_CONFIG) private readonly config: ApiRuntimeConfig,
    @Inject(MetadataStoreService) private readonly store: MetadataStoreService
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const credential = readSessionCredential(req, this.config);
    if (!credential) {
      throw new UnauthorizedException({
        code: 'SESSION_REQUIRED',
        message: 'Authentication required. Connect to a Nextcloud server first.'
      });
    }

    const session = await this.store.getSession(credential.token, credential.source);
    if (!session) {
      throw new UnauthorizedException({
        code: 'SESSION_EXPIRED',
        message: 'Your session is invalid or has been terminated.'
      });
    }

    req.cloudSession = session;
    return true;
  }
}
