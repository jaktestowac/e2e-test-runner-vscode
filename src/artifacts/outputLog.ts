// e2e's own output of one invocation, kept with the run (VSF-024): `<run folder>/output.log`, the last
// ~1 MB, with paths redacted like Copy Diagnostics and the values of secret-looking environment
// variables (…KEY, …TOKEN, …SECRET, …PASSWORD, …CREDENTIAL) replaced by their names. Written when
// the invocation ends, for VS Code and agent runs alike (runSession). No vscode imports.
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { redactPath } from '../model/redaction.ts';

export const OUTPUT_LOG = 'output.log';
/** Characters kept (about 1 MB of mostly ASCII output); older output is dropped first. */
export const OUTPUT_LOG_CAP = 1_000_000;

const SECRET_NAME = /(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)/i;
/** Shorter values are too likely to occur in ordinary text to replace safely. */
const MIN_SECRET_LENGTH = 8;

export interface Redaction {
  home: string;
  /** Folders shown as <workspaceN> (the project root). */
  folders: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
}

export function defaultRedaction(folders: readonly string[]): Redaction {
  return { home: homedir(), folders, env: process.env };
}

export function redactOutput(text: string, r: Redaction): string {
  let out = text;
  const secrets = Object.entries(r.env)
    .filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].length >= MIN_SECRET_LENGTH && SECRET_NAME.test(e[0]))
    .sort((a, b) => b[1].length - a[1].length);
  for (const [name, value] of secrets) out = out.split(value).join(`<${name}>`);
  return redactPath(out, r.home, r.folders);
}

/** The last lines of a text (a trailing newline does not count as an empty line). */
export function tailLines(text: string, count: number): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  return lines.slice(-count);
}

export class OutputLog {
  private readonly chunks: string[] = [];
  private size = 0;
  private dropped = 0;
  private readonly cap: number;

  constructor(cap = OUTPUT_LOG_CAP) {
    this.cap = cap;
  }

  append(text: string): void {
    this.chunks.push(text);
    this.size += text.length;
    while (this.size > this.cap && this.chunks.length > 0) {
      const over = this.size - this.cap;
      const first = this.chunks[0]!;
      if (first.length <= over) {
        this.chunks.shift();
        this.size -= first.length;
        this.dropped += first.length;
      } else {
        this.chunks[0] = first.slice(over);
        this.size -= over;
        this.dropped += over;
      }
    }
  }

  /**
   * The kept output, unredacted, with a note when older output was dropped. After a drop the text
   * starts at the next line, so a value cut in half by the cap (a secret's tail) is never kept.
   */
  text(): string {
    let body = this.chunks.join('');
    if (this.dropped === 0) return body;
    // A single line longer than 4 KB is cut where it is (a secret is never that long).
    const nl = body.indexOf('\n');
    const cut = nl >= 0 && nl < 4096 ? nl + 1 : 0;
    body = body.slice(cut);
    return `[${this.dropped + cut} earlier characters dropped; ${OUTPUT_LOG} keeps about the last ${this.cap}]\n${body}`;
  }

  /**
   * Writes `<dir>/output.log` (redacted). Returns its path, or undefined when nothing was written or
   * the folder cannot be written (the run goes on without a log).
   */
  write(dir: string, redaction: Redaction): string | undefined {
    if (this.size === 0 && this.dropped === 0) return undefined;
    try {
      mkdirSync(dir, { recursive: true });
      const path = join(dir, OUTPUT_LOG);
      writeFileSync(path, redactOutput(this.text(), redaction));
      return path;
    } catch {
      return undefined;
    }
  }
}
