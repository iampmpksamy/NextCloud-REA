import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import { AppModule } from './app.module';
import { StructuredExceptionFilter } from './common/api-exception.filter';
import { clientAddress } from './common/client-address';
import { holder } from './common/holder';
import { RedactingLogger } from './common/redacting-logger';
import { securityHeaders } from './common/security-headers';
import { DavService } from './modules/dav/dav.service';
import { APP_VERSION, type AppConfig, loadConfig } from './config';

export async function createConfiguredApp(overrides: Partial<AppConfig> = {}): Promise<NestExpressApplication> {
  const cfg = loadConfig(overrides);
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(cfg), {
    logger: new RedactingLogger(),
    abortOnError: false
  });

  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxyHops);
  app.use(securityHeaders({ hsts: cfg.webOrigin.startsWith('https://') }));
  app.use(cookieParser());
  app.use((req: Request, _res: Response, next: NextFunction) => clientAddress.run(req.ip, () => holder.run({}, next)));
  // Before anything reads the body: there a JSON file is a file. Its answers are not those of the API either.
  app.use('/dav', (req: Request, res: Response) => void app.get(DavService).handle(req, res));
  // Where programs look first when they only know the name of the server (RFC 6764)
  app.use(/^\/\.well-known\/(caldav|carddav)\/?$/, (_req: Request, res: Response) => void res.redirect(308, '/dav/'));
  // A whole file in one request can take hours. nginx in front ends connections on which nothing moves.
  app.getHttpServer().requestTimeout = 0;
  app.use((req: Request, _res: Response, next: NextFunction) => {
    // Everything else keeps the usual limit
    const late = setTimeout(() => req.complete || req.destroy(), 300_000);
    late.unref();
    req.once('close', () => clearTimeout(late));
    next();
  });
  app.useGlobalFilters(new StructuredExceptionFilter());

  if (cfg.apiDocsEnabled) {
    const doc = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().setTitle('6DAiNAS Cloud API').setVersion(APP_VERSION).build()
    );
    SwaggerModule.setup('api/docs', app, doc);
  }
  return app;
}
