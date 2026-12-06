// Locates a result's evidence (PRD FR-07). No vscode imports.
// e2e 0.26 writes one directory per test under <output>/results/<slug>-<first 16 hex of result id>/
// holding trace.md (kept per the `trace` mode, default retain-on-failure), attempt-<n>/screenshots,
// and logs. The report lists screenshots and logs but not trace.md, so the test directory is taken
// from the report's artifact paths, or else matched by the result-id suffix — never guessed by title.
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { isStrictlyInside } from '../model/paths.ts';
import type { ArtifactRef } from '../model/results.ts';
import { defaultEvidenceHandlers } from './evidenceHandlers/index.ts';
import { classify, type EvidenceHandler, type EvidenceItem } from './evidenceHandlers/registry.ts';

export interface Evidence {
  runId: string;
  /** Absolute test directory under <output>/results, when found. */
  testDir?: string;
  trace?: string;
  screenshots: string[];
  logs: string[];
  other: string[];
}

/** True when `path` is strictly inside `dir`, after resolving symlinks, and is not itself a symlink. */
export function ownedPath(dir: string, path: string): boolean {
  try {
    if (lstatSync(path).isSymbolicLink()) return false;
    return isStrictlyInside(realpathSync.native(dir), realpathSync.native(path));
  } catch {
    return false;
  }
}

function testDirFromArtifacts(resultsDir: string, artifacts: readonly ArtifactRef[]): string | undefined {
  for (const a of artifacts) {
    const rel = relative(resultsDir, a.path);
    const first = rel.split(sep)[0];
    if (first && first !== '..' && !isAbsolute(rel)) return join(resultsDir, first);
  }
  return undefined;
}

function testDirFromId(resultsDir: string, frameworkId: string): string | undefined {
  const suffix = `-${frameworkId.slice(0, 16)}`;
  try {
    const name = readdirSync(resultsDir).find((n) => n.endsWith(suffix));
    return name ? join(resultsDir, name) : undefined;
  } catch {
    return undefined;
  }
}

export interface LocateOptions {
  /** Ordered handler registry; default `defaultEvidenceHandlers`. */
  handlers?: readonly EvidenceHandler[];
  log?: (msg: string) => void;
}

/**
 * Evidence plus each located artifact with the handler that claimed it (PRD §9.6 EvidenceHandler).
 * Paths are checked for ownership before any handler sees them. Only the trace.md found in the test
 * directory fills `trace`; report artifacts skip trace-bucket handlers (an unclaimed one counts as `other`).
 */
export function locateEvidenceItems(runId: string, outputDir: string, frameworkId: string, artifacts: readonly ArtifactRef[], opts: LocateOptions = {}): { evidence: Evidence; items: EvidenceItem[] } {
  const handlers = opts.handlers ?? defaultEvidenceHandlers;
  const resultsDir = join(outputDir, 'results');
  const evidence: Evidence = { runId, screenshots: [], logs: [], other: [] };
  const items: EvidenceItem[] = [];
  const add = (artifact: ArtifactRef, fromReport: boolean): void => {
    // Report artifacts never reach trace handlers, so an image or log that a report calls "trace"
    // still lands in screenshots or logs, as before the registry.
    const hit = classify(handlers, artifact, opts.log, fromReport ? (h) => h.bucket === 'trace' : undefined);
    if (!hit) {
      evidence.other.push(artifact.path);
      items.push({ path: artifact.path, rank: handlers.length });
      return;
    }
    if (hit.handler.bucket === 'trace') evidence.trace = artifact.path;
    else evidence[hit.handler.bucket].push(artifact.path);
    items.push({ path: artifact.path, handler: hit.handler, rank: hit.rank });
  };
  const testDir = testDirFromArtifacts(resultsDir, artifacts) ?? testDirFromId(resultsDir, frameworkId);
  if (testDir && ownedPath(resultsDir, testDir)) {
    evidence.testDir = testDir;
    const trace = join(testDir, 'trace.md');
    if (existsSync(trace) && ownedPath(resultsDir, trace)) add({ kind: 'trace', mediaType: 'text/markdown', path: trace }, false);
  }
  for (const a of artifacts) {
    if (ownedPath(resultsDir, a.path)) add(a, true);
  }
  return { evidence, items };
}

export function locateEvidence(runId: string, outputDir: string, frameworkId: string, artifacts: readonly ArtifactRef[]): Evidence {
  return locateEvidenceItems(runId, outputDir, frameworkId, artifacts).evidence;
}

export function hasEvidence(e: Evidence): boolean {
  return e.trace !== undefined || e.screenshots.length > 0 || e.logs.length > 0 || e.other.length > 0;
}
