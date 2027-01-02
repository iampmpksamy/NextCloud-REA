import 'reflect-metadata';
import fs from 'node:fs/promises';
import type { Server } from 'node:http';
import path from 'node:path';
import {
  type BeforeApplicationShutdown,
  type DynamicModule,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown
} from '@nestjs/common';
import { APP_GUARD, HttpAdapterHost } from '@nestjs/core';
import { CsrfGuard } from './common/csrf.guard';
import { RateLimitGuard } from './common/rate-limit.guard';
import { SERVER_KEY_SETTING, ServerKey } from './common/server-key';
import { APP_CONFIG, type AppConfig } from './config';
import { Database } from './database/database.service';
import { AuthController, AuthService, DevicesController } from './modules/auth/auth.controller';
import { AccountService } from './modules/auth/account.service';
import { SecurityController } from './modules/auth/security.controller';
import { SecurityService } from './modules/auth/security.service';
import { AdminGuard, RecentSignInGuard, SessionGuard } from './modules/auth/session.guard';
import { SessionsService } from './modules/auth/sessions.service';
import { TicketsService } from './modules/auth/tickets.service';
import { RESTORING } from './modules/backup/backup';
import { BackupsController } from './modules/backup/backups.controller';
import { BackupsService } from './modules/backup/backups.service';
import { JobsService } from './modules/backup/jobs.service';
import { RestoreController, RestoreService } from './modules/backup/restore.controller';
import { RestoresController, RestoresService } from './modules/backup/restores.controller';
import { BlobStore } from './modules/files/blob-store';
import { ArchiveService } from './modules/files/archive.service';
import { BatchService } from './modules/files/batch.service';
import { ConflictsController, FavouritesController, RecentController, FilesController, LibraryController, SearchController, SyncController, TagsController, TrashController, UploadsController } from './modules/files/files.controller';
import { FavouritesService } from './modules/files/favourites.service';
import { FilesService } from './modules/files/files.service';
import { LocksService } from './modules/files/locks.service';
import { DavService } from './modules/dav/dav.service';
import { AppPasswordsService } from './modules/auth/app-passwords.service';
import { PreviewsService } from './modules/files/previews.service';
import { SearchService } from './modules/files/search.service';
import { SyncService } from './modules/files/sync.service';
import { TagsService } from './modules/files/tags.service';
import { MailController } from './modules/mail/mail.controller';
import { NotificationsController } from './modules/notifications/notifications.controller';
import { NotificationsService } from './modules/notifications/notifications.service';
import { MailService } from './modules/mail/mail.service';
import { PublicController, PublicService } from './modules/shares/public.controller';
import { SharesController } from './modules/shares/shares.controller';
import { SharesService } from './modules/shares/shares.service';
import { AdminSpacesController, SpacesController } from './modules/spaces/spaces.controller';
import { SpacesService } from './modules/spaces/spaces.service';
import { AuditService } from './modules/system/audit.service';
import { SetupStepsController } from './modules/system/setup-steps.controller';
import { SystemController } from './modules/system/system.controller';
import { AddressBooksController, CalendarsController, ContactsController, EventsController, TasksController } from './modules/work/work.controller';
import { ContactsService } from './modules/work/contacts.service';
import { CalendarService } from './modules/work/calendar.service';
import { CollectionsService } from './modules/work/collections.service';
import { WorkDavService } from './modules/work/work-dav.service';
import { AccountController, AdminController } from './modules/users/users.controller';
import { UsersService } from './modules/users/users.service';

const HOUSEKEEPING_MS = 10 * 60_000;

/** Brings database and storage up in the right order, then tidies up regularly. */
@Injectable()
export class Lifecycle implements OnApplicationBootstrap, BeforeApplicationShutdown, OnApplicationShutdown {
  private readonly logger = new Logger(Lifecycle.name);
  finishWithinMs = 15_000;
  private timer: ReturnType<typeof setInterval> | null = null;
  private watch: ReturnType<typeof setInterval> | null = null;
  private running: Promise<void> | null = null;

