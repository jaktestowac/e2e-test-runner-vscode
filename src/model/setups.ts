// Which setups a test needs and which tests a setup serves (one rule for the panel's Setup section and
// the agent's get_test_details, VSF-036): a setup serves the tests on its target that consume one of
// the sessions it produces. Pure; no vscode imports.
import type { TestVariant } from './types.ts';

/** Setup consumers: tests on the setup's target that use one of its sessions. */
export function setupConsumers(setup: TestVariant, variants: readonly TestVariant[]): TestVariant[] {
  return variants.filter((t) => t.kind === 'test' && t.target === setup.target && t.session !== undefined && setup.sessions.includes(t.session));
}

/** The other variants of a test's serial group on its target: the planner runs them along with it. */
export function serialMates(test: TestVariant, variants: readonly TestVariant[]): TestVariant[] {
  if (test.serialId === undefined) return [];
  return variants.filter((t) => t.id !== test.id && t.serialId === test.serialId && t.target === test.target);
}

/** The setups a test needs: setups on its target that produce the session it consumes. */
export function setupsFor(test: TestVariant, variants: readonly TestVariant[]): TestVariant[] {
  if (test.session === undefined) return [];
  return variants.filter((s) => s.kind === 'setup' && s.target === test.target && s.sessions.includes(test.session!));
}
