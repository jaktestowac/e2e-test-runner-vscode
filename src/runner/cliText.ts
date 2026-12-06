// Display-only CLI text for "e2e: Copy Equivalent CLI Command" (PRD §6.4). The extension never runs
// these strings; it spawns argument arrays. Quoting targets PowerShell on Windows and POSIX shells
// elsewhere. No vscode imports.

export function quoteArg(arg: string, platform: NodeJS.Platform): string {
  if (/^[A-Za-z0-9_./:=,@+-]+$/.test(arg)) return arg;
  // PowerShell and POSIX both treat single quotes literally; they differ in how a quote is escaped.
  return platform === 'win32' ? `'${arg.replaceAll("'", "''")}'` : `'${arg.replaceAll("'", `'\\''`)}'`;
}

export function commandLine(args: readonly string[], platform: NodeJS.Platform): string {
  return args.map((a) => quoteArg(a, platform)).join(' ');
}

export interface CopyCommandInput {
  /** Project root relative to the workspace folder ('' when it is the folder). */
  projectDir: string;
  /** Config path relative to the project root. */
  config: string;
  /** One selection argument list per invocation. */
  invocations: readonly (readonly string[])[];
  profileFlags: readonly string[];
  platform: NodeJS.Platform;
  /** Note shown as a comment (e.g. widened selection). */
  note?: string;
}

export function equivalentCommand(input: CopyCommandInput): string {
  const lines: string[] = [];
  if (input.note) lines.push(`# ${input.note}`);
  if (input.projectDir) lines.push(commandLine(['cd', input.projectDir], input.platform));
  for (const selection of input.invocations) {
    lines.push(commandLine(['npx', 'e2e', 'run', ...selection, '--config', input.config, ...input.profileFlags], input.platform));
  }
  return lines.join('\n');
}
