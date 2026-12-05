// Removes the regenerable spike work area (fixture/.work/*) only. Committed evidence is never touched.
// Usage: npm run clean:fixture
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { WORK, dirSize, safeRemove } from './harness.mjs';

if (!existsSync(WORK)) {
  console.log('fixture/.work does not exist; nothing to clean');
} else {
  for (const entry of readdirSync(WORK)) {
    const path = join(WORK, entry);
    console.log(`removing fixture/.work/${entry} (${(dirSize(path) / 1024 / 1024).toFixed(1)} MB)`);
    safeRemove(path);
  }
}
