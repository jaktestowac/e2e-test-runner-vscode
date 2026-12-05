// Minimal in-host test runner (CommonJS, loaded by VS Code). Each suite file exports
// `tests: Record<string, () => Promise<void>>`. Runs them in order and reports to stdout.
const path = require('node:path');

exports.run = async function run() {
  const suite = process.env.E2E_RUNNER_SUITE;
  if (!suite) throw new Error('E2E_RUNNER_SUITE is not set');
  const mod = await import(require('node:url').pathToFileURL(path.join(__dirname, `${suite}.mjs`)).href);
  let failed = 0;
  for (const [name, fn] of Object.entries(mod.tests)) {
    const started = Date.now();
    try {
      await fn();
      console.log(`  ok   ${name} (${Date.now() - started} ms)`);
    } catch (e) {
      failed++;
      console.log(`  FAIL ${name}\n       ${String(e && e.stack ? e.stack : e).split('\n').slice(0, 6).join('\n       ')}`);
    }
  }
  console.log(`${suite}: ${Object.keys(mod.tests).length - failed} passed, ${failed} failed`);
  if (failed) throw new Error(`${failed} test(s) failed`);
};
