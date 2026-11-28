import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { AppModule, type AppModuleOptions } from './app.module';
import { StructuredExceptionFilter } from './common/api-exception.filter';
import { RedactingLogger } from './common/redacting-logger';
import { loadApiRuntimeConfig } from './providers/runtime-config';

export async function createConfiguredApp(options: AppModuleOptions = {}): Promise<INestApplication> {
  const cfg = loadApiRuntimeConfig(options.config);
  const app = await NestFactory.create(AppModule.register(options), {
    logger: new RedactingLogger()
  });

  app.use(cookieParser());
  app.useGlobalFilters(new StructuredExceptionFilter());
  app.enableCors({
    origin: cfg.webOrigin,
    credentials: true
  });

  const swaggerConfig = new DocumentBuilder()
    .setTitle('6DAiNAS Cloud API')
    .setDescription('Milestone 01 Modular Monolith Gateway & Nextcloud Provider Contracts')
    .setVersion('0.1.0')
    .build();
  const doc = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, doc);

  return app;
}
