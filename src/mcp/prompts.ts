// MCP prompts (VSF-027): ready workflows a client can offer as slash commands. The rules text is the
// one source for both the prompts and the server `instructions` (server.ts), so they cannot drift.
import { InvalidParams, type PromptProvider } from './protocol.ts';

export interface PromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface PromptDef {
  name: string;
  title: string;
  description: string;
  arguments: PromptArgument[];
  /** The prompt text for these arguments (already checked: required ones are present). */
  text(args: Record<string, string>): string;
}

/** Confirmation and id rules every workflow follows (also part of INSTRUCTIONS). */
export const RULES = `- Ids: pass variantId, projectId and runId exactly as returned; never build them.
- Refusals are errors with a code and the plan: WIDENING_REQUIRED (plan.why says why no exact command exists; try one of plan.alternatives first, which run exactly; call again with allowExtra: true only if running the listed extra tests is acceptable), LIVE_CONFIRM_REQUIRED (live runs may bill model calls: ask the user before confirmLive: true), OVER_BUDGET (do not work around it), RUN_LOCKED (VS Code or another agent is running this project's tests: wait and retry).
- Prefer the default profile 'run' (uses the replay cache). 'live' disables the cache and may call billed models.
- Long runs: run_tests and rerun_failed return status 'running' after timeoutSec (default 45 s); call wait_for_run with the runId until it is finished (get_run shows the results so far), or stop it with cancel_run.`;

const withRules = (steps: string): string => `${steps}\n\nRules:\n${RULES}`;

/** An argument as plain text inside the prompt: one line, no quotes, at most 200 characters. */
const clean = (v: string): string => v.replace(/[\r\n"'`]+/g, ' ').trim().slice(0, 200);

export const promptProvider: PromptProvider = {
  list: () => PROMPTS.map((p) => ({ name: p.name, title: p.title, description: p.description, arguments: p.arguments })),
  get(name, args) {
    const p = PROMPTS.find((x) => x.name === name);
    if (!p) throw new InvalidParams(`unknown prompt ${name}`);
    const values: Record<string, string> = {};
    for (const a of p.arguments) {
      const v = args[a.name] === undefined ? '' : clean(args[a.name]!);
      if (a.required && !v) throw new InvalidParams(`argument ${a.name} is required`);
      if (v) values[a.name] = v;
    }
    return { description: p.description, messages: [{ role: 'user', content: { type: 'text', text: p.text(values) } }] };
  },
};

export const PROMPTS: readonly PromptDef[] = [
  {
    name: 'triage-last-run',
    title: 'Triage the last e2e run',
    description: 'Explain why the latest run failed, test by test, without changing code yet.',
    arguments: [{ name: 'projectId', description: 'Project id from list_projects (default: the only project, or the latest run of any)', required: false }],
    text: (a) =>
      withRules(`Triage the latest e2e run${a['projectId'] ? ` of project ${a['projectId']}` : ''}.
1. triage_run${a['projectId'] ? ` with projectId "${a['projectId']}"` : ''} (latest run): the failures grouped by cause, each with a representative and its failing trace step.
2. For each group's representative, get_failure; when its trace tail is not enough, get_trace with onlyProblems: true.
3. Say which groups look flaky (check get_insights) and which look like real bugs; merge groups that the evidence shows share one cause.
4. Do not change code or rerun yet; end with a short list: cause, affected tests, suggested next step.`),
  },
  {
    name: 'fix-failing-test',
    title: 'Fix a failing e2e test',
    description: 'Find a failing test, read why it failed, fix it, and rerun only the failures.',
    arguments: [{ name: 'test', description: 'Variant id, or part of the test title', required: true }],
    text: (a) =>
      withRules(`Fix the failing e2e test "${a['test']}".
1. If "${a['test']}" is not a variant id, list_tests with grep to find it (lastVerdict shows whether it failed last); get_run with verdicts ["failed", "timed-out", "errored"] gives the latest run's failing variants.
2. get_failure for that run and variant; get_trace (onlyProblems: true) when the cause is earlier than the trace's end; get_screenshot to see the page if needed.
3. Fix the test or the app code with your own tools.
4. rerun_failed for that run (it reruns only the failed variants and their setups), then wait_for_run until finished; repeat from 2 if it still fails.`),
  },
  {
    name: 'check-flaky',
    title: 'Check flaky e2e tests',
    description: 'List the flaky tests of a project and what their failures have in common.',
    arguments: [{ name: 'projectId', description: 'Project id from list_projects', required: true }],
    text: (a) =>
      withRules(`Check the flaky tests of project ${a['projectId']}.
1. get_insights with projectId "${a['projectId']}": take the flaky list (flips, fail rate).
2. For the top few, get_test_history (results and pass rate per profile, the last pass and the first failure after it), then list_runs to find runs where they failed, and get_failure there (its history shows the last verdicts); compare_runs between a failing and a passing run shows what else changed (verdicts, durations).
3. Report each flaky test with its likely cause (timing, data, order, environment) and a suggested fix. Do not rerun tests in a loop to "prove" flakiness.`),
  },
  {
    name: 'cost-review',
    title: 'Review e2e model cost',
    description: 'Where model cost goes in a project and which tests could use the replay cache better.',
    arguments: [{ name: 'projectId', description: 'Project id from list_projects', required: true }],
    text: (a) =>
      withRules(`Review the model cost of project ${a['projectId']}.
1. get_insights with projectId "${a['projectId']}": total known cost, cost per run, most expensive tests.
2. list_runs: which runs were live, and which profile they used.
3. Report the tests that cost most, whether their cost is known or an upper bound, and which could run with the default 'run' profile (replay cache) instead of live. Do not start live runs.`),
  },
];
