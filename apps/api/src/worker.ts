import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { RedactingLogger } from './common/redacting-logger';
import { ServerKey } from './common/server-key';
import { APP_CONFIG, type AppConfig, loadConfig } from './config';
import { Database } from './database/database.service';
import { SessionsService } from './modules/auth/sessions.service';
import { TicketsService } from './modules/auth/tickets.service';
import { BackupsService } from './modules/backup/backups.service';
import { JobsService } from './modules/backup/jobs.service';
import { WorkerService } from './modules/backup/worker.service';
import { PicturesService } from './modules/files/pictures.service';
import { TextsService } from './modules/files/texts.service';
import { MailService } from './modules/mail/mail.service';
import { NotificationsService } from './modules/notifications/notifications.service';
import { AuditService } from './modules/system/audit.service';

@Module({})
class WorkerModule {}

export function createWorker(config: AppConfig) {
  return NestFactory.createApplicationContext(
    {
      module: WorkerModule,
      providers: [
        { provide: APP_CONFIG, useValue: config },
        Database, ServerKey, SessionsService, TicketsService, AuditService, MailService, NotificationsService, JobsService, BackupsService, WorkerService, TextsService, PicturesService
      ]
    },
    { logger: new RedactingLogger(), abortOnError: false }
  );
}

async function main(): Promise<void> {
  const app = await createWorker(loadConfig());
  await app.get(Database).start();
  const worker = app.get(WorkerService);
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => worker.stop());
  console.log('The worker is ready.');
  const texts = app.get(TextsService);
  const pictures = app.get(PicturesService);
  const reading = Promise.all([texts.run(), pictures.run()]);
  await worker.run(WorkerService.heartbeat('/tmp/worker-alive')).finally(() => {
    texts.stop();
    pictures.stop();
  });
  await reading;
  await app.get(MailService).settled();
  await app.close();
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
