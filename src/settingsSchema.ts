// Validation for e2eRunner.* settings. VS Code does not enforce the package.json schema for values typed
// into settings.json, so every read goes through here: a wrong type falls back to the default, a number is
// rounded and clamped to its range. Must match package.json (test/unit/settingsSchema.test.ts). No vscode imports.

export interface Rule<T> {
  readonly default: T;
  /** The sanitized value, or undefined when `raw` is unusable (the default applies). */
  read(raw: unknown): T | undefined;
}

const bool = (d: boolean): Rule<boolean> => ({ default: d, read: (v) => (typeof v === 'boolean' ? v : undefined) });

const int = (d: number, min: number, max: number): Rule<number> & { min: number; max: number } => ({
  default: d,
  min,
  max,
  read: (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : undefined),
});

/** A decimal number clamped to its range (not rounded). */
const decimal = (d: number, min: number, max: number): Rule<number> & { min: number; max: number } => ({
  default: d,
  min,
  max,
  read: (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined),
});

const oneOf =<const T extends string>(values: readonly T[], d: T): Rule<T> & { values: readonly T[] } => ({
  default: d,
  values,
  read: (v) => (typeof v === 'string' && (values as readonly string[]).includes(v) ? (v as T) : undefined),
});

const str = (d: string): Rule<string> => ({ default: d, read: (v) => (typeof v === 'string' ? v : undefined) });

const strings = (d: readonly string[]): Rule<readonly string[]> => ({
  default: d,
  read: (v) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined),
});

export const SETTINGS = {
  configPaths: strings([]),
  nodePath: str(''),
  autoDiscover: bool(true),
  discoveryDebounceMs: int(500, 100, 10_000),
  discoveryTimeoutMs: int(30_000, 5_000, 600_000),
  saveBeforeRun: oneOf(['prompt', 'always', 'never'], 'prompt'),
  concurrency: oneOf(['serial', 'perProject'], 'serial'),
  liveConfirmThreshold: int(5, 0, 10_000),
  costBudgetPerRun: decimal(0, 0, 10_000),
  codeLens: bool(true),
  updateRootReport: bool(true),
  showBrowser: bool(false),
  showTraceOnFailure: bool(false),
  revealOutput: oneOf(['never', 'onRun', 'onFailure'], 'onFailure'),
  artifactRetentionRuns: int(10, 1, 1_000),
  logLevel: oneOf(['error', 'warn', 'info', 'debug'], 'info'),
  agentServer: bool(false),
} as const;

export type SettingName = keyof typeof SETTINGS;
export type SettingValue<N extends SettingName> = (typeof SETTINGS)[N]['default'];

/** `raw` as a valid value of setting `name`, or its default. */
export function sanitizeSetting<N extends SettingName>(name: N, raw: unknown): SettingValue<N> {
  const rule = SETTINGS[name] as Rule<SettingValue<N>>;
  return raw === undefined ? rule.default : (rule.read(raw) ?? rule.default);
}
