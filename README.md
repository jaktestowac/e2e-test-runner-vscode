<p align="center">
  <img src="docs/media/hero.gif" alt="e2e Test Runner for VS Code" width="100%">
</p>

<p align="center">
  <img alt="version 0.5.8" src="https://img.shields.io/badge/version-0.5.8-818cf8?style=for-the-badge">
  <img alt="VS Code 1.134+" src="https://img.shields.io/badge/VS%20Code-1.134%2B-007ACC?style=for-the-badge">
  <img alt="e2e 0.26.x" src="https://img.shields.io/badge/e2e-0.26.x-c084fc?style=for-the-badge">
  <img alt="Node 22.22.3+ or 24.8+" src="https://img.shields.io/badge/Node-22.22.3%2B%20%7C%2024.8%2B-3c873a?style=for-the-badge&logo=nodedotjs&logoColor=white">
  <a href="https://github.com/e2e-inc/e2e"><img alt="Star e2e on GitHub" src="https://img.shields.io/github/stars/e2e-inc/e2e?style=for-the-badge&logo=github&label=Star%20e2e&color=facc15"></a>
</p>

<p align="center">
  <a href="#check-this-extension-in-action">Demo</a> ·
  <a href="#-how-it-works">How it works</a> ·
  <a href="#-quick-start">Quick start</a> ·
  <a href="#-features">Features</a> ·
  <a href="#-commands">Commands</a> ·
  <a href="#-known-limitations">Limitations</a> ·
  <a href="#-links">Links</a>
</p>

---

