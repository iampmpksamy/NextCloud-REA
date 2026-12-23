import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { AppModule, type AppModuleOptions } from './app.module';
import { StructuredExceptionFilter } from './common/api-exception.filter';
import { RedactingLogger } from './common/redacting-logger';
import { securityHeaders } from './common/security-headers';
import { loadApiRuntimeConfig } from './providers/runtime-config';

export async function createConfiguredApp(options: AppModuleOptions = {}): Promise<INestApplication> {
  const cfg = loadApiRuntimeConfig(options.config);
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(options), {
    logger: new RedactingLogger()
  });

  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxyHops);
  app.use(securityHeaders({ hsts: cfg.webOrigin.startsWith('https://') }));
  app.use(cookieParser());
  app.useGlobalFilters(new StructuredExceptionFilter());
  app.enableCors({
    origin: cfg.webOrigin,
    credentials: true
  });

  if (cfg.apiDocsEnabled) {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('6DAiNAS Cloud API')
      .setDescription('Modular Monolith Gateway & Nextcloud Provider Contracts')
      .setVersion('0.2.0-dev')
      .build();
    const doc = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, doc);
  }

  return app;
}
