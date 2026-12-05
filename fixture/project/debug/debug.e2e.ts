import { test } from 'e2e';

// TypeScript-only syntax above the breakpoint, so line mapping is exercised.
interface Pair {
  left: number;
  right: number;
}
type Sum = (pair: Pair) => number;
const sum: Sum = ({ left, right }: Pair): number => left + right;

// The timeout is shorter than the pause the spike holds at the breakpoint.
test('debug target', { timeout: 2_000 }, async () => {
  const pair: Pair = { left: 1, right: 1 };
  const total = sum(pair); // BREAKPOINT LINE (line 14)
  if (total !== 2) throw new Error(`expected 2, got ${total}`);
});
