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
    const cls = [s.tone ? `tone-${s.tone}` : '', s.code ? 'code' : '', s.strong ? 'strong' : ''].filter(Boolean).join(' ') || undefined;
    if (typeof s.action === 'string') {
      return el('a', { href: '#', class: cls, title: s.title, role: 'button', text: s.text, on: { click: (e) => (e.preventDefault(), run(s.action)) } });
    }
    return el(s.code ? 'code' : 'span', { class: cls, title: s.title, text: s.text });
  }
  const spans = (list) => (list || []).map(spanEl);

  function block(b) {
    switch (b.type) {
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
