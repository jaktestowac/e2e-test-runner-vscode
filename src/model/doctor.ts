// Environment check report, as every adapter reports it (parsed per e2e minor, e.g. v0_26/doctorContract.ts).

export interface DoctorCheck {
  id: string;
  status: 'pass' | 'fail' | 'skip' | 'warn' | 'unknown';
  message: string;
  code?: string;
  target?: string;
  agent?: string;
}

export interface DoctorReport {
  version: string;
  ok: boolean;
  checks: DoctorCheck[];
}
