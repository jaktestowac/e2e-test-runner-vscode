import { describe, test } from 'e2e';

describe('outer', () => {
  describe('inner', () => {
    test('nested leaf', async () => {});
  });
});

describe('checkout', { tags: ['smoke'], serial: true }, () => {
  test('adds an item', async () => {});
  test('pays', async () => {});
});

test.each([{ user: 'Ada' }, { user: 'Grace' }])('signs in as $user', async () => {});

// Two tests declared on the same line: file:line cannot tell them apart.
test('same line A', async () => {}); test('same line B', async () => {});
