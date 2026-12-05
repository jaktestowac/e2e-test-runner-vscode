import { test } from 'e2e';

// Regex metacharacters in a title, for --grep escaping checks.
test('price is $5 (approx.) [beta] *new*', async () => {});
// A title that is a prefix of the one above, to catch unanchored filters.
test('price is', async () => {});
