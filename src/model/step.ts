// Step mode state, as every adapter reports it (parsed per e2e minor, e.g. v0_26/stepContract.ts).

export interface HeldStep {
  api: string;
  label: string;
  /** Project-relative file and 1-based line, when e2e printed them. */
  file?: string;
  line?: number;
}

export type StepState =
  | { kind: 'paused'; pauseId: string; stepNumber: number; testTitle: string; target: string; step?: HeldStep; screen: string[]; log: string[] }
  | { kind: 'ended'; log: string[] }
  | { kind: 'no-run'; message: string }
  | { kind: 'error'; message: string; log: string[] };

export type StepCommand = 'next' | 'rest' | 'stop';
