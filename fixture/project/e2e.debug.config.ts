import { defineConfig } from 'e2e';
import { web } from '@e2e-dev/web';

// SPIKE-04: one test to set a breakpoint in.
export default defineConfig({
  tests: 'debug/**/*.e2e.ts',
  output: '.e2e/debug-default',
  targets: [
    {
      name: 'wide',
      engine: web(),
      app: { url: 'http://127.0.0.1:0', command: { executable: 'node', args: ['app/server.mjs'], env: { PORT: '{port}' } } },
    },
  ],
});