**e2e Test Runner for VS Code** puts [e2e](https://e2e.com/docs) tests into VS Code's native **Testing** view. You can discover tests, run, cancel and debug exactly the ones you pick, open traces, rerun failures and see model usage. It always uses **the project's own e2e installation**, so a run in the editor is the same command you would run in a terminal or in CI.

> [!NOTE]
> Independent project, not affiliated with e2e-inc. Working name; it can change.
> **Status:** 0.5.8, on the Visual Studio Marketplace. Verified on Windows with VS Code 1.134; macOS untested. Details: [compatibility](https://github.com/jaktestowac/e2e-test-runner-vscode/blob/main/docs/release/compatibility.md).

## ◆ What is e2e?

[e2e](https://github.com/e2e-inc/e2e) is an end-to-end testing framework (npm package `e2e`). Tests get fixtures such as `app`, `browser` and `agent`. They mix ordinary locator steps with **agent steps** (`agent.act('…')`) that a model carries out. A **replay cache** records agent steps so later runs can replay them instead of calling the model again. A project defines **targets** (for example `chromium`), setup tests and sessions in `e2e.config.ts`. e2e writes a structured JSON report, traces and screenshots for each run.

```ts
import { test } from "@e2e-dev/web";
import { expect } from "e2e";

test("guest can pay with card", async ({ app, agent, browser }) => {
  await app.open("/checkout");
  await agent.act("fill the card form with test data"); // agent step: replayed or live
  await expect(browser.locator(".receipt")).toBeVisible();
});
```

> [!TIP]
>
> ### ⭐ Enjoying e2e? Give it a star!
>
> This extension exists because of [e2e](https://github.com/e2e-inc/e2e). A star costs you one click. It helps the framework get noticed, tells its maintainers the work matters and keeps agent-driven testing moving forward.
>
> 👉 **[Star e2e-inc/e2e on GitHub](https://github.com/e2e-inc/e2e)** 👈
>
> [![GitHub stars](https://img.shields.io/github/stars/e2e-inc/e2e?style=for-the-badge&logo=github&label=Star%20e2e&color=facc15)](https://github.com/e2e-inc/e2e)

The extension reads all of this: targets, test–target–agent variants, setup dependencies, replayed vs. live agent steps and the report. You see it as tests, results and evidence in VS Code.

## Check this extension in action

**Run a test file.** Start it from the Testing view, watch pass/fail and model usage come in, then open the failed test's trace.

<p align="center">
  <img src="docs/media/demo-run.gif" alt="Animated: run a test file from the Testing view, see pass/fail, model usage and open the failed test's trace" width="100%">
</p>

**Pick a run profile.** Run, Headed, Strict Replay, Live (No Cache) and Debug, each adding its own e2e flag.

<p align="center">
  <img src="docs/media/feature-profiles.gif" alt="Animated: the five run profiles and the flag each one adds" width="100%">
</p>

**Run exactly what you selected.** Selecting two tests builds one e2e command that runs only those two.

<p align="center">
  <img src="docs/media/feature-selection.gif" alt="Animated: selecting two tests builds one exact e2e command" width="100%">
</p>

**Rerun only the failures.** Rerun Failed Tests picks up the three tests that failed and nothing else.

<p align="center">
  <img src="docs/media/feature-rerun.gif" alt="Animated: Rerun Failed Tests reruns only the three failed tests" width="100%">
</p>

**Configure it in one panel.** Configs and targets, run options, setup, model usage, status and actions.

<p align="center">
  <img src="docs/media/feature-panel.gif" alt="Animated: the e2e settings panel scrolled through configs and targets, run options, setup, model usage, status and actions" width="100%">
</p>

**Keep a run history.** Every finished run is recorded with its counts and duration; from there you open its report or compare it with the previous run.

<p align="center">
  <img src="docs/media/feature-history.gif" alt="Animated: the e2e Run History view records a finished run with its counts and duration; hovering it shows Open Run Report and Compare with Previous Run" width="100%">
</p>

**Read the report and trace.** Result counts, the failed test's message, and the trace view with its step timeline and screenshot.

<p align="center">
  <img src="docs/media/feature-report.gif" alt="Animated: a run report with result counts and a failed test's message; Open trace opens the trace view with the step timeline and screenshot" width="100%">
</p>

**Compare two runs.** Each test is marked as a new failure, fixed, still failing, added, removed or slower.

<p align="center">
  <img src="docs/media/compare-runs.gif" alt="Animated: two runs side by side; each test is classified as a new failure, fixed, still failing, added, removed or slower, and the summary counts fill in" width="100%">
</p>

<sub>Animations are illustrations of the real UI (VS Code's own Testing view plus the extension's commands); test names, timings and numbers are examples.</sub>

## ⚙ How it works

<p align="center">
  <img src="docs/media/how-it-works.gif" alt="Diagram: Testing view → extension → the project's e2e CLI → .e2e/vscode-runs report and traces → results back in VS Code" width="100%">
</p>

1. **Discover.** The extension activates when the workspace has an `e2e.config.ts` (or `.mts`, `.js`, `.mjs`). Once the folder is trusted, it runs `e2e list --reporter json` and builds the test tree, and it re-lists after relevant saves.
2. **Select.** Your pick (a test, a file, a project or a mix) becomes one exact e2e command. When one command cannot express it, the extension runs separate batches or asks first. **It never runs more than you chose without asking.**
3. **Run.** It spawns the project's `node_modules/e2e` with a Node found via `e2eRunner.nodePath`, your login shell (nvm/fnm/volta) or PATH. Live progress shows each test as it starts.
4. **Map back.** e2e writes its report, traces, screenshots and logs to `.e2e/vscode-runs/<runId>/`. The extension turns them into pass/fail, inline failure messages, model usage and an **Open Test Trace** link.

## ⚡ Quick start

```bash
npm install
npm run package        # builds e2e-test-runner.vsix
code --install-extension e2e-test-runner.vsix
```

Or in VS Code: _Extensions → … → Install from VSIX…_. Open a folder that contains an `e2e.config.ts` and trust it, and the tests appear in the **Testing** view (beaker icon). A normal npm or pnpm project needs no settings.

No e2e project yet? Run **e2e: Initialize e2e Project** (also in the Testing view's "…" menu).

**Requirements**

|         |                                                                                                                                                          |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VS Code | 1.134 or later (desktop)                                                                                                                                 |
| Node.js | 22.22.3+ or 24.8+ (what e2e 0.26 requires)                                                                                                               |
| e2e     | **0.26.x** installed locally in the project (npm or pnpm). Newer versions work with a warning; older ones are blocked and the supported version is shown |

## ✦ Features

|     | Feature                      | What you get                                                                                                                                    |
| :-: | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 🧪  | **Native Testing view**      | Tests, files and projects in VS Code's tree, gutter icons, Test Results, cancel                                                                 |
| 🎛  | **Five run profiles**        | **Run**, **Run Headed**, **Run Strict Replay**, **Run Live (No Cache)**, **Debug**, from the run button's dropdown or a test's right-click menu |
| 🎯  | **Exact selection**          | Runs only what you picked; asks before running anything extra                                                                                   |
| 🔁  | **Rerun and continuous run** | Rerun Last Selection, Rerun Failed Tests, and _Run Tests Continuously_ on the Run profile                                                       |
| 🔍  | **Traces and evidence**      | Open a result's `trace.md`, screenshots and logs; optionally open the trace automatically when a single-test run fails                          |
| 💸  | **Model usage**              | Model calls, tokens, cached tokens, estimated cost (or _unknown_) and replayed vs. live agent steps, per test and per run                       |
| 🎚  | **Settings panel**           | An **e2e Settings** view in the Testing sidebar for configs, targets, run options, setups and usage                                            |
| 🗂  | **Run history and reports**  | An **e2e Run History** view, a report per run, and a comparison of two runs (new failures, fixed, slower, cost)                                 |
| 📈  | **Test insights**            | Flaky tests (also tagged `flaky` in the Testing view), tests slower than usual, slowest tests, model cost per test over time, trend charts per run |
| 🧭  | **Trace view**               | A failed test's `trace.md` as a step timeline with its screenshot and source links                                                              |
| 🔎  | **CodeLens**                 | Run · Debug · last result above each test                                                                                                       |
| 💰  | **Budget guard**             | Optional per-run cost limit, estimated from earlier runs                                                                                        |
| 📋  | **CLI parity**               | _Copy Equivalent CLI Command_ gives the exact `npx e2e run …` for a test, file or project                                                       |
| 🩺  | **Environment checks**       | _Check Project Environment_ runs the extension's checks plus `e2e doctor`, with next steps                                                      |
| 🛡  | **Workspace Trust aware**    | In Restricted Mode projects are listed with an explanation and nothing runs                                                                     |

### Run profiles

| Profile                 | Use it for                                                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Run**                 | Everyday runs; the only profile with continuous run                                                                                  |
| **Run Headed**          | Watch the browser                                                                                                                    |
| **Run Strict Replay**   | Replay recorded agent steps. Not a no-AI guarantee: `agent.assert`, `waitFor`, `extract` and unrecorded steps can still call a model |
| **Run Live (No Cache)** | Ignore the replay cache; asks first above `e2eRunner.liveConfirmThreshold` tests, because agent steps may call a billed model        |
| **Debug**               | Attach the VS Code debugger (one worker, `--workers 1`)                                                                              |

### Settings panel

The **e2e Settings** view in the Testing sidebar (below Test Explorer) configures the extension without editing `settings.json`:

- **Configs and targets:** a checkbox per config (unchecked configs leave the tree and _Run all_) and per target (the same selection as _e2e: Select Targets_). _Pin to settings_ writes the enabled configs to `e2eRunner.configPaths`.
- **Run options:** _Show browser — one worker_ (normal Run and Debug add `--headed --workers 1`), _Show trace on failure_ (single-test runs), _Update snapshots on the next run only_ (`--update-snapshots`, switches itself off), reveal output, save before run, concurrency, live confirmation threshold.
- **Setup:** each setup test with its sessions and the tests that use it; _Run tests that use it_ (e2e runs a setup only for tests that need it, so a setup cannot run alone).
- **Model usage:** the last run per project (calls, tokens, cached tokens, estimated cost or _unknown_, replayed vs. live agent steps, most expensive tests) and a total for this VS Code session.
- **Status and actions:** e2e version, Node and how it was found, trust; Refresh, Check Environment, Statistics, Clean Old Runs, Copy Diagnostics, Open Settings.

Every control is backed by a setting or a command, so nothing is panel-only. In Restricted Mode the panel is read-only. e2e 0.26 has no global-setup or cache-update flag, so those controls are not shown.

### Model usage and cost

After each run, Test Results and the output channel show the model calls, tokens and e2e's estimated cost. Each agent-backed test shows its own usage and how many agent steps were replayed vs. live. Values come only from e2e's report; when e2e reports no cost, it shows as _unknown_, never 0.

**Models.** The models a run used are named as `provider/model`, with their calls, tokens and cost:

- in Test Results, the **e2e Settings** panel, the run report, **Compare Runs** (when the models changed) and **Show Test Insights**;
- at the top of e2e's HTML report. After a run, the extension adds a short **Models used in this run** block to the page in the run's folder, and so to its copy in `.e2e/`. Pages written by `npx e2e run` in a terminal are not changed;
- in **Show Model Summary**: every model over the recorded runs of a project, with its runs, calls, tokens, cost, pass rate and last use, the results of each test per model, and the models of each run.

A step replayed from e2e's cache calls no model. It is listed under the model that recorded it, marked _replayed_. Models of coding agents (`claudeCode()`, `codex()` or `acp()` from `@e2e-dev/acp`) are marked **(ACP)** and show _turns_ instead of calls: the protocol reports each prompt turn as one call, however many model requests it took. An `acp()` agent with a custom `name` cannot be recognized and is not marked. Runs recorded before this version name no models, except in their run report while the run folder exists.

### Run history, reports and comparison

Each run started from VS Code is recorded and can be opened again later. See [Run history, insights and budget](#run-history-insights-and-budget) for what is stored and how flaky and slow tests are detected.

**e2e Run History view** (Testing sidebar, below the **e2e Settings** panel)

- One row per run, newest first: project and profile, how long ago, the counts (`✓` passed, `✗` failed, `~` flaky, `–` skipped) and the total test time. Cancelled runs are kept and marked _cancelled_.
- The icon gives the outcome: passed, failed, flaky only, or cancelled.
- Expand a run to see its failed and flaky tests.
- Hover a run for **Open Run Report** and **Compare with Previous Run**. Both are also on its right-click menu.
- A run whose folder holds e2e's HTML report (`htmlReporter()` from `@e2e-dev/html-reporter` in your config) also gets a globe button, **Open This Run's HTML Report in Browser**. It opens that run's page; with several invocations, the last one's. The button goes away once **Clean Old Runs** removes the folder.
- The view's title bar has **Show Test Insights**, **Compare Runs** and **Refresh**. **Show Model Summary** and **Clear Run History** are in its "…" menu.

**Run report**

- Tiles for tests, passed, failed, flaky, skipped, errored, test time and model cost, and one bar with the share of each outcome.
- While the run folder exists, **Timing** from e2e's report: a timeline with one bar per attempt (when it started, how long it took, how many ran at once, where the run waited), and where the time went by step (`app.open`, `expect.…`, agent steps, time outside steps) for the run and for its slowest tests.
- While the run folder exists, also from e2e's report: wall time, **Run details** (start, e2e version, system, browser, git branch and commit, targets), a **Breakdown** (failures by error code and phase; outcomes by target, agent and tag) and **Skipped tests** with e2e's cause and reason.
- Links to compare with the previous run, to reveal each run folder and to open e2e's own output (`output.log`).
- **Failures and flaky tests**: e2e's error message for each one, an expected/actual block for assertions, and the attempts of flaky tests (for example _failed → passed_). Each has **Reveal in Test Explorer**, **Go to source** and **Open trace**.
- **Models**: calls, tokens, replayed steps and cost of each model the run used.
- **All results**: every test with its verdict, duration, attempts, cost and models.
- **Open trace** opens the trace view: a step timeline (replayed or live agent steps included), the failure screenshot and links to the source line. _Open as Markdown_ shows the raw `trace.md`.

**Compare runs**

- Pick two runs of the same project with **Compare Runs**, or use **Compare with Previous Run** on a run.
- Tiles count **new failures**, **fixed**, **still failing**, **added**, **removed**, **slower** and **faster**, plus model cost changes.
- One bar divides the tests of both runs into new failures, still failing, fixed, same outcome, added and removed. **Largest duration changes** shows before and after as two bars per test.
- Each group has a table with the verdict or duration before and after. A test name reveals that test in the Test Explorer.
- _Added_ and _removed_ mean the test was in only one of the two runs, for example after you change the selection or a filter.

### Coding agents (MCP)

Coding agents can run tests and read their results through the extension's own MCP server, `e2e-runner`. It uses the same selection, cost rules and run history as the Test Explorer, so runs an agent makes show up in the **e2e Run History** view. While an agent's run is going, the Test Explorer shows it live as **e2e: Coding agent run**: queued and running tests, then each result as it arrives. Stop it from the agent (`cancel_run`); the Stop button does not reach it yet.

<p align="center">
  <img src="docs/media/mcp-agent-run.gif" alt="Animated: a coding agent calls run_tests; the Test Explorer shows 'e2e: Coding agent run (Run)' with tests queued, running and finished live, the run appears in e2e Run History, then the agent calls triage_run and get_failure to find the failing step" width="100%">
</p>

- **Off by default.** Turn it on with `e2eRunner.agentServer` or the **Coding agents** section of the **e2e** panel, which also shows its status. Until then nothing is installed or offered to agents.
- **Tools:** `get_server_status` (limits in force, run locks, runs in progress), `list_projects`, `list_tests`, `plan_run`, `preflight_run` (lock, Node, disk and doctor checks before a run), `run_tests` (by variant ids, files, a whole project, or tags (all of them) / title text), `rerun_failed`, `run_changed` (the test files changed in git), `wait_for_run` (waits for a long run; `run_tests` returns after 45 s by default), `cancel_run`, `get_run`, `get_run_output` (e2e's console output of a run, paged or searched), `list_runs`, `triage_run` (a run's failures grouped by cause), `get_failure` (error, file and line of the failing step or, when e2e gives none, of the test's declaration, each attempt of a retried or flaky test, the end of the trace, paths to screenshots and logs), `compare_targets` (one test across its targets and agents in a run), `get_trace` (the trace's steps, paged), `get_trace_diff` (the first step that differs from an earlier run), `get_screenshot` (a screenshot as an image, up to 1 MB), `get_insights`, `get_test_history` (one test's results and pass rate per profile), `get_test_details` (why a test does not run, its setups and sessions), `get_regressions` (tests that got slower), `compare_runs`, `diagnose_project` (why a project cannot run, with `e2e doctor` checks) and `get_stats` (test counts).
- **Prompts and resources:** clients that show MCP prompts (for example as slash commands) get `triage-last-run`, `fix-failing-test`, `check-flaky` and `cost-review`. Each project's latest run report and any trace can be attached as a resource (`e2e-run://…`).
- **VS Code agents** (for example Copilot agent mode) find the server on their own in a trusted workspace.
- **Claude Code and other clients:** run **e2e: Copy MCP Server Config for Coding Agents**, then run the copied `claude mcp add --scope local …` line in a terminal. The JSON form for other clients is in the **e2e** output.
- **Confirmations:** an agent can't click a dialog, so it has to say yes in the call. It must pass `allowExtra` before a selection that runs extra tests (`plan_run` and the refusal say why no exact command exists and offer up to 3 selections that run exactly), and `confirmLive` before a live run above `e2eRunner.liveConfirmThreshold`. `e2eRunner.costBudgetPerRun` is a hard limit for agents: they can lower it for one call but not raise it.
- **One run at a time per project:** if VS Code is running a project's tests, the agent is told to wait (`RUN_LOCKED`). If an agent is running them, VS Code waits.
- **Not covered:** writing tests and driving a live app. e2e has its own `e2e mcp` server and skill for that.
- An agent skill that describes the workflow ships in `docs/agents/e2e-runner/SKILL.md`. Copy it into your agent's skills folder if your agent uses skills.

**Connect an agent.** _Copy MCP Server Config for Coding Agents_ offers to turn the server on, then copies the `claude mcp add` line to run in a terminal.

<p align="center">
  <img src="docs/media/mcp-setup.gif" alt="Animated: the command palette runs e2e: Copy MCP Server Config for Coding Agents, a notification offers Turn On and Copy, the claude mcp add line is run in a terminal, and the agent lists the e2e-runner tools" width="100%">
</p>

**Confirm billed runs.** A live run above the threshold is refused until the agent asks you and calls again with `confirmLive: true`.

<p align="center">
  <img src="docs/media/mcp-guardrails.gif" alt="Animated: an agent asks for a live run, gets LIVE_CONFIRM_REQUIRED, asks the user, then calls run_tests again with confirmLive: true" width="100%">
</p>

<sub>Animations are illustrations; test names, timings and costs are examples.</sub>

The server is a separate Node process (`dist/mcp.mjs`, about 130 KB, no dependencies). The extension never loads it. While the setting is on, the extension copies it to its global storage on startup, so the copied config keeps working after updates. Turning the setting off stops offering it to VS Code agents; a client you configured yourself keeps its config until you remove it (`claude mcp remove e2e-runner`).

## ⌘ Commands

All commands are in the Command Palette under **e2e:**.

| Command                                         | What it does                                                                                                                                                                                                                        |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Select Targets                                  | Chooses which targets container runs use                                                                                                                                                                                            |
| Rerun Last Selection / Rerun Failed Tests       | Same profile as the last run; dependencies are added again; nothing failed → nothing runs                                                                                                                                           |
| Open Test Trace                                 | Opens a result's `trace.md` in the trace view (step timeline, screenshot, source links; _Open as Markdown_ inside), or its screenshots and logs (also on a test's right-click menu)                                                 |
| Open Run Report                                 | A report of a recorded run: counts, failures with messages and traces, all results with duration, attempts and cost. Also from the **e2e Run History** view and the CodeLens result                                                 |
| Open HTML Report in Browser                     | Opens e2e's HTML report (`.e2e/index.html` or `.e2e/report.html`, written by `htmlReporter()` from `@e2e-dev/html-reporter`) in the system browser; with several projects, asks which one. Trusted workspaces only                    |
| Compare Runs                                    | Two runs of a project side by side: new failures, fixed, still failing, added, removed, slower, faster, cost changes. _Compare with Previous Run_ is on each run in the history view                                                |
| Show Test Insights                              | From recorded runs only: trend charts per run (outcomes, pass rate, test time, model cost), flaky tests, tests slower than usual, slowest tests, model cost per test over time                                                     |
| Show Model Summary                              | From recorded runs only: each model with its runs, calls, tokens, cost, replayed steps and pass rate, results of each test per model, and the models of each run |
| Clear Run History                               | Forgets recorded runs (run folders on disk stay; use Clean Old Runs for those)                                                                                                                                                      |
| Copy Equivalent CLI Command                     | Copies the exact `npx e2e run …` for a test, file or project (right-click menu)                                                                                                                                                     |
| Continuous run                                  | The **Run** profile supports VS Code's continuous run (the eye icon / _Run Tests Continuously_): the selected tests rerun after each relevant save, once the changed project has been re-listed                                     |
| Check Project Environment                       | Extension checks plus `e2e doctor` per project, with next steps                                                                                                                                                                     |
| Show Test Statistics                            | Dry-run listing per project (nothing executed): tests, variants, targets, skips, setups, and tests per tag, top-level describe, folder and file. Printed to the output and written to `.e2e/stats/test-stats-<time>.json` and `.md`, and shown as a view with bar rankings |
| Copy Diagnostics                                | Redacted environment report for bug reports; nothing is sent anywhere                                                                                                                                                               |
| Clean Old Runs                                  | Deletes old run folders created by this extension, after showing them; never automatic                                                                                                                                              |
| Initialize e2e Project                          | Runs e2e's setup wizard (`e2e init`, pinned to the supported e2e line) in a terminal in a folder you pick, with that folder's package manager                                                                                       |
| Initialize e2e Project (Quick, Default Answers) | Shows what `e2e init --yes` will write, asks, runs it, then offers to install dependencies                                                                                                                                          |
| Update e2e / Update e2e (Dry Run)               | Runs `e2e upgrade` in a terminal in a project you pick (it shows the installed e2e version): moves `e2e` and the `@e2e-dev/*` packages in `package.json` to the newest release of the e2e line this extension supports and installs them. When a newer release is out, you choose between the two. The newest release is passed as `latest`, which keeps your `^` range; an older one is saved exactly (e2e's rule). If the version list cannot be read, it offers e2e's own `latest`. _Dry Run_ only prints the plan. Tests are re-listed afterwards; runs from the agent server wait until the update ends. Trusted workspaces only |
| Open e2e Repository / Open e2e Documentation    | Opens github.com/e2e-inc/e2e or e2e.com/docs in the browser                                                                                                                                                                         |
| Refresh Tests / Show Runner Output              | Re-list tests (the refresh icon on a project row, or right-click → _Refresh Tests in This Project_, re-lists only that project) / open the e2e output channel                                                                                                                                                                                         |

### Settings

All settings use the `e2eRunner.` prefix: `configPaths`, `nodePath`, `autoDiscover`, `discoveryDebounceMs`, `discoveryTimeoutMs`, `saveBeforeRun`, `concurrency`, `liveConfirmThreshold`, `costBudgetPerRun`, `showBrowser`, `showTraceOnFailure`, `revealOutput`, `codeLens`, `updateRootReport`, `artifactRetentionRuns`, `logLevel`. See _Settings → Extensions → e2e Test Runner for VS Code_.

### Run history, insights and budget

Each run started from VS Code is recorded per project (the last 50, in VS Code's workspace storage, not in your project): verdicts as e2e reported them (flaky and timed-out included), attempts, durations and model usage. The **e2e Run History** view, run reports, comparisons, insights, the `flaky` test tag and CodeLens results all read from it; nothing extra runs. Runs from the terminal or CI are not recorded.

- **Trends** (in **Show Test Insights**, from 2 recorded runs): charts with one bar or point per run for outcomes, pass rate, test time and model cost. Hover a bar for its numbers, click a bar in the outcomes chart to open that run's report, and open **Data** under a chart for the same numbers as a table. Pass rate counts passed and flaky tests among those that passed, failed, timed out or errored. A run with model calls but no reported cost is marked `?`, never drawn as 0.
- **Most-failing tests:** tests that failed, timed out or errored in the recorded runs, most failures first, with their last 10 results. Skipped and interrupted results are not counted.
- **Durations:** the slowest tests with their median (p50) and 95th percentile (p95) over the last 10 results, and a histogram of all tests by latest duration.
- **Files and folders:** failing and flaky results and test time per test file and per folder.
- **Model cost:** the most expensive tests with their calls and tokens, cost per test over time, and tokens per run.
- **Flaky:** e2e reported the test flaky (passed on retry) at least once, or it switched between pass and fail at least twice, in its last 10 results.
- **Slower than usual:** the latest duration is at least 1.5× and 1 s above the median of at least 3 earlier results.
- **Budget guard** (`e2eRunner.costBudgetPerRun`, USD, 0 = off): before a run, the highest cost each selected test had in earlier runs is added up; above the budget the extension asks first. Tests whose cost e2e did not report are named as unknown and not counted. This is an estimate, not a limit e2e enforces.

### Run output

Runs write their output to `.e2e/vscode-runs/<runId>/` inside the project (e2e requires the output to be inside the project). The folder also keeps e2e's console output as `output.log` (the last ~1 MB; not for Debug runs, whose output goes to the debug console). Your home and project paths are replaced, and so are the values of environment variables whose names contain `KEY`, `TOKEN`, `SECRET`, `PASSWORD`, `PASSWD` or `CREDENTIAL`. Secrets that only your tests load (for example from a `.env` file) are not known to the extension and are not replaced. Add `.e2e/` to your `.gitignore`; the extension offers to copy that line once. e2e keeps a trace for failed tests by default (`trace: 'retain-on-failure'` in the e2e config).

With e2e's HTML reporter (`htmlReporter()` from `@e2e-dev/html-reporter`), each run's page lands in its run folder. When the run ends, the extension copies the newest one to `.e2e/` under the same name (`report.html` by default), so the root report shows the latest run as it does after a command-line run; screenshot and video links point into the run folder, so they break once Clean Old Runs removes it. Turn this off with `e2eRunner.updateRootReport`. Open it with **e2e: Open HTML Report in Browser**.

## ⚠ Known limitations

- **e2e versions:** only 0.26.x is supported; a new e2e minor needs an extension update.
- **macOS** is untested.
- **Model usage and cost** are read from e2e's report; checked against e2e's report schema and reports of live runs with e2e 0.26.0. Missing cost shows as _unknown_.
- **Live progress** shows when each test starts; pass/fail appears when the run's report is read at the end.
- **Debugging** runs one worker (`--workers 1`).
- **Continuous run** is available on the Run profile only (not Headed, Strict, Live or Debug). Agent tests may call a model on every rerun when the replay cache misses.
- **Exact selection:** some selections cannot be expressed as one e2e command; the extension then runs separate batches or asks before running extra tests. It never runs more than you chose without asking.
- **Run folders** under `.e2e/vscode-runs/` are never deleted automatically; use _e2e: Clean Old Runs_.
- **Strict Replay** is not a no-AI guarantee: `agent.assert`, `waitFor`, `extract` and unrecorded steps can still call a model.

## 🛡 Security and privacy

- Listing e2e tests imports the project's config and test files, which runs project code. In an untrusted workspace ([Restricted Mode](https://code.visualstudio.com/docs/editor/workspace-trust)) the extension shows each project with an explanation and runs nothing.
- The extension sends nothing anywhere and has no telemetry. The one network call it makes itself is **Update e2e**, which reads e2e's version list from the npm registry (`npm_config_registry` when set) when you run it. e2e itself has telemetry on by default; set `E2E_TELEMETRY_DISABLED=1` in your environment to turn it off.
- Traces, screenshots and logs may contain sensitive app data.

## 🛠 Develop

```bash
npm install          # dev dependencies (TypeScript, esbuild, test tools)
npm run fixture      # once: prepares a sample e2e project in fixture/.work/0.26.1
```

Open this folder in VS Code and press **F5** (_Run and Debug → Run Extension (fixture workspace)_). A second window, the **Extension Development Host**, opens the sample project with the extension loaded. Open the **Testing** view to see the tests. To try your own project, open its folder in the Extension Development Host window.

<details>
<summary><b>npm scripts</b></summary>

| Script                     | What it does                                                                                                                            |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run build`            | Bundle the extension into `dist/extension.cjs`                                                                                          |
| `npm run typecheck`        | Strict TypeScript check, no output files                                                                                                |
| `npm test`                 | Unit and contract tests (Node's built-in test runner, ~3 s)                                                                             |
| `npm run check`            | Typecheck + tests                                                                                                                       |
| `npm run test:host`        | Extension-host tests in a real VS Code window (trusted, Restricted Mode, multi-root). `VSCODE_VERSION=1.134.0` tests a specific VS Code |
| `npm run test:vsix`        | Builds the VSIX, installs it into a throwaway VS Code and checks it works                                                               |
| `npm run test:integration` | Real e2e runs through the extension's adapter, for npm and pnpm (~30 s)                                                                 |
| `npm run perf`             | Measures the performance targets; writes `docs/release/perf-<platform>.json`                                                            |
| `npm run package`          | Builds `e2e-test-runner.vsix`                                                                                                           |
| `npm run fixture`          | Prepare the sample e2e workspace                                                                                                        |
| `npm run test:spikes`      | Checks over the M0 spike evidence                                                                                                       |

</details>

## 🔗 Links

**e2e**
[Documentation](https://e2e.com/docs) ·
[CLI reference](https://e2e.com/docs/reference/cli) ·
[Configuration](https://e2e.com/docs/reference/config) ·
[Debugging a run](https://e2e.com/docs/debugging) ·
[Repository](https://github.com/e2e-inc/e2e) ·
[npm package](https://www.npmjs.com/package/e2e)

> [!TIP]
>
> ### ⭐ Enjoying e2e? Give it a star!
>
> This extension exists because of [e2e](https://github.com/e2e-inc/e2e). A star costs you one click. It helps the framework get noticed, tells its maintainers the work matters and keeps agent-driven testing moving forward.
>
> 👉 **[Star e2e-inc/e2e on GitHub](https://github.com/e2e-inc/e2e)** 👈
>
> [![GitHub stars](https://img.shields.io/github/stars/e2e-inc/e2e?style=for-the-badge&logo=github&label=Star%20e2e&color=facc15)](https://github.com/e2e-inc/e2e)

**VS Code**
[Testing API](https://code.visualstudio.com/api/extension-guides/testing) ·
[Workspace Trust](https://code.visualstudio.com/docs/editor/workspace-trust) ·
[Install from VSIX](https://code.visualstudio.com/docs/editor/extension-marketplace#_install-from-a-vsix)

**Inspiration**
[Playwright Test for VS Code](https://github.com/microsoft/playwright-vscode): interaction model only; not a dependency or parity commitment.

## 👤 Author

Main developer: **[Freudenberger](https://github.com/Freudenberger)**

Source code and issues: [github.com/jaktestowac/e2e-test-runner-vscode](https://github.com/jaktestowac/e2e-test-runner-vscode)

Made with [jaktestowac.pl](https://jaktestowac.pl) and [AI_Testers](https://aitesters.pl).

## 📄 License

Licensed under the [Apache License, Version 2.0](https://github.com/jaktestowac/e2e-test-runner-vscode/blob/main/LICENSE). Attribution notices are in [NOTICE](https://github.com/jaktestowac/e2e-test-runner-vscode/blob/main/NOTICE).

Created with ❤️💚 for the e2e and test automation community.