  constructor(
    @Inject(HttpAdapterHost) private readonly adapter: HttpAdapterHost,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(Database) private readonly db: Database,
    @Inject(BlobStore) private readonly blobs: BlobStore,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(SessionsService) private readonly sessions: SessionsService,
    @Inject(FilesService) private readonly files: FilesService,
    @Inject(LocksService) private readonly locks: LocksService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ServerKey) private readonly key: ServerKey,
    @Inject(TicketsService) private readonly tickets: TicketsService,
    @Inject(MailService) private readonly mail: MailService,
    @Inject(RestoreService) private readonly restore: RestoreService,
    @Inject(BackupsService) private readonly backups: BackupsService,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(CollectionsService) private readonly collections: CollectionsService
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    this.restore.reload = () => this.load();
    await this.load();
    this.timer = setInterval(() => void this.tidy(), HOUSEKEEPING_MS);
    this.timer.unref();
    this.watch = setInterval(() => {
      if (this.auth.setupNeeded) void this.restore.notice().catch(() => undefined);
    }, 3000);
    this.watch.unref();
  }

  /** Also after a backup was restored onto this running, empty server. */
  private async load(): Promise<void> {
    await this.blobs.refuseNetworkFolder(); // Before the database is changed, or an update would lock everybody out
    await this.db.start();
    const [row] = await this.db.query(`SELECT value FROM settings WHERE key = 'instance_id'`);
    await this.blobs.start((row?.['value'] as string | undefined) ?? null, async (id) => {
      await this.db.query(`INSERT INTO settings (key, value) VALUES ('instance_id', $1)`, [id]);
    });
    const [known] = await this.db.query('SELECT value FROM settings WHERE key = $1', [SERVER_KEY_SETTING]);
    await this.key.start((known?.['value'] as string | undefined) ?? null, async (id) => {
      await this.db.query('INSERT INTO settings (key, value) VALUES ($1, $2)', [SERVER_KEY_SETTING, id]);
    });
    // Not in a migration: a backup brings its own, and is restored into empty tables
    await this.db.query(`INSERT INTO settings (key, value) VALUES ('generation', gen_random_uuid()::text) ON CONFLICT DO NOTHING`);
    await this.auth.start();
    // Cut off after the last row and before the last step
    if (this.auth.waitsForOpening) await fs.rm(path.join(this.config.dataDir, RESTORING), { force: true });
  }

  /**
   * Running requests may finish. But a connection stays open for some seconds after its last answer,
   * in case more follows, and a stop would wait for that. So connections without work are closed.
   */
  beforeApplicationShutdown(): void {
    const server = this.adapter.httpAdapter.getHttpServer() as Server;
    const timer = setInterval(() => server.closeIdleConnections(), 100);
    // Somebody who stopped sending in the middle must not hold up the stop. Docker would end everything after 30 seconds.
    const enough = setTimeout(() => server.closeAllConnections(), this.finishWithinMs);
    server.once('close', () => {
      clearInterval(timer);
      clearTimeout(enough);
    });
  }

  async onApplicationShutdown(): Promise<void> {
    clearInterval(this.timer ?? undefined);
    clearInterval(this.watch ?? undefined);
    this.files.stopping = true;
    await this.running;
    await this.mail.settled();
  }

  tidy(): Promise<void> {
    const warn = (err: unknown) => this.logger.warn(`Housekeeping stopped: ${err instanceof Error ? err.message : 'unknown error'}`);
    this.running ??= (async () => {
      try {
        await this.sessions.cleanUp();
        await this.tickets.cleanUp();
        await this.audit.cleanUp();
        await this.notifications.cleanUp();
        await this.locks.cleanUp();
        await this.collections.cleanUp();
        await this.files.cleanUp();
        await this.backups.warn();
      } catch (err) {
        warn(err);
      }
      // Last and by itself: a folder that cannot be read must not stop the rest
      try {
        const unknown = await this.files.removeLeftovers();
        if (unknown) {
          await this.backups.tellAdministrators('unknown_files', 'Files that the database does not know', `${unknown} files on the disk are not known to the database. Perhaps the server was started with an older copy of the database. Nothing is deleted until you decide. What to do is described in docs/INSTALL.md, "Files that the database does not know".`);
        }
      } catch (err) {
        warn(err);
      }
      this.running = null;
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
        SetupStepsController,
        SecurityController,
        MailController,
        BackupsController,
        RestoreController,
        RestoresController,
        AdminController,
        FilesController,
        UploadsController,
        TrashController,
        SyncController,
        LibraryController,
        SearchController,
        ConflictsController,
        FavouritesController,
        RecentController,
        TagsController,
        AddressBooksController,
        ContactsController,
        CalendarsController,
        EventsController,
        TasksController,
        SpacesController,
        AdminSpacesController,
        SharesController,
        NotificationsController,
        PublicController
      ],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        { provide: APP_GUARD, useClass: RateLimitGuard },
        { provide: APP_GUARD, useClass: CsrfGuard },
        Database,
        BlobStore,
        AuditService,
        ServerKey,
        TicketsService,
        MailService,
        NotificationsService,
        JobsService,
        BackupsService,
        RestoreService,
        RestoresService,
        SecurityService,
        AccountService,
        SessionsService,
        AppPasswordsService,
        SpacesService,
        UsersService,
        AuthService,
        LocksService,
        FilesService,
        DavService,
        WorkDavService,
        CollectionsService,
        CalendarService,
        ContactsService,
        BatchService,
        ArchiveService,
        PreviewsService,
        FavouritesService,
        TagsService,
        SearchService,
        SyncService,
        SharesService,
        PublicService,
        SessionGuard,
        AdminGuard,
        RecentSignInGuard,
        Lifecycle
      ]
    };
  }
}
