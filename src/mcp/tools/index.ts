// Every MCP tool, in the order tools/list shows them (VSF-043). A new tool is one module in this folder
// (`defineTool`) and one line here; server.ts, the tool-list test and the output-schema test read this.
import type { McpTool } from '../tool.ts';
import cancelRun from './cancelRun.ts';
import compareRuns from './compareRuns.ts';
import compareTargets from './compareTargets.ts';
import diagnoseProject from './diagnoseProject.ts';
import getFailure from './getFailure.ts';
import getInsights from './getInsights.ts';
import getRegressions from './getRegressions.ts';
import getRun from './getRun.ts';
import getRunOutput from './getRunOutput.ts';
import getScreenshot from './getScreenshot.ts';
import getServerStatus from './getServerStatus.ts';
import getStats from './getStats.ts';
import getTestDetails from './getTestDetails.ts';
import getTestHistory from './getTestHistory.ts';
import getTrace from './getTrace.ts';
import getTraceDiff from './getTraceDiff.ts';
import listProjects from './listProjects.ts';
import listRuns from './listRuns.ts';
import listTests from './listTests.ts';
import planRun from './planRun.ts';
import preflightRun from './preflightRun.ts';
import rerunFailed from './rerunFailed.ts';
import runChanged from './runChanged.ts';
import runTests from './runTests.ts';
import triageRun from './triageRun.ts';
import waitForRun from './waitForRun.ts';

export const TOOLS: readonly McpTool[] = [
  getServerStatus,
  listProjects,
  listTests,
  planRun,
  preflightRun,
  runTests,
  rerunFailed,
  runChanged,
  cancelRun,
  waitForRun,
  getRun,
  getRunOutput,
  getTestDetails,
  getTestHistory,
  triageRun,
  getFailure,
  compareTargets,
  getScreenshot,
  getInsights,
  compareRuns,
  listRuns,
  getRegressions,
  getTrace,
  getTraceDiff,
  diagnoseProject,
  getStats,
];
