// preflight_run (VSF-033): what would stop a run before any test starts, checked without running one:
// project resolution and Node (as diagnose_project), the run lock (judged like a run would judge it),
// free disk space for the run folder, and `e2e doctor` only when asked (it loads the config). Takes no
// lock, runs no test, never calls a model. The app URL check (AC2) is left out: e2e exposes no app URL
// before a run (checked in the 0.26.1 captures). No vscode imports.
import { existsSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { runsRoot } from '../artifacts/runPaths.ts';
import { errorMessage } from '../model/errorMessage.ts';
import type { ProjectId } from '../model/types.ts';
import type { AgentTools } from './runTools.ts';
import { AgentError } from './types.ts';

export interface PreflightInput {
  projectId: ProjectId;
  /** Also run `e2e doctor --json` (loads the config; never `--check-model`). */
  doctor?: boolean | undefined;
}

export interface PreflightCheck {
  id: 'resolution' | 'node' | 'lock' | 'disk' | 'doctor';
  status: 'pass' | 'warn' | 'fail';
  message: string;
  remedy?: string;
}

export interface PreflightResult {
  projectId: ProjectId;
  /** False when any check fails. */
  ok: boolean;
  checks: PreflightCheck[];
  notes: string[];
}

/** Below these, a run's output (traces, screenshots, videos) may not fit. */
const DISK_FAIL_BYTES = 200 * 1024 * 1024;
const DISK_WARN_BYTES = 1024 * 1024 * 1024;
const mb = (b: number): string => `${Math.round(b / (1024 * 1024))} MB`;

/** Free bytes on the drive of `path` (async: a hung network drive must not block the server). */
const statfsFree = async (path: string): Promise<number> => {
  const s = await statfs(path);
  return s.bavail * s.bsize;
};

export async function preflightRun(tools: AgentTools, input: PreflightInput, freeBytes: (path: string) => Promise<number> = statfsFree): Promise<PreflightResult> {
  const info = (await tools.projects()).find((p) => p.id === input.projectId);
  if (!info) throw new AgentError('UNKNOWN_PROJECT', `no e2e project with id ${input.projectId}; call list_projects`);
  const checks: PreflightCheck[] = [];
  // Cached resolution, Node and listing stay (fresh: false), so the run that follows is not slowed down.
  const d = await tools.diagnoseProject({ projectId: info.id }, { doctor: input.doctor === true, fresh: false });

  const errors = d.problems.filter((p) => p.severity === 'error');
  const warnings = d.problems.filter((p) => p.severity === 'warning' && p.code !== 'E2E_VERSION_UNTESTED');
  if (d.status === 'blocked') checks.push({ id: 'resolution', status: 'fail', message: errors.map((p) => p.message).join('; ') || 'the project cannot be resolved', ...(errors[0]?.remedy ? { remedy: errors[0].remedy } : {}) });
  else if (d.status === 'untested-version') checks.push({ id: 'resolution', status: 'warn', message: `e2e ${d.e2eVersion ?? '?'} is not a version this extension was tested with`, remedy: 'runs may still work; see diagnose_project' });
  else if (warnings.length > 0) checks.push({ id: 'resolution', status: 'warn', message: warnings.map((p) => p.message).join('; '), ...(warnings[0]!.remedy ? { remedy: warnings[0]!.remedy } : {}) });
  else checks.push({ id: 'resolution', status: 'pass', message: `e2e ${d.e2eVersion ?? '?'}` });

  checks.push(d.node ? { id: 'node', status: 'pass', message: `Node ${d.node.version} (${d.node.source})` } : { id: 'node', status: 'fail', message: 'no Node found', remedy: 'set e2eRunner.nodePath or put node on PATH' });

  // This server's own run first: the file lock is re-entrant within the process, run_tests refuses it.
  const own = tools.live.newest(info.id);
  const lock = tools.inspectLock(info.rootPath);
  if (own) checks.push({ id: 'lock', status: 'fail', message: `this server is running tests of this project (run ${own.key})`, remedy: 'wait_for_run or cancel_run first' });
  else if (!lock) checks.push({ id: 'lock', status: 'pass', message: 'no run in progress' });
  else if (lock.stale) checks.push({ id: 'lock', status: 'warn', message: `a stale lock from ${lock.owner} (pid ${lock.pid}, ${lock.at}) will be replaced by the next run` });
  else checks.push({ id: 'lock', status: 'fail', message: `${lock.owner === 'vscode' ? 'VS Code' : 'an agent server'} (pid ${lock.pid}) is running this project's tests since ${lock.at}`, remedy: 'wait for it to finish (RUN_LOCKED otherwise)' });

  try {
    // The runs folder when it exists (it may be a junction to another drive), else the project folder.
    const runs = runsRoot(info.rootPath);
    const free = await freeBytes(existsSync(runs) ? runs : info.rootPath);
    if (free < DISK_FAIL_BYTES) checks.push({ id: 'disk', status: 'fail', message: `${mb(free)} free on the drive of the run folder`, remedy: 'free disk space or run Clean Old Runs' });
    else if (free < DISK_WARN_BYTES) checks.push({ id: 'disk', status: 'warn', message: `${mb(free)} free on the drive of the run folder`, remedy: 'traces and screenshots of a large run may not fit' });
    else checks.push({ id: 'disk', status: 'pass', message: `${mb(free)} free` });
  } catch (e) {
    checks.push({ id: 'disk', status: 'warn', message: `free space unknown: ${errorMessage(e)}` });
  }

  if (input.doctor === true) {
    if (d.doctorError) checks.push({ id: 'doctor', status: 'warn', message: `e2e doctor did not answer: ${d.doctorError}` });
    else if (d.doctor) {
      const failing = d.doctor.checks.filter((c) => c.status === 'fail');
      checks.push(failing.length === 0 ? { id: 'doctor', status: 'pass', message: `${d.doctor.checks.length} doctor checks` } : { id: 'doctor', status: 'fail', message: `doctor: ${failing.map((c) => `${c.id}: ${c.message}`).join('; ')}`, remedy: 'see diagnose_project for each check' });
    }
  }
  const notes = ['the app URL is not checked: e2e does not expose it before a run; if a run reports APP_ALREADY_RUNNING, close the open `e2e mcp` session'];
  return { projectId: info.id, ok: !checks.some((c) => c.status === 'fail'), checks, notes };
}
