import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { test } from '@e2e-dev/web';
import { expect } from 'e2e';

test('passes', async ({ app, browser }) => {
  await app.open('/');
  await expect(browser.locator('h1')).toHaveText('Fixture home');
});

test('fails on assertion', async ({ app, browser }) => {
  await app.open('/');
  await expect(browser.locator('h1')).toHaveText('Something else');
});

test('is skipped', { skip: 'fixture: intentional skip' }, async ({ app }) => {
  await app.open('/');
});

test('times out', { timeout: 1_000 }, async ({ app }) => {
  await app.open('/slow');
  await new Promise((resolve) => setTimeout(resolve, 5_000));
});

// Fails on the first attempt of each run, passes on retry. The capture script deletes the marker before each run.
test('is flaky', { retries: 1 }, async ({ app }) => {
  await app.open('/');
  const marker = new URL('../.flaky-marker', import.meta.url);
  if (!existsSync(marker)) {
    writeFileSync(marker, '1');
    throw new Error('fixture: first attempt fails');
  }
  expect(readFileSync(marker, 'utf8')).toBe('1');
});

test('tagged smoke', { tags: ['smoke'] }, async ({ app }) => {
  await app.open('/');
});
