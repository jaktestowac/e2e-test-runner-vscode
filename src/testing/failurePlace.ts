// Where a failure is shown in the editor, and how its text is laid out. Pure: no vscode, no file access.
import type { FailedStep, SourceRef } from '../model/results.ts';

const indentOf = (line: string): number => line.length - line.trimStart().length;

/**
 * The line of a failed step inside its test, for reports without step sources (e2e 0.26 on Windows says
 * "unknown"). `declaredLine` is 0-based. Only a sure match counts: exactly one line of the test's body
 * calls the step's method with the step's text; otherwise undefined, and the declaration is used.
 */
export function findStepLine(source: string, declaredLine: number, step: FailedStep): { line: number; column: number } | undefined {
  const lines = source.split(/\r\n|\r|\n/);
  const first = lines[declaredLine];
  const method = step.api.split('.').at(-1);
  if (first === undefined || !method) return undefined;
  // The body ends at the first closing brace that is not indented deeper than the declaration.
  const indent = indentOf(first);
  let end = declaredLine + 1;
  while (end < lines.length && !(lines[end]!.trimStart().startsWith('}') && indentOf(lines[end]!) <= indent)) end++;
  if (end >= lines.length) return undefined;

  // A locator label (`locator("h1")`) is matched by its quoted parts, any other label as it is.
  const quoted = [...step.label.matchAll(/"((?:[^"\\]|\\.)+)"/g)].map((m) => m[1]!);
  const texts = /^\w+\(/.test(step.label) && quoted.length > 0 ? quoted : [step.label];
  if (texts.some((t) => !t)) return undefined;
  const literal = (line: string, t: string): boolean => ["'", '"', '`'].some((q) => line.includes(`${q}${t}${q}`));

  const hits: { line: number; column: number }[] = [];
  for (let i = declaredLine + 1; i < end; i++) {
    const text = lines[i]!;
    const at = text.indexOf(`.${method}(`);
    if (at < 0 || text.trimStart().startsWith('//') || !texts.every((t) => literal(text, t))) continue;
    hits.push({ line: i + 1, column: at + 2 });
  }
  return hits.length === 1 ? hits[0] : undefined;
}

/** Adds the failing place found in the test's source to a step that has none. `declaredLine` is 0-based. */
export function placeFromSource(file: string, declaredLine: number | undefined, step: FailedStep | undefined, read: (file: string) => string | undefined): SourceRef | undefined {
  if (!step || declaredLine === undefined) return undefined;
  const source = read(file);
  const hit = source === undefined ? undefined : findStepLine(source, declaredLine, step);
  return hit && { file, ...hit };
}

export const MESSAGE_WIDTH = 100;

/**
 * Failure text for the editor's failure view, which does not wrap: a long line is broken after ";" and
 * between sentences, then at spaces. Existing line breaks and short lines stay; no character other than
 * a space is dropped, and text without spaces (URLs, selectors) is never cut.
 */
export function layoutMessage(message: string, width = MESSAGE_WIDTH): string {
  return message.split(/\r?\n/).flatMap((line) => (line.length <= width ? [line] : breakLine(line, width))).join('\n');
}

function breakLine(line: string, width: number): string[] {
  const indent = line.slice(0, indentOf(line));
  const out: string[] = [];
  for (const part of line.trim().split(/(?<=;) +|(?<=[.!?]) +(?=[A-Z])/)) {
    let current = indent;
    let empty = true;
    for (const word of part.split(' ')) {
      if (!empty && current.length + 1 + word.length > width) {
        out.push(current);
        current = `${indent}  ${word}`; // continuation lines are indented
        continue;
      }
      current += empty ? word : ` ${word}`;
      empty = false;
    }
    out.push(current);
  }
  return out;
}
