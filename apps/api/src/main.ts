import { createConfiguredApp } from './create-app';
import { loadConfig } from './config';

async function bootstrap(): Promise<void> {
  const cfg = loadConfig();
  const app = await createConfiguredApp(cfg);
  app.enableShutdownHooks();
  await app.listen(cfg.port, '0.0.0.0');
  console.log(`6DAiNAS Cloud listens on port ${cfg.port}`);
}

bootstrap().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
