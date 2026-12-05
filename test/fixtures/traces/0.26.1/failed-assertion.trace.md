# ✗ fails on assertion

`tests/outcomes.e2e.ts` · target `narrow` · failed · 6.0s

Ran on: browser `chromium 159.0.8154.6` · user agent `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.8154.6 Safari/537.36`

**ASSERTION_FAILED**

```text
expect.toHaveText failed
locator: locator("h1")
expected: text "Something else"
observed: text "Fixture home" (match count 1)
```

Look at: `tests/outcomes.e2e.ts:10`  

## Steps

1. ✓ `app.open` `/` (595ms)
   - screen: 3 nodes at `/`
2. ✗ `expect.toHaveText` `locator("h1")` (5.0s) — **ASSERTION_FAILED**
   - expect gave up after 50 reads in 5.0s: text "Fixture home" (1 match) x50

## Screen at failure

`http://127.0.0.1:58112/` · viewport 1280x720 · 3 nodes  

![screenshot at failure](attempt-1/screenshots/001-failure.png)

The screen as the agent reads it, one node per line: `#id role "name" text="…" [states]`.

```text
#root document "Home"
 #n2 heading "Fixture home"
 #n3 link "Log in" href="/login"
```

## Evidence

- [screenshot](attempt-1/screenshots/001-failure.png) `.e2e/vscode-runs/20261204T203249-47b778/results/outcomes-fails-on-assertion-4e42c1e233c511ba/attempt-1/screenshots/001-failure.png`
- [screen](attempt-1/screen-at-failure.txt) `.e2e/vscode-runs/20261204T203249-47b778/results/outcomes-fails-on-assertion-4e42c1e233c511ba/attempt-1/screen-at-failure.txt`

<sub>e2e 0.26.1 · run `01a242c2-7b32-79d6-b1b3-9533eb0c3c0a` · the whole run is in `report.json`</sub>
