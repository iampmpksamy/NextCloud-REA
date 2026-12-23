import path from 'node:path';
import { defineConfig } from 'vitest/config';

const root = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: {
      '@dainas/design-tokens': path.resolve(root, 'packages/design-tokens/src/index.ts'),
      '@dainas/shared-types': path.resolve(root, 'packages/shared-types/src/index.ts'),
      '@dainas/safe-http': path.resolve(root, 'packages/safe-http/src/index.ts'),
      '@dainas/cloud-sdk': path.resolve(root, 'packages/cloud-sdk/src/index.ts'),
      '@dainas/ui': path.resolve(root, 'packages/ui/src/index.ts')
    }
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 30000,
    // Setting up a server with several people takes a while on a busy machine. Stopping has its own strict test.
    hookTimeout: 30000
  }
});
