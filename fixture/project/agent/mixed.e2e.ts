import { test } from '@e2e-dev/web';

test('plain locator test', async ({ app, browser }) => {
  await app.open('/');
  await browser.locator('h1').waitFor();
});

test('uses the agent', async ({ app, agent }) => {
  await app.open('/');
  await agent.act('click the Log in link');
});
