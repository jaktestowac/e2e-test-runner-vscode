// Extension-owned normalized model (PRD §9.3), shaped by what e2e 0.26 actually emits (ADR 0001).

export type ProjectId = string;
export type VariantId = string;

/** A discovered project as the tree, panel and commands show it. */
export interface ProjectInfo {
  id: ProjectId;
  label: string;
  rootPath: string;
  configPath: string;
}

export interface ProjectContext {
  id: ProjectId;
  /** Absolute path of the directory holding the config (e2e's project root). */
  rootPath: string;
  configPath: string;
  e2eVersion: string;
  /** Absolute path to the project-local CLI entry (node_modules/e2e/dist/cli/bin.js). */
  cliEntry: string;
  nodeExecutable: string;
}

/** Zero-based, ready for vscode.Position. */
export interface SourcePosition {
  /** Project-relative POSIX path of the file that declares the test (may differ from `file` for helpers). */
  file: string;
  line: number;
  column: number;
}

export type VariantKind = 'test' | 'setup';
export type Disposition = 'run' | 'skip' | 'filtered';

/** One runnable unit: a test on one target with one agent. */
export interface TestVariant {
  /** Extension identity: project id + framework result id. Stable across refreshes and runs. */
  id: VariantId;
  /** e2e's result id (sha256); equals report results[].id. */
  frameworkId: string;
  projectId: ProjectId;
  /** Project-relative POSIX path. */
  file: string;
  titlePath: readonly string[];
  source?: SourcePosition;
  target: string;
  agent: string;
  kind: VariantKind;
  tags: readonly string[];
  disposition: Disposition;
  reason?: string;
  serialId?: string;
  /** Session this test consumes. */
  session?: string;
  /** Sessions a setup produces. */
  sessions: readonly string[];
}
