---
name: e2e-runner
description: Run e2e tests and investigate their results through the e2e-runner MCP server (from the e2e Test Runner VS Code extension) - list tests, plan and run a selection, read failures with evidence, rerun failed tests, check flaky tests and model cost. Use when asked to run, rerun, check or debug e2e tests, or to find out why an e2e test fails. Not for writing tests or driving a live app session (use e2e's own skill and the `e2e mcp` server for that).
---

# e2e-runner: run e2e tests and read the results

The `e2e-runner` MCP server runs the project's own e2e install with the same rules as the VS Code extension: exact selection, the replay cache, cost limits, and one shared run history.

## Loop

1. `list_tests` (filter with `file`, `grep`, `target`) and pick the `variantId`s. A variant is one test on one target (and agent).
2. Optional: `plan_run` shows what would run, the equivalent CLI command, and which confirmations it needs.
3. `run_tests` with `{ selection: { variantIds: [...] } }`, or `{ projectId, files: [{ file, line }] }`. `line` is 1-based, and every test declared on that line is selected. For a group, use `{ projectId, tags: ["smoke"] }` and/or `{ projectId, grep: "checkout" }`: it runs what `list_tests` shows for the same filters (tests carrying every listed tag).
4. With more than one failure, call `triage_run` first: it groups the failures by cause and gives each group a representative, its failing trace step and a selection to rerun it. Then, for each group's representative (or each entry in `failures`), call `get_failure`. It gives the error (message, expected/actual), the end of the trace, and paths to screenshots, logs and the trace. `location` is the file and line of the failing step (`from: "declaration"` when e2e gave none, as on Windows; `inTest: false` for a helper file); add `sourceLines: 15` to get the code around it. For a retried or flaky test, `attemptList` shows each attempt's status, error and evidence (`decidingAttempt` set the verdict; for a flaky test that is the passing attempt, while `error` is the earlier failure). When the cause is earlier than the trace's end, call `get_trace` (`onlyProblems: true`, or page with `fromStep`) before reading files with your own tools. To look at what the page showed, `get_screenshot` returns a screenshot as an image (default: the last one; up to 1 MB, larger ones come back as a path).
5. Fix, then `rerun_failed` (default: the latest run). It reruns only the failed variants plus the setups they need.
6. If a test sometimes passes, check `get_test_history` (its results and pass rate per profile, and the first failure after its last pass) or `get_insights` for flips before changing it. If it got slow, check `get_regressions`.

Other tools:
- `get_test_details`: one test in full — why it is skipped or filtered, its serial group, the session it needs and the setup that makes it (or, for a setup, the tests that use it), and its last verdict.
- `get_run_output`: e2e's console output of a run, when the 40-line tail in a result is not enough (a warning mid-run, a setup stack trace). Default: the last 100 lines; `grep` finds lines with 2 lines of context; `fromLine` pages.
- `compare_targets`: when a test runs on several targets or agents, shows its results in one run side by side with the split in one line ("fails on firefox; passes on chromium"), and a selection for the targets the run left out.
- `get_trace_diff`: for a test that used to pass, "what is different this time?" — the first step added, missing, changed in status or much slower against the newest earlier passing trace (or, when none was kept, an earlier failure with another error; `base.kind` says which).
- `preflight_run`: before a long or live run, checks what would stop it before any test starts (project and Node, run lock, disk space; `doctor: true` adds `e2e doctor`). `ok: false` means fix that first.
- `run_changed`: before a push, runs the test files changed in git (uncommitted and untracked by default; `base: "main"` compares the branch). Changed files that are not test files are listed apart. `dryRun: true` only plans.
- `get_server_status`: cheap first call. Shows the budget, live threshold and default wait in force (and where each comes from), each project's run lock (who holds it, stale or not) and the runs in progress.
- `list_runs`: run ids (newest first) for `get_run`, `compare_runs` and `rerun_failed`.
- `diagnose_project`: when `list_projects` shows `blocked` or `untested-version`, or a run fails before any test starts. Gives problems with remedies, the Node in use and `e2e doctor` checks.
- `get_stats`: test and variant counts by target, agent, tag, describe and folder.

The server also offers the prompts `triage-last-run` (explain failures, no fixes yet), `fix-failing-test`, `check-flaky` and `cost-review`, which follow the rules below, and resources `e2e-run://{projectId}/{runId}/report` and `…/trace/{variantId}` with the same JSON as `get_run` and `get_trace`.

## Rules

- Pass `variantId`, `projectId` and `runId` exactly as returned. Never build them.
- Default profile `run` uses the replay cache. Use `live` only when the user asks: it disables the cache and may bill model calls.
- Error codes:
  - `WIDENING_REQUIRED`: the selection cannot run exactly. `error.data.plan.extra` lists the extra tests and `plan.why` says why. First try one of `plan.alternatives` (each runs exactly; it says which tests it adds or drops, and `selection` is ready for `run_tests`). Use `allowExtra: true` only if running the extras is fine.
  - `LIVE_CONFIRM_REQUIRED`: ask the user, then `confirmLive: true`.
  - `OVER_BUDGET`: stop and tell the user. `maxCostUsd` can only lower the budget.
  - `RUN_LOCKED`: VS Code or another agent is running this project's tests. Wait, then retry.
  - `APP_ALREADY_RUNNING` in a run's notes: something already serves the app URL, often an `e2e mcp` session. Close it first.
- Long runs come back with `status: "running"` after `timeoutSec` (default 45 s, below the usual 60 s client timeout). Call `wait_for_run` with the `runId` (it waits up to `waitSec`, default 45, max 55) until the status is `finished`, or `cancel_run`. `get_run` shows the results so far.
- Runs appear in the VS Code extension's run history (and live in its Test Explorer while they run), and runs made in VS Code are visible here (`get_run`, `compare_runs`).

## Setup

- **Turn it on first:** the server is off by default. Set `e2eRunner.agentServer` to `true`, or tick it in the **Coding agents** section of the e2e panel.
- **VS Code agents:** once it is on, the extension offers the server automatically in a trusted workspace.
- **Claude Code and other clients:** run **e2e: Copy MCP Server Config for Coding Agents** in VS Code and run the copied `claude mcp add --scope local ...` line in the project folder. The JSON form for other clients is in the `e2e` output channel.
