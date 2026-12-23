import 'reflect-metadata';
import { createConfiguredApp } from './create-app';
import { loadApiRuntimeConfig } from './providers/runtime-config';

async function bootstrap(): Promise<void> {
  const cfg = loadApiRuntimeConfig();
  const app = await createConfiguredApp({ config: cfg });
  await app.listen(cfg.port, '0.0.0.0');
  console.log(
    `6DAiNAS Cloud API listening on http://0.0.0.0:${cfg.port}${cfg.apiDocsEnabled ? ' (docs: /api/docs)' : ''}`
  );
}

bootstrap().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
