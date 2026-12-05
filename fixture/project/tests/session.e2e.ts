import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('uses the saved session', { session: 'user' }, async ({ app, browser }) => {
  await app.open('/dashboard');
  await expect(browser).toHaveURL(/\/dashboard/);
});
