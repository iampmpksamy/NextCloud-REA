import 'reflect-metadata';
import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { NextcloudProvider } from '@dainas/nextcloud-provider';
import { CsrfGuard } from './common/csrf.guard';
import { RateLimitGuard } from './common/rate-limit.guard';
import { MetadataStoreService } from './database/metadata-store.service';
import { AccountsController, DevicesController } from './modules/accounts/accounts.module';
import { AuthController, AuthService, SessionCleanupService } from './modules/auth/auth.module';
import { SessionGuard } from './modules/auth/session.guard';
import { DiscoveryController, DiscoveryService } from './modules/discovery/discovery.module';
import { FilesController, FilesService } from './modules/files/files.module';
import { PreferencesController } from './modules/preferences/preferences.module';
import { SystemController } from './modules/system/system.module';
import {
  API_RUNTIME_CONFIG,
  CLOUD_STORAGE_PROVIDER,
  loadApiRuntimeConfig,
  type ApiRuntimeConfig,
  type CloudProviderInstance
} from './providers/runtime-config';

export interface AppModuleOptions {
  config?: Partial<ApiRuntimeConfig>;
  provider?: CloudProviderInstance;
}

@Module({})
export class AppModule {
  static register(options: AppModuleOptions = {}): DynamicModule {
    const runtimeConfig = loadApiRuntimeConfig(options.config);
    const provider = options.provider ?? new NextcloudProvider();

    return {
      module: AppModule,
      controllers: [
        SystemController,
        DiscoveryController,
        AuthController,
        AccountsController,
        DevicesController,
        FilesController,
        PreferencesController
      ],
      providers: [
        { provide: API_RUNTIME_CONFIG, useValue: runtimeConfig },
        { provide: CLOUD_STORAGE_PROVIDER, useValue: provider },
        { provide: APP_GUARD, useClass: RateLimitGuard },
        { provide: APP_GUARD, useClass: CsrfGuard },
        MetadataStoreService,
        DiscoveryService,
        AuthService,
        SessionCleanupService,
        SessionGuard,
        FilesService
      ]
    };
  }
}
