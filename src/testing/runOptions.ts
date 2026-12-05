// Panel run options applied to a run (FR-15). No vscode imports.
// - Show browser (e2eRunner.showBrowser): the normal Run and Debug profiles add --headed --workers 1,
//   as in Playwright, so one browser window is open at a time. Run Headed is unchanged.
// - Update snapshots (one-shot, owner decision): the next run adds --update-snapshots, then it resets.
// The run summary lists each applied option.

export interface RunOptionState {
  showBrowser: boolean;
  updateSnapshotsNextRun: boolean;
}

export interface EffectiveRun {
  flags: string[];
  notes: string[];
  /** True when the one-shot snapshot option was used and must be reset. */
  consumedOneShot: boolean;
}

const SHOW_BROWSER_PROFILES = new Set(['run', 'debug']);

export function effectiveRun(profileId: string, profileFlags: readonly string[], options: RunOptionState): EffectiveRun {
  const flags = [...profileFlags];
  const notes: string[] = [];
  if (options.showBrowser && SHOW_BROWSER_PROFILES.has(profileId)) {
    if (!flags.includes('--headed')) flags.push('--headed');
    if (!flags.includes('--workers')) flags.push('--workers', '1');
    notes.push('show browser (headed, one worker)');
  }
  let consumedOneShot = false;
  if (options.updateSnapshotsNextRun) {
    flags.push('--update-snapshots');
    notes.push('update snapshots (this run only)');
    consumedOneShot = true;
  }
  return { flags, notes, consumedOneShot };
}
