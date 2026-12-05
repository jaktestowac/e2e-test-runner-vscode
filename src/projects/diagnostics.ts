// User-facing problems found while resolving a project. Shown in the tree and the output channel.
export type Severity = 'error' | 'warning';

export interface ProjectDiagnostic {
  severity: Severity;
  /** Stable code for tests and docs, e.g. E2E_NOT_INSTALLED. */
  code: string;
  message: string;
  /** What the user can do about it. */
  remedy?: string;
}

/** "message remedy" as one line; `joiner` separates the two (default a space). */
export const describeDiagnostic = (d: ProjectDiagnostic, joiner = ' '): string => (d.remedy ? `${d.message}${joiner}${d.remedy}` : d.message);

export const diag =(severity: Severity, code: string, message: string, remedy?: string): ProjectDiagnostic =>
  remedy === undefined ? { severity, code, message } : { severity, code, message, remedy };
