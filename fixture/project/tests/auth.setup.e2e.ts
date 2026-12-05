import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test.setup('log in', { sessions: ['user'] }, async ({ app, screen, session, browser }) => {
  await app.open('/login');
  await screen.getByLabel('Username').fill('fixture');
  await screen.getByRole('button', 'Sign in').tap();
  await expect(browser).toHaveURL(/\/dashboard/);
  await session.save('user');
});
