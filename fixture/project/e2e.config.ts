import { defineConfig } from 'e2e';
import { web } from '@e2e-dev/web';

const app = {
  url: 'http://127.0.0.1:0',
  command: {
    executable: 'node',
    args: ['app/server.mjs'],
    // Object form: 0.25.0 rejects the function form that 0.26.x accepts (INVALID_CONFIG).
    env: { PORT: '{port}' },
  },
};

// Two chromium targets so multi-target behaviour is testable without a second browser download.
export default defineConfig({
  targets: [
    { name: 'wide', engine: web(), app },
    { name: 'narrow', engine: web(), app },
  ],
});
