// Prepares the e2e fixture workspace used by F5 and the extension-host tests:
// copies fixture/project to fixture/.work/<version> and installs the pinned e2e there (once).
// Usage: npm run fixture
import { VERSIONS, prepare } from '../fixture/harness.mjs';

const version = Object.keys(VERSIONS).at(-1);
const dir = prepare(version);
console.log(`fixture ready: ${dir}`);
