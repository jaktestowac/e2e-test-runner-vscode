---
name: e2e-runner
description: Run e2e tests and investigate their results through the e2e-runner MCP server (from the e2e Test Runner VS Code extension) - list tests, plan and run a selection, read failures with evidence, rerun failed tests, check flaky tests and model cost. Use when asked to run, rerun, check or debug e2e tests, or to find out why an e2e test fails. Not for writing tests or driving a live app session (use e2e's own skill and the `e2e mcp` server for that).
---

# e2e-runner: run e2e tests and read the results

The `e2e-runner` MCP server runs the project's own e2e install with the same rules as the VS Code extension: exact selection, the replay cache, cost limits, and one shared run history.

## Loop

1. `list_tests` (filter with `file`, `grep`, `target`) and pick the `variantId`s. A variant is one test on one target (and agent).
2. Optional: `plan_run` shows what would run, the equivalent CLI command, and which confirmations it needs.
3. `run_tests` with `{ selection: { variantIds: [...] } }`, or `{ projectId, files: [{ file, line }] }`. `line` is 1-based, and every test declared on that line is selected.
4. For each entry in `failures`, call `get_failure`. It gives the error (message, expected/actual), the end of the trace, and paths to screenshots, logs and the trace. When the cause is earlier than the trace's end, call `get_trace` (`onlyProblems: true`, or page with `fromStep`) before reading files with your own tools.
5. Fix, then `rerun_failed` (default: the latest run). It reruns only the failed variants plus the setups they need.
6. If a test sometimes passes, check `get_insights` for flips before changing it. If it got slow, check `get_regressions`.

Other tools:
- `list_runs`: run ids (newest first) for `get_run`, `compare_runs` and `rerun_failed`.
- `diagnose_project`: when `list_projects` shows `blocked` or `untested-version`, or a run fails before any test starts. Gives problems with remedies, the Node in use and `e2e doctor` checks.
- `get_stats`: test and variant counts by target, agent, tag, describe and folder.

## Rules

- Pass `variantId`, `projectId` and `runId` exactly as returned. Never build them.
- Default profile `run` uses the replay cache. Use `live` only when the user asks: it disables the cache and may bill model calls.
- Error codes:
  - `WIDENING_REQUIRED`: the selection cannot run exactly. `error.data.plan.extra` lists the extra tests. Use `allowExtra: true` only if running them is fine.
  - `LIVE_CONFIRM_REQUIRED`: ask the user, then `confirmLive: true`.
  - `OVER_BUDGET`: stop and tell the user. `maxCostUsd` can only lower the budget.
  - `RUN_LOCKED`: VS Code or another agent is running this project's tests. Wait, then retry.
  - `APP_ALREADY_RUNNING` in a run's notes: something already serves the app URL, often an `e2e mcp` session. Close it first.
- Long runs come back with `status: "running"` after `timeoutSec` (default 600). Poll `get_run` with the `runId`, or `cancel_run`.
- Runs appear in the VS Code extension's run history, and runs made in VS Code are visible here (`get_run`, `compare_runs`).

## Setup

- **Turn it on first:** the server is off by default. Set `e2eRunner.agentServer` to `true`, or tick it in the **Coding agents** section of the e2e panel.
- **VS Code agents:** once it is on, the extension offers the server automatically in a trusted workspace.
- **Claude Code and other clients:** run **e2e: Copy MCP Server Config for Coding Agents** in VS Code and run the copied `claude mcp add --scope local ...` line in the project folder. The JSON form for other clients is in the `e2e` output channel.
