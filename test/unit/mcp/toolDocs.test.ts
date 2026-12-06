// VSF-047: every MCP tool the server registers is documented for users (README tool list) and for
// agents (docs/agents/e2e-runner/SKILL.md). Names come from the registry, never from a hand-kept list.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { TOOLS } from '../../../src/mcp/tools/index.ts';

const read = (rel: string): string => readFileSync(new URL(`../../../${rel}`, import.meta.url), 'utf8');
/** Registered tool names not written as `name` in the text. */
const missingTools = (text: string): string[] => TOOLS.map((t) => t.name).filter((name) => !text.includes(`\`${name}\``));

for (const doc of ['README.md', 'docs/agents/e2e-runner/SKILL.md']) {
  test(`every registered tool is named in ${doc}`, () => {
    assert.deepEqual(missingTools(read(doc)), [], `add these tools to ${doc}`);
  });
}

test('the check fails when a tool is missing from a document', () => {
  const readme = read('README.md');
  const without = readme.replaceAll('`get_test_history`', 'get test history');
  assert.deepEqual(missingTools(without), ['get_test_history']);
});
