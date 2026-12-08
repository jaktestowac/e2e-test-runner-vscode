// e2e document view client (run report, comparison, insights, trace; FR-16..FR-19). Renders the Doc sent
// by the extension with DOM APIs and textContent only — never innerHTML — and sends back only
// { type: 'action', id } for actions the extension offered. Images use URIs the extension prepared.
(function () {
  const vscode = acquireVsCodeApi();
  const root = document.getElementById('root');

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

  const run = (id) => vscode.postMessage({ type: 'action', id });

  function spanEl(s) {
    const cls = [s.tone ? `tone-${s.tone}` : '', s.code ? 'code' : '', s.strong ? 'strong' : '', s.nowrap ? 'nowrap' : ''].filter(Boolean).join(' ') || undefined;
    if (typeof s.action === 'string') {
      return el('a', { href: '#', class: cls, title: s.title, role: 'button', text: s.text, on: { click: (e) => (e.preventDefault(), run(s.action)) } });
    }
    return el(s.code ? 'code' : 'span', { class: cls, title: s.title, text: s.text });
  }
  const spans = (list) => (list || []).map(spanEl);

  // ---- charts (VSF-051) ----
  // Inline SVG built with DOM APIs. Geometry is SVG attributes and colours are classes from doc.css: the
  // CSP allows no inline styles. Scale, ticks and every text come from the extension; this only draws.

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const svg = (tag, props, ...children) => {
    const e = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'text') e.textContent = v;
      else if (k === 'on') for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
      else if (v !== undefined && v !== false) e.setAttribute(k, String(v));
    }
    for (const c of children.flat(Infinity)) if (c) e.append(c);
    return e;
  };
  const seriesClass = (s) => `s-${s.tone || 'accent'}${s.faint ? ' faint' : ''}`;

  // One tooltip for the page; positioned through the CSSOM (allowed by the CSP, unlike a style attribute).
  // Hidden from screen readers: it follows the mouse, and the Data table has the same text.
  const tip = el('div', { class: 'chart-tip', 'aria-hidden': 'true', hidden: true });
  const showTip = (ev, title, lines) => {
    tip.replaceChildren(el('div', { class: 'strong', text: title }), ...lines.map((l) => el('div', { text: l })));
    tip.hidden = false;
    tip.style.left = `${Math.max(4, Math.min(ev.clientX + 12, window.innerWidth - tip.offsetWidth - 8))}px`;
    const below = ev.clientY + 16;
    tip.style.top = `${below + tip.offsetHeight > window.innerHeight ? Math.max(4, ev.clientY - tip.offsetHeight - 8) : below}px`;
  };
  const hideTip = () => {
    tip.hidden = true;
  };
  const hover = (title, lines) => ({ mouseenter: (ev) => showTip(ev, title, lines), mousemove: (ev) => showTip(ev, title, lines), mouseleave: hideTip });
  const pointTitle = (p) => (p.note ? `${p.label} · ${p.note}` : p.label);
  const pointLines = (b, p) => b.series.map((s, i) => `${s.label}: ${p.texts[i] ?? ''}`);

  const W = 720;

  function shareSvg(b) {
    const p = b.points[0];
    const H = 16;
    const GAP = 2;
    const shown = b.series.map((s, i) => ({ s, i, v: p.values[i] || 0 })).filter((x) => x.v > 0);
    const room = W - GAP * (shown.length - 1);
    const total = shown.reduce((sum, t) => sum + t.v, 0) || 1;
    // Every segment is at least 2 wide; what that adds is taken from the widest one, so the bar ends at W.
    const widths = shown.map((t) => Math.max(2, (t.v / total) * room));
    const widest = widths.indexOf(Math.max(...widths));
    if (widest >= 0) widths[widest] = Math.max(2, widths[widest] - (widths.reduce((a, c) => a + c, 0) - room));
    let x = 0;
    const marks = shown.map(({ s, i }, k) => {
      const w = widths[k];
      const r = svg('rect', { class: `mark ${seriesClass(s)}`, x: x.toFixed(1), y: 0, width: w.toFixed(1), height: H, rx: 3, on: hover(s.label, [p.texts[i] ?? '']) });
      x += w + GAP;
      return r;
    });
    return svg('svg', { class: 'chart-svg share', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${b.caption}: ${b.series.map((s) => s.label).join(', ')}` }, marks);
  }

  function plotSvg(b) {
    const H = 170;
    const left = 58;
    const right = 8;
    const top = 10;
    const bottom = 22;
    const pw = W - left - right;
    const ph = H - top - bottom;
    const n = b.points.length;
    // Points share the whole plot width, so a few runs are spread out instead of sitting in a corner.
    const band = pw / Math.max(1, n);
    const barW = Math.max(2, Math.min(26, band - 2));
    const y = (v) => top + ph - (Math.max(0, Math.min(v, b.max)) / b.max) * ph;
    const cx = (i) => left + band * i + band / 2;

    const grid = b.ticks.map((t) => [
      svg('line', { class: t.at === 0 ? 'axis-line' : 'grid', x1: left, x2: left + pw, y1: y(t.at).toFixed(1), y2: y(t.at).toFixed(1) }),
      svg('text', { class: 'axis', x: left - 6, y: (y(t.at) + 3.5).toFixed(1), 'text-anchor': 'end', text: t.label }),
    ]);

    // Hover and click area per point, behind the marks (marks let pointer events through).
    const bands = b.points.map((p, i) =>
      svg('rect', {
        class: `band${typeof p.action === 'string' ? ' clickable' : ''}`,
        x: (left + band * i).toFixed(1),
        y: top,
        width: band.toFixed(1),
        height: ph,
        on: { ...hover(pointTitle(p), pointLines(b, p)), ...(typeof p.action === 'string' ? { click: () => run(p.action) } : {}) },
      }),
    );

    const marks = [];
    if (b.kind === 'line') {
      const s = b.series[0];
      // A run without a value breaks the line instead of joining its neighbours.
      let segment = [];
      const flush = () => {
        if (segment.length > 1) marks.push(svg('polyline', { class: `line ${seriesClass(s)}`, points: segment.join(' ') }));
        segment = [];
      };
      b.points.forEach((p, i) => {
        const v = p.values[0];
        if (typeof v !== 'number') return flush();
        segment.push(`${cx(i).toFixed(1)},${y(v).toFixed(1)}`);
      });
      flush();
      b.points.forEach((p, i) => {
        const v = p.values[0];
        if (typeof v === 'number') marks.push(svg('circle', { class: `dot ${seriesClass(s)}`, cx: cx(i).toFixed(1), cy: y(v).toFixed(1), r: n > 30 ? 2.5 : 3.5 }));
      });
    } else {
      b.points.forEach((p, i) => {
        let base = 0;
        b.series.forEach((s, k) => {
          const v = p.values[k];
          if (typeof v !== 'number' || v <= 0) return;
          const y0 = y(base);
          const y1 = y(base + v);
          base += v;
          // 1 px of surface between stacked segments, kept only where the segment is tall enough to lose it.
          const h = y0 - y1;
          const gap = base > v && h > 3 ? 1 : 0;
          marks.push(svg('rect', { class: `mark ${seriesClass(s)}`, x: (cx(i) - barW / 2).toFixed(1), y: y1.toFixed(1), width: barW.toFixed(1), height: Math.max(1, h - gap).toFixed(1), rx: Math.min(2, barW / 2) }));
        });
        if (p.unknown) marks.push(svg('text', { class: 'unknown', x: cx(i).toFixed(1), y: (top + ph - 5).toFixed(1), 'text-anchor': 'middle', text: '?' }));
      });
    }

    // First and last point name the time range; every label would collide at 50 runs.
    // Centred under its point when the band has room for the text, else pinned to the plot's edge.
    const wide = band >= 56;
    const xs = b.labelAll
      ? b.points.map((p, i) => svg('text', { class: 'axis', x: cx(i).toFixed(1), y: H - 6, 'text-anchor': 'middle', text: p.short }))
      : [svg('text', { class: 'axis', x: (wide ? cx(0) : left).toFixed(1), y: H - 6, 'text-anchor': wide ? 'middle' : 'start', text: b.points[0].short })];
    if (n > 1 && !b.labelAll) xs.push(svg('text', { class: 'axis', x: (wide ? cx(n - 1) : left + pw).toFixed(1), y: H - 6, 'text-anchor': wide ? 'middle' : 'end', text: b.points[n - 1].short }));

    return svg('svg', { class: 'chart-svg', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${b.caption}. The same numbers are in the Data table below.` }, grid, bands, marks, xs);
  }

  // A timeline: one bar per point from values[0] for values[1] on a time axis, in row `lane`,
  // coloured by `series`. The bar itself takes the pointer (hover text, click).
  function timelineSvg(b) {
    // No value axis, so no gutter: the plot spans the figure like the rankings below it.
    const left = 2;
    const right = 2;
    const top = 6;
    const rowH = 12;
    const gap = 3;
    const bottom = 22;
    const names = Array.isArray(b.dataColumns) ? b.dataColumns : [];
    // Rows are capped here too: a block that names a huge lane cannot make a huge drawing.
    const laneOf = (p) => (Number.isInteger(p.lane) && p.lane >= 0 ? Math.min(p.lane, 63) : 0);
    const lanes = b.points.reduce((n, p) => Math.max(n, laneOf(p) + 1), 1);
    const ph = lanes * (rowH + gap) - gap;
    const H = top + ph + bottom;
    const pw = W - left - right;
    const x = (v) => left + (Math.max(0, Math.min(v, b.max)) / b.max) * pw;
    const grid = b.ticks.map((t) => [
      svg('line', { class: t.at === 0 ? 'axis-line' : 'grid', x1: x(t.at).toFixed(1), x2: x(t.at).toFixed(1), y1: top, y2: top + ph + 3 }),
      // Labels near an edge are anchored to it, so they are never cut.
      svg('text', { class: 'axis', x: x(t.at).toFixed(1), y: H - 6, 'text-anchor': x(t.at) < left + 24 ? 'start' : x(t.at) > left + pw - 24 ? 'end' : 'middle', text: t.label }),
    ]);
    const marks = b.points.map((p) => {
      const start = typeof p.values[0] === 'number' ? p.values[0] : 0;
      const length = typeof p.values[1] === 'number' ? p.values[1] : 0;
      const lane = laneOf(p);
      const s = b.series[Number.isInteger(p.series) ? p.series : 0] || b.series[0] || {};
      // At least 2 wide so an instant attempt is still a mark; a hairline gap before the next bar.
      const w = Math.max(2, x(start + length) - x(start) - 0.5);
      return svg('rect', {
        class: `mark ${seriesClass(s)}${typeof p.action === 'string' ? ' clickable' : ''}`,
        x: x(start).toFixed(1),
        y: top + lane * (rowH + gap),
        width: w.toFixed(1),
        height: rowH,
        rx: 2,
        on: { ...hover(pointTitle(p), p.texts.map((t, i) => (names[i] ? `${names[i]}: ${t}` : t))), ...(typeof p.action === 'string' ? { click: () => run(p.action) } : {}) },
      });
    });
    return svg('svg', { class: 'chart-svg timeline', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `${b.caption}. The same numbers are in the Data table below.` }, grid, marks);
  }

  // A ranking: one row per point with its label (a link when it has an action), bar and value text.
  // HTML, not SVG: labels wrap or cut with the panel's width. Bar widths are set through the CSSOM.
  function rankRows(b) {
    const bar = (s, v) => {
      const seg = el('span', { class: `hseg ${seriesClass(s)}` });
      seg.style.width = `${((Math.max(0, Math.min(v, b.max)) / b.max) * 100).toFixed(2)}%`;
      return seg;
    };
    return el(
      'div',
      { class: 'hbars', role: 'list' },
      b.points.map((p) => {
        const label =
          typeof p.action === 'string'
            ? el('a', { href: '#', class: 'hlabel', role: 'button', title: p.label, text: p.label, on: { click: (e) => (e.preventDefault(), run(p.action)) } })
            : el('span', { class: 'hlabel', title: p.label, text: p.label });
        const lines = b.grouped
          ? b.series.map((s, i) => el('span', { class: 'hline' }, el('span', { class: 'htrack' }, typeof p.values[i] === 'number' && p.values[i] > 0 ? bar(s, p.values[i]) : null), el('span', { class: 'hsub', text: `${s.label}: ${p.texts[i] ?? ''}` })))
          : [el('span', { class: 'hline' }, el('span', { class: 'htrack' }, b.series.map((s, i) => (typeof p.values[i] === 'number' && p.values[i] > 0 ? bar(s, p.values[i]) : null))))];
        const row = el('div', { class: 'hrow', role: 'listitem' }, label, el('span', { class: 'hlines' }, lines), el('span', { class: 'hval', text: p.value ?? '' }));
        const h = hover(pointTitle(p), pointLines(b, p));
        for (const [ev, fn] of Object.entries(h)) row.addEventListener(ev, fn);
        return row;
      }),
    );
  }

  function chart(b) {
    if (!Array.isArray(b.points) || !Array.isArray(b.series) || !Array.isArray(b.ticks) || b.points.length === 0 || !(b.max > 0)) return null;
    if (!b.points.every((p) => p && Array.isArray(p.values) && Array.isArray(p.texts))) return null;
    const share = b.kind === 'share';
    const rank = b.kind === 'hbars';
    const timeline = b.kind === 'timeline';
    // Data columns: one per series, or the names a timeline gives for its texts.
    const columns = Array.isArray(b.dataColumns) ? b.dataColumns : b.series.map((s) => s.label);
    const legend =
      (b.series.length > 1 && !(rank && b.grouped)) || share
        ? el(
            'ul',
            { class: 'chart-legend' },
            b.series.map((s) => el('li', {}, el('span', { class: `swatch ${seriesClass(s)}`, 'aria-hidden': 'true' }), el('span', { text: s.label }))),
          )
        : null;
    // The table view of the chart: the same numbers as text. The share bar's legend and a ranking's rows
    // already show every number as text.
    const data =
      share || rank
      ? null
      : el(
          'details',
          { class: 'chart-data' },
          el('summary', { text: 'Data' }),
          el(
            'div',
            { class: 'table-wrap' },
            el(
              'table',
              {},
              el('caption', { class: 'sr-only', text: b.caption }),
              el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: b.pointHeader }), columns.map((c) => el('th', { scope: 'col', class: 'num', text: c })))),
              el('tbody', {}, b.points.map((p) => el('tr', {}, el('td', { text: pointTitle(p) }), columns.map((_, i) => el('td', { class: 'num', text: p.texts[i] ?? '' }))))),
            ),
          ),
        );
    const note = typeof b.note === 'string' ? el('p', { class: 'muted chart-note', text: b.note }) : null;
    return el('figure', { class: 'chart' }, el('figcaption', { text: b.caption }), share ? shareSvg(b) : rank ? rankRows(b) : timeline ? timelineSvg(b) : plotSvg(b), legend, note, data);
  }

  function block(b) {
    switch (b.type) {
      case 'chart':
        return chart(b);
      case 'heading':
        return el(b.level === 2 ? 'h2' : 'h3', { text: b.text });
      case 'para':
        return el('p', {}, spans(b.spans));
      case 'stats':
        return el(
          'dl',
          { class: 'stats' },
          b.items.map((i) => el('div', { class: `stat${i.tone ? ` tone-${i.tone}` : ''}` }, el('dt', { text: i.label }), el('dd', { text: i.value }))),
        );
      case 'table': {
        const num = new Set(b.numeric || []);
        return el(
          'div',
          { class: 'table-wrap' },
          el(
            'table',
            {},
            el('caption', { class: 'sr-only', text: b.caption }),
            el('thead', {}, el('tr', {}, b.columns.map((c, i) => el('th', { scope: 'col', class: num.has(i) ? 'num' : undefined, text: c })))),
            el('tbody', {}, b.rows.map((row) => el('tr', {}, row.map((c, i) => el('td', { class: num.has(i) ? 'num' : undefined }, spans(c)))))),
          ),
        );
      }
      case 'code':
        return el('pre', {}, el('code', { text: b.text }));
      case 'image':
        return typeof b.src === 'string' ? el('figure', {}, el('img', { src: b.src, alt: b.alt }), el('figcaption', { class: 'muted', text: b.alt })) : null;
      case 'list':
        return el(
          b.ordered ? 'ol' : 'ul',
          {},
          b.items.map((item) => el('li', {}, spans(item.spans), item.sub && item.sub.length ? el('ul', {}, item.sub.map((s) => el('li', {}, spans(s)))) : null)),
        );
      case 'actions':
        return el('div', { class: 'actions', role: 'group', 'aria-label': 'Actions' }, spans(b.spans));
      default:
        return null;
    }
  }

  function render(doc) {
    hideTip();
    if (!tip.isConnected) document.body.append(tip);
    root.replaceChildren(
      el('header', {}, el('h1', { text: doc.title }), doc.subtitle ? el('p', { class: 'muted', text: doc.subtitle }) : null),
      ...doc.blocks.map(block).filter(Boolean),
    );
    document.title = doc.title;
  }

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m && m.type === 'doc' && m.doc && Array.isArray(m.doc.blocks)) render(m.doc);
  });
  vscode.postMessage({ type: 'ready' });
})();
