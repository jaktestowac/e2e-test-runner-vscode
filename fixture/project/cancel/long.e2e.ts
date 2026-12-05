import { test } from '@e2e-dev/web';

test('finishes quickly', async ({ app }) => {
  await app.open('/');
});

test('sleeps in the body', { timeout: 120_000 }, async ({ app }) => {
  await app.open('/');
  await new Promise((resolve) => setTimeout(resolve, 60_000));
});
