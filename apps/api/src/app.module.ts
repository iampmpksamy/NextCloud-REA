import 'reflect-metadata';
import {
  type DynamicModule,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { CsrfGuard } from './common/csrf.guard';
import { RateLimitGuard } from './common/rate-limit.guard';
import { APP_CONFIG, type AppConfig } from './config';
import { Database } from './database/database.service';
import { AuthController, AuthService, DevicesController } from './modules/auth/auth.controller';
import { AdminGuard, SessionGuard } from './modules/auth/session.guard';
import { SessionsService } from './modules/auth/sessions.service';
import { BlobStore } from './modules/files/blob-store';
import { FilesController, SyncController, TrashController, UploadsController } from './modules/files/files.controller';
import { FilesService } from './modules/files/files.service';
import { AdminSpacesController, SpacesController } from './modules/spaces/spaces.controller';
import { SpacesService } from './modules/spaces/spaces.service';
import { AuditService } from './modules/system/audit.service';
import { SystemController } from './modules/system/system.controller';
import { AccountController, AdminController } from './modules/users/users.controller';
import { UsersService } from './modules/users/users.service';

const HOUSEKEEPING_MS = 10 * 60_000;

/** Brings database and storage up in the right order, then tidies up regularly. */
@Injectable()
export class Lifecycle implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(Lifecycle.name);
  private timer: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;

  constructor(
    @Inject(Database) private readonly db: Database,
    @Inject(BlobStore) private readonly blobs: BlobStore,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(AuditService) private readonly audit: AuditService
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    await this.db.start();
    const [row] = await this.db.query(`SELECT value FROM settings WHERE key = 'instance_id'`);
    await this.blobs.start((row?.['value'] as string | undefined) ?? null, async (id) => {
      await this.db.query(`INSERT INTO settings (key, value) VALUES ('instance_id', $1)`, [id]);
    });
    await this.auth.start();
    this.timer = setInterval(() => void this.tidy(), HOUSEKEEPING_MS);
    this.timer.unref();
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.running;
  }

  tidy(): Promise<void> {
    this.running ??= (async () => {
      try {
        await this.sessions.cleanUp();
        await this.audit.cleanUp();
        await this.files.cleanUp();
      } catch (err) {
        this.logger.warn(`Housekeeping stopped: ${err instanceof Error ? err.message : 'unknown error'}`);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }
}

@Module({})
export class AppModule {
  static register(config: AppConfig): DynamicModule {
    return {
      module: AppModule,
      controllers: [
        SystemController,
        AuthController,
        DevicesController,
        AccountController,
        AdminController,
        FilesController,
        UploadsController,
        TrashController,
        SyncController,
        SpacesController,
        AdminSpacesController
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: APP_GUARD, useClass: RateLimitGuard },
        { provide: APP_GUARD, useClass: CsrfGuard },
        Database,
        BlobStore,
        AuditService,
        SessionsService,
        SpacesService,
        UsersService,
        AuthService,
        FilesService,
        SessionGuard,
        AdminGuard,
        Lifecycle
      ]
    };
  }
}
