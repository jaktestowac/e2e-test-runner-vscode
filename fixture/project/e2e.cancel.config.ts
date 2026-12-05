import { defineConfig } from 'e2e';
import { web } from '@e2e-dev/web';

// Separate config for SPIKE-03 cancellation runs: long tests outside the main fixture glob.
export default defineConfig({
  tests: 'cancel/**/*.e2e.ts',
  output: '.e2e/cancel-default',
  targets: [
    {
      name: 'wide',
      engine: web(),
      app: { url: 'http://127.0.0.1:0', command: { executable: 'node', args: ['app/server.mjs'], env: { PORT: '{port}' } } },
    },
  ],
});
