import { defineConfig } from 'e2e';
import { web } from '@e2e-dev/web';

// SPIKE-07: one agent-backed test and one plain test, no model configured.
export default defineConfig({
  tests: 'agent/**/*.e2e.ts',
  output: '.e2e/agent-default',
  targets: [
    {
      name: 'wide',
      engine: web(),
      app: { url: 'http://127.0.0.1:0', command: { executable: 'node', args: ['app/server.mjs'], env: { PORT: '{port}' } } },
    },
  ],
});
