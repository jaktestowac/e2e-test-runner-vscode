// Redacted diagnostics for bug reports (PRD FR-10). Copied to the clipboard by the user; nothing is
// sent anywhere. Paths under the home folder or a workspace folder are replaced; no environment
// variables, settings values, test names or file contents are included. No vscode imports.
import { DISPLAY_NAME } from '../identity.ts';
import { redactPath } from '../model/redaction.ts';

export interface ProjectDiagnosticsInput {
  label: string;
  e2eVersion?: string;
  adapter?: string;
  node?: { version: string; source: string; executable: string };
  listed: number;
  stale: boolean;
  error?: string;
  lastStrategy?: string;
}

export interface DiagnosticsInput {
  extensionVersion: string;
  vscodeVersion: string;
  platform: string;
  osRelease: string;
  arch: string;
  trusted: boolean;
  concurrency: string;
  projects: ProjectDiagnosticsInput[];
}

export { redactPath };

/** Redacts every string value before serializing (JSON escaping would hide Windows backslash paths). */
function redactDeep(value: unknown, home: string, folders: readonly string[]): unknown {
  if (typeof value === 'string') return redactPath(value, home, folders);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, home, folders));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactDeep(v, home, folders)]));
  return value;
}

export function buildDiagnostics(input: DiagnosticsInput, home: string, workspaceFolders: readonly string[]): string {
  return JSON.stringify(redactDeep({ generatedBy: `${DISPLAY_NAME}: Copy Diagnostics`, ...input }, home, workspaceFolders), null, 2);
}
