// e2e settings panel client (runs inside the webview). Renders the state sent by the extension with
// DOM APIs and textContent only (no innerHTML with data), and sends typed messages back. It keeps no
// state of its own except which sections are open (VS Code webview state).
(function () {
  const vscode = acquireVsCodeApi();
  const root = document.getElementById('root');
  const saved = vscode.getState() || { open: { configs: true, run: true, usage: true } };
  let state;

  const el = (tag, props, ...children) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'text') e.textContent = v;
      else if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
      else if (v !== undefined && v !== false) e.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of children.flat()) if (c) e.append(c);
    return e;
  };
  const post = (msg) => vscode.postMessage(msg);
  const ro = () => !state.trusted;
  let uid = 0;
  const id = () => `c${++uid}`;

  const num = (n) => Number(n).toLocaleString('en-US');
  const usd = (x) => (x === undefined ? 'unknown' : `$${x < 0.01 ? x.toFixed(4) : x.toFixed(2)}`);
  const plural = (n, word) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;

  /** A collapsible section; `badge` is an optional short text shown at the right of the header. */
  function section(key, title, badge, ...body) {
    const summary = el('summary', {}, el('span', { text: title }), badge ? el('span', { class: `badge${badge.cls ? ` ${badge.cls}` : ''}`, text: badge.text, title: badge.title }) : null);
    const d = el('details', { class: 'section', open: saved.open[key] !== false }, summary, ...body);
    d.addEventListener('toggle', () => {
      saved.open[key] = d.open;
      vscode.setState(saved);
    });
    return d;
  }

  function checkbox(labelText, checked, onChange, desc) {
    const cid = id();
    return el(
      'div',
      { class: 'check' },
      el('input', { type: 'checkbox', id: cid, checked, disabled: ro(), on: { change: (e) => onChange(e.target.checked) } }),
      el('label', { for: cid }, labelText, desc ? el('span', { class: 'desc', text: desc }) : null),
    );
  }

  function field(labelText, cid, ...control) {
    return el('div', { class: 'field' }, el('label', { for: cid, text: labelText }), el('div', { class: 'control' }, ...control));
  }

  function select(labelText, value, options, onChange) {
    const cid = id();
    return field(labelText, cid, el('select', { id: cid, disabled: ro(), on: { change: (e) => onChange(e.target.value) } }, ...options.map(([v, t]) => el('option', { value: v, selected: v === value, text: t }))));
  }

  function usageStats(u, bound) {
    const b = bound ? '≤' : '';
    const row = (k, v, cls) => [el('dt', { class: cls, text: k }), el('dd', { class: cls, text: v })];
    return el(
      'dl',
      { class: 'stats' },
      row('Model calls', num(u.modelCalls)),
      row('Input / output tokens', `${b}${num(u.inputTokens)} / ${b}${num(u.outputTokens)}`),
      row('Cached tokens (model prompt cache)', num(u.cachedTokens ?? u.modelCachedTokens ?? 0)),
      row('Estimated cost', usd(u.costUsd), 'total'),
    );
  }

  function render() {
    uid = 0;
    const s = state;
    const parts = [];
    if (!s.trusted) {
      parts.push(el('div', { class: 'banner', role: 'status' }, el('div', { text: 'Restricted Mode: settings are read-only and nothing runs until the workspace is trusted.' }), el('button', { class: 'primary', text: 'Manage Workspace Trust', on: { click: () => post({ type: 'command', command: 'manageTrust' }) } })));
    }
    const enabled = s.projects.filter((x) => x.enabled);

    // Configs + targets
    const configs = [];
    for (const p of s.projects) {
      configs.push(checkbox(p.label, p.enabled, (v) => post({ type: 'toggleConfig', projectId: p.id, enabled: v })));
      if (p.enabled && p.targets.length) {
        configs.push(el('div', { class: 'tree', role: 'group', 'aria-label': `Targets of ${p.label}` }, ...p.targets.map((t) => checkbox(t.name, t.enabled, (v) => post({ type: 'toggleTarget', projectId: p.id, target: t.name, enabled: v }), 'target'))));
      }
    }
    if (!s.projects.length) configs.push(el('div', { class: 'muted', text: 'No e2e config found.' }));
    configs.push(el('div', { class: 'buttons' }, el('button', { text: 'Pin to settings', title: 'Write the enabled configs to e2eRunner.configPaths', disabled: ro(), on: { click: () => post({ type: 'command', command: 'pinConfigs' }) } })));
    const configBadge = s.projects.length > 1 ? { text: `${enabled.length}/${s.projects.length}`, title: 'Enabled configs' } : null;
    parts.push(section('configs', 'Configs and targets', configBadge, ...configs));

    // Run options
    const st = s.settings;
    const run = [
      checkbox('Show browser — one worker', st.showBrowser, (v) => post({ type: 'setSetting', key: 'showBrowser', value: v })),
      checkbox('Show trace on failure (single-test runs)', st.showTraceOnFailure, (v) => post({ type: 'setSetting', key: 'showTraceOnFailure', value: v })),
    ];
    if (s.gated.updateSnapshots) run.push(checkbox('Update snapshots on the next run only', s.updateSnapshotsNextRun, (v) => post({ type: 'setUpdateSnapshots', enabled: v })));
    run.push(
      el('div', { class: 'spacer' }),
      select('Reveal output', st.revealOutput, [['never', 'never'], ['onRun', 'on every run'], ['onFailure', 'on failure']], (v) => post({ type: 'setSetting', key: 'revealOutput', value: v })),
      select('Save before run', st.saveBeforeRun, [['prompt', 'ask'], ['always', 'always'], ['never', 'never']], (v) => post({ type: 'setSetting', key: 'saveBeforeRun', value: v })),
      select('Concurrency', st.concurrency, [['serial', 'one run at a time'], ['perProject', 'per project']], (v) => post({ type: 'setSetting', key: 'concurrency', value: v })),
    );
    const tid = id();
    run.push(
      field(
        'Confirm live runs above',
        tid,
        el('input', { type: 'number', id: tid, min: 0, max: 10000, value: st.liveConfirmThreshold, disabled: ro(), title: 'Ask before a live run with more tests than this', on: { change: (e) => { const v = Number(e.target.value); if (Number.isInteger(v) && v >= 0 && v <= 10000) post({ type: 'setSetting', key: 'liveConfirmThreshold', value: v }); } } }),
        el('span', { class: 'unit', text: 'tests' }),
      ),
    );
    parts.push(section('run', 'Run options', null, ...run));

    // Setup
    const setups = [];
    for (const p of enabled) {
      for (const su of p.setups) {
        setups.push(
          el(
            'div',
            { class: 'card' },
            el(
              'div',
              { class: 'main' },
              el('div', { class: 'title' }, el('span', { text: su.title }), el('span', { class: 'tag', text: su.target, title: 'Target' })),
              el('div', { class: 'meta', text: `Sessions: ${su.sessions.join(', ') || 'none'} · used by ${plural(su.consumers, 'test')}` }),
            ),
            el('button', { text: 'Run tests that use it', 'aria-label': `Run the ${su.consumers} tests that use setup ${su.title} on ${su.target}`, disabled: ro() || su.consumers === 0, on: { click: () => post({ type: 'runSetupConsumers', projectId: p.id, setupVariantId: su.variantId }) } }),
          ),
        );
      }
    }
    const setupCount = setups.length;
    if (!setups.length) setups.push(el('div', { class: 'muted', text: 'No setup tests in the enabled configs.' }));
    setups.push(el('div', { class: 'hint', text: 'e2e runs a setup only for the tests that need it, so a setup cannot run alone.' }));
    parts.push(section('setup', 'Setup', setupCount ? { text: String(setupCount), title: plural(setupCount, 'setup test') } : null, ...setups));

    // Model usage
    const usage = [];
    for (const p of s.projects.filter((x) => x.usage)) {
      const u = p.usage;
      usage.push(el('div', { class: 'subhead' }, el('span', { text: p.label }), el('span', { class: 'muted', text: 'last run' })));
      const models = u.usage.models.length
        ? [
            el('div', { class: 'subhead' }, el('span', { text: 'Models' })),
            el('ul', { class: 'models' }, ...u.usage.models.map((m) => el('li', {}, el('div', { text: m.acp ? `${m.name} (ACP)` : m.name }), el('div', { class: 'muted', text: m.calls === 0 ? `replayed, ${plural(m.replayedSteps, 'step')}` : `${plural(m.calls, m.acp ? 'turn' : 'call')} · ${num(m.inputTokens + m.outputTokens)} tok · ${usd(m.costUsd)}` })))),
          ]
        : [];
      if (u.usage.modelCalls === 0 && !u.usage.modelTokens && u.usage.costUsd === undefined) usage.push(el('div', { class: 'muted', text: 'No model calls.' }), ...models);
      else {
        usage.push(usageStats({ ...u.usage, cachedTokens: u.usage.modelCachedTokens }, u.usage.upperBound));
        usage.push(el('div', { class: 'hint', text: `Agent steps: ${num(u.replayedSteps)} replayed, ${num(u.liveSteps)} live (e2e replay cache)` }), ...models);
        if (u.topTests.length) {
          usage.push(el('div', { class: 'subhead' }, el('span', { text: 'Most expensive tests' })));
          usage.push(el('ul', { class: 'top' }, ...u.topTests.map((t) => el('li', {}, el('button', { class: 'link', text: t.label, title: `Reveal ${t.label} in Test Explorer`, on: { click: () => post({ type: 'revealTest', variantId: t.variantId }) } }), el('span', { class: 'muted', text: `${usd(t.costUsd)} · ${num(t.tokens)} tok` })))));
        }
      }
    }
    usage.push(el('div', { class: 'subhead' }, el('span', { text: 'This VS Code session' }), el('span', { class: 'muted', text: plural(s.session.runs, 'run') })));
    usage.push(usageStats(s.session, s.session.upperBound));
    usage.push(
      el(
        'div',
        { class: 'buttons' },
        el('button', { text: 'Reset session total', disabled: s.session.runs === 0, on: { click: () => post({ type: 'command', command: 'resetUsage' }) } }),
        el('button', { text: 'Model summary', title: 'Models used across stored runs: calls, tokens, cost, pass rate', disabled: ro(), on: { click: () => post({ type: 'command', command: 'showModels' }) } }),
        el('button', { text: 'Cost per test over time', title: 'Test Insights: model cost of each test across stored runs', disabled: ro(), on: { click: () => post({ type: 'command', command: 'showInsights' }) } }),
      ),
    );
    const usageBadge = s.session.runs > 0 ? { text: usd(s.session.costUsd), title: 'Estimated cost this VS Code session' } : null;
    parts.push(section('usage', 'Model usage', usageBadge, ...usage));

    // Coding agents (agent MCP server, ADR 0002). Off by default.
    const AGENT_STATUS = {
      off: ['tag', 'off'],
      needsTrust: ['tag warn', 'needs workspace trust'],
      noNode: ['tag warn', 'no Node.js found'],
      offered: ['tag ok', 'on — offered to VS Code agents'],
    };
    const [agentCls, agentText] = AGENT_STATUS[s.agentServer] ?? AGENT_STATUS.off;
    parts.push(
      section(
        'agents',
        'Coding agents',
        st.agentServer ? { text: 'on', title: 'Agent MCP server is on' } : null,
        checkbox('Agent MCP server (list, run and rerun tests)', st.agentServer, (v) => post({ type: 'setSetting', key: 'agentServer', value: v })),
        el('dl', { class: 'kv' }, el('dt', { text: 'Status' }), el('dd', {}, el('span', { class: agentCls, text: agentText }))),
        el('div', { class: 'buttons' }, el('button', { text: 'Copy config for other agents', title: 'Copy a "claude mcp add" command; the JSON form goes to the e2e output', disabled: ro() || !st.agentServer, on: { click: () => post({ type: 'command', command: 'copyMcpConfig' }) } })),
        el('div', { class: 'hint', text: 'The server runs project code (it lists and runs tests), so it needs a trusted workspace.' }),
      ),
    );

    // Status
    const status = s.projects.map((p) => {
      const ps = p.status;
      const kv = [];
      if (ps.error) kv.push(el('dt', { text: 'Error' }), el('dd', { class: 'error', text: ps.error }));
      else {
        kv.push(el('dt', { text: 'e2e' }), el('dd', {}, el('span', { text: ps.e2eVersion ?? '?' }), ps.versionWarning ? el('span', { class: 'warn', text: `⚠ ${ps.versionWarning}` }) : null));
        kv.push(el('dt', { text: 'Node' }), el('dd', {}, el('span', { class: 'path', text: ps.node ?? '?', title: ps.node }), ps.nodeSource ? el('span', { class: 'tag', text: ps.nodeSource, title: 'How Node was found' }) : null));
      }
      return el('div', { class: 'card' }, el('div', { class: 'main' }, el('div', { class: 'title', text: p.label }), el('dl', { class: 'kv' }, ...kv)));
    });
    status.push(el('dl', { class: 'kv' }, el('dt', { text: 'Workspace' }), el('dd', {}, el('span', { class: s.trusted ? 'tag ok' : 'tag warn', text: s.trusted ? 'trusted' : 'Restricted Mode' }))));
    const problems = s.projects.filter((p) => p.status.error || p.status.versionWarning).length;
    parts.push(section('status', 'Status', problems ? { text: `⚠ ${problems}`, title: plural(problems, 'config') + ' with a problem' } : null, ...status));

    // Actions
    const action = (text, command) => el('button', { text, disabled: ro() && !['openSettings', 'manageTrust', 'copyDiagnostics'].includes(command), on: { click: () => post({ type: 'command', command }) } });
    parts.push(
      section(
        'actions',
        'Actions',
        null,
        el('div', { class: 'actions' }, action('Refresh Tests', 'refreshTests'), action('Check Environment', 'doctor'), action('Test Statistics', 'showStats'), action('Test Insights', 'showInsights'), action('Open Run Report', 'openReport'), action('Clean Old Runs', 'cleanOldRuns'), action('Copy Diagnostics', 'copyDiagnostics'), action('Open Settings', 'openSettings')),
      ),
    );

    // A rebuild must not feel like a reload: keep the scroll position and the focused control.
    // Control ids are stable across renders (uid restarts at 0), so focus finds the same control.
    // The first render after VS Code recreated the view (it is disposed while hidden) uses the saved position.
    const scrollY = firstRender ? (saved.scrollY ?? 0) : window.scrollY;
    firstRender = false;
    const focused = document.activeElement && root.contains(document.activeElement) ? document.activeElement.id : '';
    root.replaceChildren(...parts);
    window.scrollTo(0, scrollY);
    if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
  }

  // VS Code disposes the view while it is hidden and builds it again when shown: remember where it was.
  let firstRender = true;
  let scrollTimer;
  window.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      saved.scrollY = window.scrollY;
      vscode.setState(saved);
    }, 150);
  });

  // One change often arrives twice (the panel's own refresh and the settings listener); an identical
  // state is not rebuilt.
  let shown = '';
  window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'state') {
      const json = JSON.stringify(e.data.state);
      if (json === shown) return;
      shown = json;
      state = e.data.state;
      render();
    }
  });
  post({ type: 'ready' });
})();
