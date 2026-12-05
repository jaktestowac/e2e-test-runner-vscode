// Turns workspace folders into e2e projects without VS Code, so the extension and the agent server
// (ADR 0002) find the same projects with the same ids. Reading file names runs no project code.
import { readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { projectId } from '../model/ids.ts';
import type { ProjectInfo } from '../model/types.ts';
import { CONFIG_NAMES, EXCLUDED_DIRS, selectConfigs, type ConfigCandidates } from './configDiscovery.ts';

/** Canonical form of a path for identity: realpath, case-folded on Windows. */
export const canonical = (p: string): string => {
  let real = p;
  try {
    real = realpathSync.native(p);
  } catch {}
  return process.platform === 'win32' ? real.toLowerCase() : real;
};

export interface ScanFolder {
  /** Absolute folder path. */
  path: string;
  /** Display name (used in labels when there are several folders). */
  name: string;
  /** e2eRunner.configPaths for this folder; empty means search. */
  configPaths: readonly string[];
}

export interface ScannedProject {
  info: ProjectInfo;
  folderPath: string;
}

export interface ScanResult {
  projects: ScannedProject[];
  diagnostics: ConfigCandidates['diagnostics'];
}

/** Config candidates under `root`, skipping excluded folders and symlinked directories. */
export function findConfigFiles(root: string, maxDepth = 12): string[] {
  const found: string[] = [];
  const walk = (dir: string, depth: number): void => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (depth < maxDepth && !(EXCLUDED_DIRS as readonly string[]).includes(e.name)) walk(join(dir, e.name), depth + 1);
      } else if (e.isFile() && (CONFIG_NAMES as readonly string[]).includes(e.name)) {
        found.push(join(dir, e.name));
      }
    }
  };
  walk(root, 0);
  return found;
}

/**
 * Projects in the folders. `search` lists config candidates for a folder without explicit paths
 * (VS Code's findFiles in the extension, findConfigFiles elsewhere).
 */
export async function scanFolders(
  folders: readonly ScanFolder[],
  search: (folder: ScanFolder) => Promise<string[]> | string[],
  multiRoot: boolean = folders.length > 1,
): Promise<ScanResult> {
  const result: ScanResult = { projects: [], diagnostics: [] };
  for (const folder of folders) {
    const paths = folder.configPaths.length > 0 ? folder.configPaths.map((p) => (isAbsolute(p) ? p : join(folder.path, p))) : await search(folder);
    const selected = selectConfigs(paths, canonical);
    result.diagnostics.push(...selected.diagnostics);
    for (const configPath of selected.configs) {
      const rootPath = dirname(configPath);
      const relDir = relative(folder.path, rootPath).split(sep).join('/');
      const label = [multiRoot ? folder.name : undefined, relDir || undefined, basename(configPath)].filter(Boolean).join(' / ');
      const id = projectId(canonical(rootPath), canonical(configPath));
      result.projects.push({ info: { id, label, rootPath, configPath }, folderPath: folder.path });
    }
  }
  return result;
}
