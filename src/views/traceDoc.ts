// Trace view (FR-19): turns e2e's trace.md into a Doc — status header, error, a step timeline, the
// screen at failure with its screenshot, and evidence links. It reads the Markdown subset e2e 0.26
// writes (headings, numbered steps with sub-bullets, fenced code, images, links, `code`, **bold**);
// anything else is shown as plain text. Nothing from the file is executed or rendered as HTML.
// Links and images resolve against the test folder and must stay inside the run's results folder.
// No vscode imports; file checks are injected.
import { isAbsolute, join, normalize } from 'node:path';
import { DocBuilder, span, type ActionSpec, type Block, type BuiltDoc, type ListItem, type Span, type Tone } from './doc.ts';

export interface TraceInput {
  markdown: string;
  /** Absolute path of trace.md. */
  tracePath: string;
  /** Absolute test folder (holds trace.md). */
  testDir: string;
  /** Absolute <output>/results folder; every linked file must be inside it. */
  resultsDir: string;
  projectRoot: string;
  /** True when `path` is a regular file strictly inside `dir` (no symlinks). */
  owned(dir: string, path: string): boolean;
}

const FILE_LINE = /^([\w@.\-/]+\.[cm]?[jt]sx?):(\d+)$/;
const GLYPH_TONE: Record<string, Tone> = { '✓': 'pass', '✗': 'fail', '~': 'warn', '–': 'muted', '-': 'muted' };

/** Inline Markdown: `code`, [text](href), **bold**; everything else stays text. */
export function inlineSpans(text: string, link: (href: string, label: string) => Span | undefined, fileLine: (file: string, line: number, label: string) => Span | undefined): Span[] {
  const out: Span[] = [];
  const re = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*]+)\*\*/g;
  let last = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(span(text.slice(last, m.index)));
    if (m[1] !== undefined) {
      const fl = FILE_LINE.exec(m[1]);
      out.push((fl && fileLine(fl[1]!, Number(fl[2]), m[1])) || span(m[1], { code: true }));
    } else if (m[2] !== undefined) out.push(link(m[3]!, m[2]) ?? span(m[2]));
    else out.push(span(m[4]!, { strong: true }));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(span(text.slice(last)));
  return out.filter((s) => s.text.length > 0);
}

/** Tone from a leading ✓/✗ glyph. */
function toned(spans: Span[]): Span[] {
  const first = spans[0];
  if (!first || first.code) return spans;
  const tone = GLYPH_TONE[first.text.trimStart()[0] ?? ''];
  return tone ? [{ ...first, tone }, ...spans.slice(1)] : spans;
}

export function buildTraceDoc(input: TraceInput): BuiltDoc {
  const b = new DocBuilder();
  const resolveInside = (href: string): string | undefined => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || isAbsolute(href)) return undefined; // no URLs, no absolute paths
    const abs = normalize(join(input.testDir, decodeURIComponent(href)));
    return input.owned(input.resultsDir, abs) ? abs : undefined;
  };
  const link = (href: string, label: string): Span | undefined => {
    const abs = resolveInside(href);
    return abs ? b.link(label, { kind: 'openFile', path: abs }, `Open ${label}`) : undefined;
  };
  const fileLine = (file: string, line: number, label: string): Span | undefined => {
    const abs = normalize(join(input.projectRoot, file));
    return input.owned(input.projectRoot, abs) ? { ...b.link(label, { kind: 'openLine', path: abs, line }, `Go to ${label}`), code: true } : undefined;
  };
  const inline = (t: string): Span[] => inlineSpans(t, link, fileLine);

  const lines = input.markdown.replace(/\r\n/g, '\n').split('\n');
  let title = 'Trace';
  let i = 0;
  let para: string[] = [];
  let list: { ordered: boolean; items: ListItem[] } | undefined;
  const flushPara = (): void => {
    if (para.length) b.add({ type: 'para', spans: inline(para.join(' ')) });
    para = [];
  };
  const flushList = (): void => {
    if (list) b.add({ type: 'list', ordered: list.ordered, items: list.items });
    list = undefined;
  };
  const flush = (): void => {
    flushPara();
    flushList();
  };

  while (i < lines.length) {
    const line = lines[i]!;
    const fence = /^```/.exec(line);
    if (fence) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]!); i++) body.push(lines[i]!);
      i++;
      b.add({ type: 'code', text: body.join('\n') });
      continue;
    }
    i++;
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      if (h[1] === '#') title = h[2]!.trim();
      else b.add({ type: 'heading', text: h[2]!.trim(), level: h[1]!.length === 2 ? 2 : 3 });
      continue;
    }
    const img = /^!\[([^\]]*)\]\(([^)\s]+)\)\s*$/.exec(line);
    if (img) {
      flush();
      const abs = resolveInside(img[2]!);
      if (abs) b.add({ type: 'image', path: abs, alt: img[1] || 'screenshot' }, { type: 'actions', spans: [b.link('Open image', { kind: 'openFile', path: abs })] });
      else b.add({ type: 'para', spans: [span(`[image not shown: ${img[1] || img[2]}]`, { tone: 'muted' })] });
      continue;
    }
    const ordered = /^\d+\.\s+(.*)$/.exec(line);
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    const sub = /^\s{2,}[-*]\s+(.*)$/.exec(line);
    if (sub && list && list.items.length) {
      const last = list.items.at(-1)!;
      (last.sub ??= []).push(inline(sub[1]!));
      continue;
    }
    if (ordered || bullet) {
      flushPara();
      const isOrdered = !!ordered;
      if (list && list.ordered !== isOrdered) flushList();
      list ??= { ordered: isOrdered, items: [] };
      list.items.push({ spans: toned(inline((ordered ?? bullet)![1]!)) });
      continue;
    }
    if (line.trim() === '') {
      flush();
      continue;
    }
    flushList();
    // <sub>…</sub> footers and other tags: shown as their text, never as HTML.
    const text = line.replace(/<\/?[a-z][^>]*>/gi, '').trim();
    if (text) para.push(text);
  }
  flush();

  const open: ActionSpec = { kind: 'markdown', path: input.tracePath };
  const actions: Block = { type: 'actions', spans: [b.link('Open as Markdown', open), b.link('Reveal test folder', { kind: 'revealFolder', path: input.testDir })] };
  b.blocks.unshift(actions);
  // The title keeps e2e's glyph (✗ also for flaky); the verdict is in the meta line below it.
  return b.build(title);
}
