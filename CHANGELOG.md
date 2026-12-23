# Changelog

## 0.5.8 — failures at the failing line, models in reports

- **Failure messages at the failing line:** a failed test's message now shows next to the step that failed instead of on the test's first line, also for runs started by a coding agent. On Windows, where e2e 0.26 does not report the step's place, the extension looks for the line in the test; if it cannot tell which one it is, the message stays on the first line. Long messages are broken into lines.
- **Models in reports:** Test Results, the settings panel, the run report, **Compare Runs**, **Show Test Insights** and the agent server's run results name the models a run used (`provider/model`) with their calls, tokens and cost. Steps replayed from e2e's cache are listed under the model that recorded them. Models of coding agents over ACP (Claude Code, Codex) are marked **(ACP)** and count turns, not calls. Runs recorded before 0.5.8 name their models only in the run report, while the run folder exists.
- **e2e: Show Model Summary** compares models over a project's recorded runs: calls, tokens, cost, pass rate and each test's results per model. It is also in the **e2e Run History** menu and the settings panel.
- **Changed:** if you use e2e's HTML reporter, the report of a run started from VS Code or by a coding agent gets a **Models used in this run** block at the top. Reports from `npx e2e run` in a terminal are not changed.

## 0.5.7 — HTML report button in the run history

- **Open a run's HTML report from the history:** in **e2e Run History**, a run whose folder holds e2e's HTML report (`htmlReporter()` from `@e2e-dev/html-reporter` in your config) has a globe button, also on its right-click menu: **Open This Run's HTML Report in Browser**. It opens that run's own page; for a run with several invocations, the last one that wrote a report. Runs without a report, or whose folder **Clean Old Runs** removed, show no button. Trusted workspaces only; in a remote window it shows the file's path instead.

## 0.5.6 — e2e's HTML report and Update e2e

- **The HTML report follows runs from VS Code:** with e2e's HTML reporter (`htmlReporter()` from `@e2e-dev/html-reporter`) in your config, a run started from the Test Explorer, CodeLens or a rerun now also updates `.e2e/report.html` (or `index.html`), as a command-line run does. The page is copied from the run's folder, and its screenshot and video links point into that folder, so they break once **Clean Old Runs** removes it. A run that wrote no report leaves the old page alone. Turn it off with `e2eRunner.updateRootReport`.
- **e2e: Open HTML Report in Browser** opens that report in your browser. With several projects in the workspace it asks which one and shows when each report was written; without a report it says how to add the reporter. Trusted workspaces only; in a remote window (SSH, WSL, container) it shows the file's path instead.
- **e2e: Update e2e** and **e2e: Update e2e (Dry Run)** run `e2e upgrade` in a terminal in the project you pick (the pick shows each installed version). The target is the newest e2e 0.26.x release; when a newer release is out, you can choose it instead, marked as not supported by this extension yet. `e2e` and the `@e2e-dev/*` packages move together, your `^` range is kept for the newest release, and tests are re-listed afterwards. _Dry Run_ only prints the plan.
- **Changed:** **Update e2e** is the first feature that makes a network call of its own: it reads e2e's version list from the npm registry (`npm_config_registry` when set), only when you run it. If that fails, it offers to let e2e pick `latest` itself.


## 0.5.5 — charts, timing and breakdowns in reports and insights

Everything here is computed from data the extension already had: the run history and e2e's own `report.json`. Nothing extra runs and nothing new is stored.

### Run report

- **Outcome bar:** one bar under the tiles with the share of passed, flaky, failed, errored and skipped tests.
- **Timing:** a timeline with one bar per attempt (when it started, how long it took, how many ran at once, where the run waited), with tiles for the time before the first test, attempts running at once and idle time. Hover a bar for the test; click it to reveal the test. Retried tests show each attempt. Rows only keep overlapping attempts apart; they are not workers.
- **Where the time went:** step time by API (`app.open`, `expect.…`, agent steps) for the whole run, plus the time spent outside steps, and the 12 slowest tests split by step kind. Only top-level steps are counted.
- **Run details:** wall time, start, e2e version, system, browser, git branch and commit, and targets.
- **Breakdown:** failures by error code and phase, and outcomes by target, agent and tag (shown when a run has more than one of them).
- **Skipped tests** with the cause and reason e2e reported.
- Timing, run details, breakdown and skipped tests come from the run's `report.json`, so they show only while the run folder exists. After **Clean Old Runs** the report still opens with its stored summary.

