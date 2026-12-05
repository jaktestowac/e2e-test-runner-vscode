// Extension point (PRD §9.6): run profiles. Each maps a mode to CLI flags and a cost policy.
// No vscode imports; the run handler registers them as native TestRunProfiles.

export interface RunProfileProvider {
  readonly id: string;
  readonly label: string;
  readonly kind: 'run' | 'debug';
  readonly isDefault: boolean;
  /** Extra e2e CLI flags. Never combines --strict-cache with --no-cache (FR-09). */
  readonly flags: readonly string[];
  /** 'scale-confirm': ask before running more agent-capable variants than the threshold (D5). */
  readonly costPolicy: 'none' | 'scale-confirm';
  /** Shown in the run summary. */
  readonly description: string;
}

export const PROFILES: readonly RunProfileProvider[] = [
  { id: 'run', label: 'Run', kind: 'run', isDefault: true, flags: [], costPolicy: 'none', description: 'project defaults' },
  { id: 'headed', label: 'Run Headed', kind: 'run', isDefault: false, flags: ['--headed'], costPolicy: 'none', description: 'headed browser' },
  {
    id: 'strict',
    label: 'Run Strict Replay',
    kind: 'run',
    isDefault: false,
    flags: ['--strict-cache'],
    costPolicy: 'none',
    description: 'strict replay (agent.act must replay; agent.assert/waitFor/extract and unrecorded steps can still call a model)',
  },
  { id: 'live', label: 'Run Live (No Cache)', kind: 'run', isDefault: false, flags: ['--no-cache'], costPolicy: 'scale-confirm', description: 'live, no replay cache (model calls may be billed)' },
  // SPIKE-04: one worker, inspector via the debugger's auto-attach, breakpoints through source maps.
  { id: 'debug', label: 'Debug', kind: 'debug', isDefault: true, flags: ['--workers', '1'], costPolicy: 'none', description: 'debug (one worker)' },
];
