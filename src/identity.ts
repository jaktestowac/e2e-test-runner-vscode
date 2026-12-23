// The only place the product name and the setting/command namespace are spelled out (PRD §16, D2).
// package.json carries the same values; test/unit/identity.test.ts keeps the two in sync.

export const DISPLAY_NAME = 'e2e Test Runner for VS Code';
export const NAMESPACE = 'e2eRunner';
export const CONTROLLER_ID = 'e2eRunner';
export const OUTPUT_CHANNEL_NAME = 'e2e';

export const commandId = (name: string): string => `${NAMESPACE}.${name}`;
export const settingKey = (name: string): string => `${NAMESPACE}.${name}`;

export const COMMANDS = {
  refreshTests: commandId('refreshTests'),
  refreshItem: commandId('refreshItem'),
  openOutput: commandId('openOutput'),
  selectTargets: commandId('selectTargets'),
  rerunLast: commandId('rerunLast'),
  rerunFailed: commandId('rerunFailed'),
  openTrace: commandId('openTrace'),
  cleanOldRuns: commandId('cleanOldRuns'),
  doctor: commandId('doctor'),
  copyDiagnostics: commandId('copyDiagnostics'),
  copyCommand: commandId('copyCommand'),
  showStats: commandId('showStats'),
  initProject: commandId('initProject'),
  initProjectQuick: commandId('initProjectQuick'),
  openRepository: commandId('openRepository'),
  openDocs: commandId('openDocs'),
  selectConfigs: commandId('selectConfigs'),
  toggleUpdateSnapshots: commandId('toggleUpdateSnapshots'),
  pinConfigs: commandId('pinConfigs'),
  resetUsage: commandId('resetUsage'),
  openReport: commandId('openReport'),
  compareRuns: commandId('compareRuns'),
  compareWithPrevious: commandId('compareWithPrevious'),
  showInsights: commandId('showInsights'),
  showModels: commandId('showModels'),
  clearHistory: commandId('clearHistory'),
  refreshHistory: commandId('refreshHistory'),
  revealTest: commandId('revealTest'),
  runTest: commandId('runTest'),
  copyMcpConfig: commandId('copyMcpConfig'),
  openHtmlReport: commandId('openHtmlReport'),
  openRunHtmlReport: commandId('openRunHtmlReport'),
  updateE2e: commandId('updateE2e'),
  updateE2eDryRun: commandId('updateE2eDryRun'),
} as const;

/** Step mode is disabled (not contributed or registered); its ids are kept for src/commands/stepCommands.ts. */
export const STEP_COMMANDS = {
  stepRun: commandId('stepRun'),
  stepNext: commandId('stepNext'),
  stepRest: commandId('stepRest'),
  stepStop: commandId('stepStop'),
  stepMenu: commandId('stepMenu'),
} as const;