### Test insights

- **Trends** (from 2 recorded runs): charts with one bar or point per run for outcomes, pass rate, test time, model cost and tokens. Hover a bar for its numbers, click a bar in the outcomes chart to open that run's report, and open **Data** under a chart for the same numbers as a table. A run with model calls but no reported cost is marked `?`, never drawn as 0.
- **Most-failing tests:** tests that failed, timed out or errored in the recorded runs, most failures first, with their last 10 results.
- **Durations:** median (p50) and 95th percentile (p95) for the slowest tests, and a histogram of all tests by latest duration.
- **Files and folders:** failing and flaky results and test time per test file and per folder.
- **Model cost:** the most expensive tests with their calls and tokens.
- Fixed: in **Model cost per test over time**, a test whose cost was unknown in every run showed a known total of `$0.0000`; it now says "unknown".

### Statistics and comparison

- **Changed:** **e2e: Show Test Statistics** now also opens a view with tiles and bar rankings (targets, agents, tags, top-level describes, folders, files) and links to the Markdown and JSON files. It still writes those files and prints to the output channel as before.
- **Compare Runs** shows one bar of what changed (new failures, still failing, fixed, no pass/fail change, added, removed) and before/after bars for the largest duration changes.

Charts use your theme's colors and are never color-only: each has a legend, hover text, and the same numbers as text.

## 0.5.4 — workspaces with many projects

- **No more listing timeouts on open:** workspaces with many e2e projects no longer hit "TIMEOUT: test listing took longer than …". Projects are listed two at a time while the rest wait with "listing…", and a listing that times out is tried once more.
- **Tests appear at once after a reload:** the Test Explorer shows each project's last listing straight away, marked "refreshing…" until the fresh listing replaces it.
- **Failed listings are visible:** a project whose listing failed says "listing failed" on its row; expand it to see the reason.
- **Refresh one project:** a refresh icon on each project row, and **Refresh Tests in This Project** in the right-click menu of any test, file or project, re-list only that project.

## 0.5.3 — agent runs live in VS Code, tools to triage and debug

### In VS Code

- **Agent runs live in the Test Explorer:** a run a coding agent starts through the `e2e-runner` MCP server shows as **e2e: Coding agent run**, with queued and running tests and each result as it arrives. Stop it from the agent (`cancel_run`); the Stop button does not reach it yet.
- **e2e output kept with the run:** each run folder keeps e2e's console output as `output.log` (the last ~1 MB; home and project paths and secret-looking environment values redacted; not for Debug runs). Open Run Report links to it.
- **Copy Diagnostics** also redacts paths whose drive letter differs in case, and JSON-escaped paths.

### Agent server: running tests

- **Long runs:** `run_tests` and `rerun_failed` return `status: running` after 45 s (was 600 s), below the usual 60 s client timeout. New `wait_for_run` waits for the run to finish; `get_run` on a running run lists the results so far, and progress notifications carry a total.
- **Run by tag or title:** `run_tests` and `plan_run` accept `{ projectId, tags, grep }` and run what `list_tests` shows for the same filters (tests carrying every listed tag).
- New **`run_changed`**: runs the test files changed in git (uncommitted and untracked by default, or against a branch), lists changed non-test files apart, and can only plan (`dryRun`). It runs read-only `git` commands.
- New **`preflight_run`**: checks the project, Node, the run lock, free disk space and (on request) `e2e doctor` before a run, with one `ok` flag.
- **When a selection cannot run exactly:** `plan_run` and the refusal say why for each way the planner tried, and offer up to 3 nearby selections that run exactly, with the tests each adds or drops.
- New **`get_server_status`**: the limits in force and where they come from, each project's run lock, and the runs in progress.

