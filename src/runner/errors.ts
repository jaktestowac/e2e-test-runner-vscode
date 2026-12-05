// e2e CLI failures are text on stderr as `CODE: message` with exit code 2 (ADR 0001, SPIKE-01).

export class E2eCliError extends Error {
  readonly code: string;
  readonly exitCode: number | null;
  readonly stderr: string;

  constructor(code: string, message: string, exitCode: number | null, stderr: string) {
    super(message);
    this.name = 'E2eCliError';
    this.code = code;
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

const CODE_LINE = /^([A-Z][A-Z0-9_]{2,}):\s(.*)$/;

/** Finds the first `CODE: message` line; falls back to UNKNOWN with the first non-empty line. */
export function parseCliError(stderr: string, exitCode: number | null): E2eCliError {
  const lines = stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const m = CODE_LINE.exec(line);
    if (m) return new E2eCliError(m[1]!, m[2]!, exitCode, stderr);
  }
  return new E2eCliError('UNKNOWN', lines[0] ?? `e2e exited with code ${exitCode}`, exitCode, stderr);
}
