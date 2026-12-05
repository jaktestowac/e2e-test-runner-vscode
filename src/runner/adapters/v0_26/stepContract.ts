// Parses e2e 0.26 step command mode output (ADR 0001, SPIKE-08). No vscode imports.
//   Paused (<id>) before step <n> of <title> [<target>]:
//     <api> "<label>" [(<file>:<line>)]
//   Screen:
//     <accessibility tree lines>
//   Next: …
// End of run: "The stepped run has ended." · No controllable run: exit 2, "no run in this directory …".

import type { StepState } from '../../../model/step.ts';

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*m/g;
const PAUSED = /^Paused \((\w+)\) before step (\d+) of (.+) \[([^\]]+)\]:\s*$/;
const STEP = /^\s+(\S+)\s+"(.*)"(?:\s+\((.+):(\d+)\))?\s*$/;

export const stripAnsi = (s: string): string => s.replace(ANSI, '');

export function parseStepOutput(stdout: string, stderr: string, exitCode: number | null): StepState {
  const lines = stripAnsi(stdout).split(/\r?\n/);
  const pausedAt = lines.findIndex((l) => PAUSED.test(l));
  if (pausedAt >= 0) {
    const m = PAUSED.exec(lines[pausedAt]!)!;
    const state: Extract<StepState, { kind: 'paused' }> = {
      kind: 'paused',
      pauseId: m[1]!,
      stepNumber: Number(m[2]),
      testTitle: m[3]!,
      target: m[4]!,
      screen: [],
      log: lines.slice(0, pausedAt).filter((l) => l.trim()),
    };
    const s = STEP.exec(lines[pausedAt + 1] ?? '');
    if (s) {
      state.step = { api: s[1]!, label: s[2]! };
      if (s[3] && s[4]) {
        state.step.file = s[3];
        state.step.line = Number(s[4]);
      }
    }
    const screenAt = lines.findIndex((l, i) => i > pausedAt && l.trim() === 'Screen:');
    if (screenAt >= 0) {
      for (const l of lines.slice(screenAt + 1)) {
        if (/^Next:/.test(l.trim())) break;
        if (l.trim()) state.screen.push(l.replace(/^ {2}/, ''));
      }
    }
    return state;
  }
  const log = lines.filter((l) => l.trim());
  if (log.some((l) => l.includes('The stepped run has ended.'))) return { kind: 'ended', log };
  const err = stripAnsi(stderr).trim();
  if (exitCode === 2 && /no run in this directory can be controlled/.test(err)) return { kind: 'no-run', message: err.split(/\r?\n/)[0]! };
  return { kind: 'error', message: err.split(/\r?\n/)[0] || `e2e step command exited with ${exitCode}`, log };
}