### Agent server: investigating failures

- New **`triage_run`**: a run's failures grouped by cause, largest group first, 20 groups per page, each with a representative's error, its failing trace step and a selection to rerun the group.
- **`get_failure`** now gives the file and line of the failing step (or of the test's declaration when e2e reports no step source, as e2e 0.26 does on Windows) and, with `sourceLines`, the code around it; and for a retried or flaky test, each attempt with its status, error, screenshots and logs.
- New **`get_trace_diff`**: compares a failing test's trace with an earlier one (the newest passing trace, else an earlier failure with another error) and returns the first step that differs.
- New **`get_screenshot`**: a failure screenshot as an image (up to 1 MB), for agents that cannot read local files.
- New **`get_run_output`**: e2e's console output of a run, the last lines, a page, or the lines containing a text.
- New **`get_test_history`**, **`get_test_details`** and **`compare_targets`**: one test's results over time (pass rate, flaky count, durations per profile), everything about one test (skip reason, serial group, sessions, setups, last result), and one test across its targets and agents in a run ("fails on firefox; passes on chromium").

### Agent server: protocol and speed

- MCP protocol version 2025-11-25 (older versions still work). Every tool declares its result shape (`outputSchema`), clients can receive the server's log lines, and four prompts (`triage-last-run`, `fix-failing-test`, `check-flaky`, `cost-review`) plus run reports and traces as attachable resources are offered.
- **Changed:** error results carry their code and message in the text block only (no `structuredContent`).
- The last `e2e list` result is reused until a `.ts`, `.js` or `.json` file in the workspace changes, concurrent calls share one listing, and a run's report is parsed once while it is unchanged.
- `list_tests` shows the same last verdict as the CodeLens: a cancelled run's `interrupted` result no longer replaces an earlier real one.

## 0.5.2

- The settings view in the Testing sidebar is now called **e2e Settings** (was **e2e**). It and the **e2e Run History** view have their own icons.
- **Open Test Evidence:** a file that cannot be opened now shows a warning (and a line in the output channel) instead of a generic command error. A file moved out of the run folder while the list is open is not opened.
- Internal: evidence types (trace, screenshot, log) are handled by one registry, so new types such as video can be added without changing the commands.

## 0.5.1 — docs

Documentation only; the extension itself is unchanged from 0.5.0.

- README: a "Star e2e" badge with the live star count, and a tip that links to the [e2e repository](https://github.com/e2e-inc/e2e).
- README: the status line now says the extension is on the Visual Studio Marketplace.

## 0.5.0 — coding agents (first Marketplace release)

First version published on the Visual Studio Marketplace. It includes everything from the local-only versions 0.1.0–0.4.0 below.


- **Agent MCP server** (`e2e-runner`, ADR 0002): fifteen tools (`list_projects`, `list_tests`, `plan_run`, `run_tests`, `rerun_failed`, `cancel_run`, `get_run`, `list_runs`, `get_failure`, `get_trace`, `get_insights`, `get_regressions`, `compare_runs`, `diagnose_project`, `get_stats`), with the same selection tiers, cost rules and run history as the Test Explorer. Confirmations are tool arguments, and the cost budget is a hard limit for agents.
- **Off by default:** `e2eRunner.agentServer` (also in the panel's new **Coding agents** section, with its status) turns the server on. **VS Code agents** then get it automatically in trusted workspaces. **e2e: Copy MCP Server Config for Coding Agents** copies a `claude mcp add --scope local …` line for Claude Code, plus the JSON form for other clients.
- **Run lock:** one e2e run per project at a time across VS Code and agents (`.e2e/vscode-runs/.lock`).
- **Shared history:** each run writes `run.json` into its run folder. Agent runs appear in the Run History view, and VS Code runs are visible to agents.
- Agent skill: `docs/agents/e2e-runner/SKILL.md`.

## 0.4.0 — history and insights (local only)

- **Run history:** every run from VS Code is recorded per project (last 50, workspace storage). New **e2e Run History** view in the Testing sidebar.
- **Open Run Report:** a report rendered by the extension (e2e 0.26 has no HTML reporter): counts, failures with messages and expected/actual, all results with duration, attempts and cost, links to the test, its source and its trace.
- **Compare Runs** / *Compare with Previous Run*: new failures, fixed, still failing, added, removed, slower, faster, cost changes.
- **Show Test Insights:** flaky tests, tests slower than usual, slowest tests, model cost per test over time. Flaky tests get the `flaky` test tag.
- **Trace view:** Open Test Trace and Show trace on failure show `trace.md` as a step timeline with the screenshot and source links; *Open as Markdown* is still there.
- **CodeLens:** Run · Debug · last result above each test (`e2eRunner.codeLens`).
- **Budget guard:** `e2eRunner.costBudgetPerRun` asks before a run whose estimated model cost (from earlier runs) is above the budget. Off by default.
- Settings panel: *Test Insights*, *Open Run Report* and *Cost per test over time*.

## 0.3.0 — settings panel (local only)

- **e2e panel** in the Testing sidebar: configs and targets, run options (Show browser — one worker, Show trace on failure, one-shot Update snapshots, reveal output, save before run, concurrency, live threshold), Setup (run the tests that use a setup), Model usage (last run per project, session total, most expensive tests), status and actions. Read-only in Restricted Mode; strict CSP; every control also has a setting or command.
- New settings `e2eRunner.showBrowser`, `e2eRunner.showTraceOnFailure`, `e2eRunner.revealOutput`; new commands Select Configs, Toggle Update Snapshots on Next Run, Pin Enabled Configs to Settings, Reset Model Usage Session Total.

## 0.2.0 — advanced workflows (local only)

- **Step Through Test:** run one test step by step with Next / Run Rest / Stop, the held step's line highlighted, the screen's accessibility tree shown at each pause, and the final result in the Testing view (built on e2e's step command mode).
- **Initialize e2e Project** (wizard in a terminal) and **Initialize e2e Project (Quick, Default Answers)** (`e2e init --yes` after a confirmation listing what it writes), pinned to the supported e2e line and the folder's package manager. **Open e2e Repository** and **Open e2e Documentation**. All in the Testing view's "…" menu; a welcome message offers them when no e2e project is found.
- **Renamed** to "e2e Test Runner for VS Code" (ids and settings unchanged).
- **Continuous run** on the Run profile: selected tests rerun after relevant saves, once the project has been re-listed; triggers during a rerun coalesce; stopping cancels a rerun in progress.

## 0.1.0 — first local release (local only)

Run and debug e2e tests from the VS Code Testing view. Supports e2e **0.26.x** (newer minors run with a warning). The extension is verified on Windows with VS Code 1.134; e2e's behaviour was also verified on Linux; macOS is untested. See `docs/release/compatibility.md`.

- **Discovery:** e2e projects found automatically (or via `e2eRunner.configPaths`), multi-root and nested projects, npm and pnpm installs. The tree shows project › file › describe › test › target, refreshes on save, keeps a stale tree with the error when a listing fails, and runs nothing in Restricted Mode.
- **Running:** Run, Run Headed, Run Strict Replay, Run Live (No Cache) and Debug profiles. Exact selection (file:line + exact title + target) checked with a dry-run listing first; batches or asks before running anything extra. Dependencies (setups, serial groups) are disclosed. Live "started" progress, native results with diffs, graceful cancel.
- **Evidence and recovery:** Open Test Trace (trace.md, screenshots, logs), Rerun Last Selection, Rerun Failed Tests, Copy Equivalent CLI Command, Check Project Environment (e2e doctor), Copy Diagnostics, Clean Old Runs (never automatic).
- **Insight:** Show Test Statistics (dry run; by tag, top-level describe, folder, file; JSON and Markdown) and model usage and cost per run and per test, from e2e's report only.
- **Settings:** `configPaths`, `nodePath`, `autoDiscover`, `discoveryDebounceMs`, `discoveryTimeoutMs`, `saveBeforeRun`, `concurrency`, `liveConfirmThreshold`, `artifactRetentionRuns`, `logLevel`.

Known limitations: see the README.
