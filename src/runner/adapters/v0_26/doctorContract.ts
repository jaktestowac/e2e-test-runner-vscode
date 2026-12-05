// Parses `e2e doctor --json` (schemaVersion "doctor-1") for e2e 0.26.x. Seen in M0:
// { schemaVersion, version, ok, checks: [{ id, status: pass|fail|skip|warn, message?, code?, path?, target?, agent? }] }
import type { DoctorCheck, DoctorReport } from '../../../model/doctor.ts';
import { ContractError } from './listContract.ts';

// Documented in e2e 0.26 cli.mdx (doctor): pass, warn, fail, skip, unknown (e.g. a model that reads its own credential).
const STATUSES = new Set(['pass', 'fail', 'skip', 'warn', 'unknown']);

export function parseDoctor(stdout: string): DoctorReport {
  let doc: unknown;
  try {
    doc = JSON.parse(stdout);
  } catch (e) {
    throw new ContractError(`doctor output is not JSON (${(e as Error).message})`);
  }
  const d = doc as Record<string, unknown>;
  if (!d || d['schemaVersion'] !== 'doctor-1' || !Array.isArray(d['checks'])) throw new ContractError('doctor output must be { schemaVersion: "doctor-1", checks: [...] }');
  const checks = (d['checks'] as unknown[]).map((raw, i): DoctorCheck => {
    const c = raw as Record<string, unknown>;
    if (typeof c?.['id'] !== 'string') throw new ContractError(`checks[${i}].id must be a string`);
    const status = typeof c['status'] === 'string' && STATUSES.has(c['status']) ? (c['status'] as DoctorCheck['status']) : 'unknown';
    const check: DoctorCheck = { id: c['id'], status, message: typeof c['message'] === 'string' ? c['message'] : '' };
    if (typeof c['code'] === 'string') check.code = c['code'];
    if (typeof c['target'] === 'string') check.target = c['target'];
    if (typeof c['agent'] === 'string') check.agent = c['agent'];
    if (!check.message && check.id === 'config' && typeof c['path'] === 'string') check.message = `config ${c['path']}`;
    return check;
  });
  // A failing check makes the report not ok, whatever `ok` says. warn/unknown are shown, not failures.
  const ok = d['ok'] === true && checks.every((c) => c.status !== 'fail');
  return { version: typeof d['version'] === 'string' ? d['version'] : 'unknown', ok, checks };
}
