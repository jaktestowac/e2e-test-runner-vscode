# Compatibility and verification — e2e Test Runner for VS Code

Status as of 2026-12-04. "Verified" means an automated check passed on that platform; everything else is marked.

## Supported versions

| Component | Supported | Notes |
| --- | --- | --- |
| e2e | **0.26.x** | Latest minor only. Newer minors run with an "untested e2e version" warning and strict report checks; older versions are blocked. |
| VS Code | **1.134+** | Tested on **1.134.0**, which is also the declared minimum. |
| Node.js | What e2e requires: `^22.22.3 \|\| >=24.8.0` | Tested with 24.18 (Windows) and 24.x (Linux container). |
| Package managers | npm, pnpm | Both verified on Windows (integration tests). |

## Platform matrix

| Check | Windows 10 | Linux (Debian bookworm, Podman) | macOS |
| --- | --- | --- | --- |
| e2e behaviour spikes (listing, selection, cancellation, output, debugger, progress, agents) | ✅ verified | ✅ verified | ❌ untested |
| Unit + contract tests (196) | ✅ | (platform-independent code) | (platform-independent code) |
| Integration: npm and pnpm, real e2e | ✅ 4/4 | ❌ not run | ❌ untested |
| Extension host: trusted (22), Restricted Mode (3), multi-root (2) | ✅ 27/27 | ⏸ prepared (Linux container run), not run | ❌ untested |
| VSIX smoke (install packaged .vsix, production mode, discovery) | ✅ 3/3 | ⏸ prepared, not run | ❌ untested |

macOS: the extension installs and should work (no platform-specific code beyond Windows `taskkill` and the POSIX login-shell probe), but nothing has run there. Debugger attach and cancellation are the highest-risk areas (ADR 0001).

## M5 features (0.2.0)

| Feature | Evidence |
| --- | --- |
| Step mode | e2e step command mode captured on Windows (SPIKE-08); parser contract-tested; host scenario passes on Windows (pause before step 2, Next → passed). |
| Continuous run | Trigger logic unit-tested (coalescing, stop); host scenario passes on Windows (rerun after a save; no rerun after stop). |
| Initialize e2e Project (quick) | The exact command (`npx --yes e2e@0.26 init --yes`) ran successfully in an empty folder on Windows; the wizard variant and the welcome view are manual checks. |

## M6 settings panel (0.3.0)

| Item | Evidence |
| --- | --- |
| Gated controls | SPIKE-09: e2e 0.26.1 has `--update-snapshots` only; global setup, cache update, setup-only and teardown controls are absent. |
| Message validation, run options, usage store | Unit-tested (typed message schema, Restricted Mode filter, flags, usage totals). |
| Panel behaviour | Host scenarios pass on Windows: config and target toggles, Show browser flags and summary note, setup consumers (setup + its test), usage after a locator-only run, invalid messages rejected, Restricted Mode read-only. |
| "Run on a setup entry runs that setup only" (FR-15 AC) | Not possible with e2e 0.26 (setups run only for tests that need them); the panel runs the tests that use the setup instead (owner decision). |
| Keyboard and screen reader | Manual check; not yet done. |

## M7 history and insights (0.4.0)

| Item | Evidence |
| --- | --- |
| Run ledger, flaky/duration/compare/cost logic, budget estimate | Unit-tested; ledger verdicts checked against the captured 0.26.1 report (flaky, timed-out, attempts). |
| Trace view | Parser unit-tested on two captured `trace.md` files (failed assertion, flaky) and on crafted traversal links (no link or image outside the results folder). |
| Report, comparison, insights documents; CodeLens text; webview messages | Unit-tested (builders are pure; the webview may send only offered action ids). |
| End to end | Host scenarios on Windows, first run: trusted 23/25. The two failures were test bugs (the fixture's `is flaky` test is flaky only while `.flaky-marker` is absent; `executeCodeLensProvider` rejected the TestItem's Uri) and are fixed in the scenarios, **not yet rerun**. Restricted Mode and multi-root suites (incl. the new "CodeLens offers nothing to run" scenario) **not run** (the runner stops after a failed suite). Passing new scenarios: compare + insights + flaky tag, budget guard. |
| Keyboard and screen reader for the new webviews and the history view | Not done (manual). |

## Performance (PRD §4.3)

| Target | Result (Windows, unit guards + 2-run smoke) | Full 30-run measurement |
| --- | --- | --- |
| Extension overhead vs CLI, p95 ≤ 500 ms | In-process work on the real listing: p50 1.5 ms, p95 25 ms | ⏸ not run (`npm run perf`) |
| Tree update for 1,000 variants, p95 ≤ 500 ms | Guard passes (median < 500 ms); smoke p95 64 ms | ⏸ not run |
| Stop acknowledged ≤ 250 ms | Guard passes; smoke 2 ms to the first interrupt rung | ⏸ not run |

## Accessibility (NFR-06)

Native Testing UI and dialogs only, no webviews or custom colours. Tree states have text descriptions; pick-list icons have text labels; every command is in the Command Palette. Doctor output gives each check's status as a word as well as a symbol. Not tested with a screen reader.

## Not verified yet

- Model usage and cost: parsed against e2e's report schema with synthetic data; no live-model run captured (needs a configured model and paid calls).
- Linux extension-host and VSIX runs; full performance run; macOS.
- CI and the weekly `e2e@latest` contract check: not set up yet. Until they are, contract tests run locally before each release.
