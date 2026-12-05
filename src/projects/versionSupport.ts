// Version policy (PRD D3): only the latest e2e minor is supported. A newer minor runs on the latest
// adapter with a warning (strict contract validation still blocks unreadable output). Older is blocked.
import type { E2eAdapter } from '../runner/e2eAdapter.ts';
import { diag, type ProjectDiagnostic } from './diagnostics.ts';
import { parseVersion } from './semver.ts';

export type VersionVerdict =
  | { kind: 'supported'; adapter: E2eAdapter }
  | { kind: 'newer'; adapter: E2eAdapter; diagnostic: ProjectDiagnostic }
  | { kind: 'blocked'; diagnostic: ProjectDiagnostic };

/** @param adapters ordered oldest → newest; the last one is the latest supported minor. */
export function checkVersion(version: string, adapters: readonly E2eAdapter[]): VersionVerdict {
  const latest = adapters.at(-1);
  if (!latest) throw new Error('no adapters registered');
  const exact = adapters.find((a) => a.matches(version));
  if (exact) return { kind: 'supported', adapter: exact };
  const v = parseVersion(version);
  const supported = latest.supports;
  const [smaj, smin] = supported.split('.').map(Number);
  if (v && smaj !== undefined && smin !== undefined && (v.major > smaj || (v.major === smaj && v.minor > smin))) {
    return {
      kind: 'newer',
      adapter: latest,
      diagnostic: diag('warning', 'E2E_VERSION_UNTESTED', `e2e ${version} is newer than the tested ${supported}; results are checked strictly and anything unreadable is reported, not guessed.`, 'Update the extension when a version for this e2e release is available.'),
    };
  }
  return {
    kind: 'blocked',
    diagnostic: diag('error', 'E2E_VERSION_UNSUPPORTED', `e2e ${version} is not supported; this extension supports ${supported}.`, `Upgrade the project to e2e ${supported} (for example: npm install -D e2e@latest).`),
  };
}
