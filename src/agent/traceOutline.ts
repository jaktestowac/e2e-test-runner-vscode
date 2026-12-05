// get_trace (ADR 0002, added tools): e2e's trace.md as data an agent can page through — the header
// (status line, error, "Look at"), the numbered steps with their status, duration and sub-bullets,
// and the other `##` sections as plain text. Reads the Markdown subset e2e 0.26 writes (see
// views/traceDoc.ts for the rendered view of the same file). Pure; no vscode, no file access.

export type StepStatus = 'pass' | 'fail' | 'warn' | 'skip' | 'none';

export interface TraceStep {
  /** 1-based step number as e2e printed it. */
  n: number;
  status: StepStatus;
  /** The step line without its number and glyph. */
  text: string;
  durationMs?: number;
  /** Sub-bullets and other lines that belong to the step. */
  details: string[];
}

export interface TraceSection {
  heading: string;
  text: string;
}

export interface TraceOutline {
  title: string;
  /** Lines between the title and the first `##` section (status line, error, hints). */
  header: string;
  steps: TraceStep[];
  /** Every `##` section other than Steps, in file order. */
  sections: TraceSection[];
}

const GLYPH: Record<string, StepStatus> = { '✓': 'pass', '✗': 'fail', '~': 'warn', '–': 'skip', '-': 'skip' };
const STEP = /^(\d+)\.\s+(.*)$/;
const DURATION = /\((\d+(?:\.\d+)?)(ms|s)\)/;

function step(n: number, line: string): TraceStep {
  const glyph = line.trimStart()[0] ?? '';
  const status = GLYPH[glyph];
  const text = (status ? line.trimStart().slice(1) : line).trim();
  const d = DURATION.exec(text);
  return { n, status: status ?? 'none', text, ...(d ? { durationMs: Math.round(Number(d[1]) * (d[2] === 's' ? 1000 : 1)) } : {}), details: [] };
}

/** `<sub>` and other tags become their text; trailing Markdown line-break spaces go. */
const clean = (line: string): string => line.replace(/<\/?[a-z][^>]*>/gi, '').replace(/\s+$/, '');

const trimBlank = (lines: readonly string[]): string => {
  const out = [...lines];
  while (out.length && out[0]!.trim() === '') out.shift();
  while (out.length && out.at(-1)!.trim() === '') out.pop();
  return out.join('\n');
};

export function parseTrace(markdown: string): TraceOutline {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  let title = 'Trace';
  const header: string[] = [];
  const steps: TraceStep[] = [];
  const sections: { heading: string; lines: string[] }[] = [];
  let current: { heading: string; lines: string[] } | undefined;
  let inFence = false;
  for (const raw of lines) {
    const line = clean(raw);
    if (/^```/.test(line)) inFence = !inFence;
    if (!inFence) {
      const h1 = /^#\s+(.*)$/.exec(line);
      if (h1 && !current && header.length === 0) {
        title = h1[1]!.trim();
        continue;
      }
      const h2 = /^##\s+(.*)$/.exec(line);
      if (h2) {
        current = { heading: h2[1]!.trim(), lines: [] };
        sections.push(current);
        continue;
      }
    }
    if (!current) {
      header.push(line);
      continue;
    }
    if (current.heading === 'Steps' && !inFence) {
      const m = STEP.exec(line);
      if (m) {
        steps.push(step(Number(m[1]), m[2]!));
        continue;
      }
      if (line.trim() === '') continue;
      const last = steps.at(-1);
      if (last) {
        last.details.push(line.trim().replace(/^[-*]\s+/, ''));
        continue;
      }
    }
    current.lines.push(line);
  }
  return {
    title,
    header: trimBlank(header),
    steps,
    sections: sections.filter((s) => s.heading !== 'Steps').map((s) => ({ heading: s.heading, text: trimBlank(s.lines) })),
  };
}
