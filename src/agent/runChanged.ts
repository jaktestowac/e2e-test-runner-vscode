// run_changed (VSF-032): the test files changed in git, intersected with the listing, planned or run
// as a `files` selection with run_tests' confirmations, budget and lock. Changed files that are not
// test files are reported, not followed (helpers and app code: proposal #45). No vscode imports.
import type { ProjectId } from '../model/types.ts';
import { changedFiles, type GitRunner } from './changedFiles.ts';
import type { AgentTools } from './runTools.ts';
import { AgentError, type PlanRunResult, type RunFlags, type RunProgress, type RunTestsResult } from './types.ts';

export interface RunChangedInput extends RunFlags {
  projectId?: ProjectId | undefined;
  base?: string | undefined;
  includeUncommitted?: boolean | undefined;
  /** Only plan (like plan_run); start nothing. */
  dryRun?: boolean | undefined;
}

export interface RunChangedResult {
  projectId: ProjectId;
  base: string;
  /** Changed test files (project-relative), the ones planned or run. */
  testFiles: string[];
  /** Changed files that are not test files (not followed). */
  otherFiles: string[];
  plan?: PlanRunResult;
  run?: RunTestsResult;
}

export async function runChanged(tools: AgentTools, input: RunChangedInput, onProgress?: (p: RunProgress) => void, signal?: AbortSignal, git?: GitRunner): Promise<RunChangedResult> {
  const projects = await tools.projects();
  const info = input.projectId !== undefined ? projects.find((p) => p.id === input.projectId) : projects.length === 1 ? projects[0] : undefined;
  if (!info) throw new AgentError(input.projectId !== undefined ? 'UNKNOWN_PROJECT' : 'BAD_INPUT', input.projectId !== undefined ? `no e2e project with id ${input.projectId}; call list_projects` : 'several projects: give projectId (from list_projects)');
  const { files, base } = await changedFiles(info.rootPath, { base: input.base, includeUncommitted: input.includeUncommitted }, git, signal);
  const testFileSet = new Set((await tools.listedVariants(info.id)).filter((v) => v.kind === 'test' && v.disposition === 'run').map((v) => v.file));
  const testFiles = files.filter((f) => testFileSet.has(f));
  const otherFiles = files.filter((f) => !testFileSet.has(f));
  if (testFiles.length === 0) throw new AgentError('NOTHING_TO_RUN', `no changed test files against ${base}${otherFiles.length ? ` (${otherFiles.length} other changed file(s), not followed)` : ''}`, { base, otherFiles });
  const selection = { projectId: info.id, files: testFiles.map((file) => ({ file })) };
  const base_ = { projectId: info.id, base, testFiles, otherFiles };
  if (input.dryRun) return { ...base_, plan: await tools.planRun({ selection, profile: input.profile ?? 'run' }) };
  const { projectId: _p, base: _b, includeUncommitted: _u, dryRun: _d, ...flags } = input;
  return { ...base_, run: await tools.runTests({ ...flags, selection }, onProgress, signal) };
}
