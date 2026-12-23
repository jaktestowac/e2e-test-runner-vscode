// Settings panel (FR-15): the view model sent to the webview, and validation of every message the
// webview sends back. No vscode imports. The panel keeps no state of its own: every value comes from a
// setting, workspace state or the extension's stores, and every change goes back to one of those.
import type { ProjectUsage, SessionUsage } from '../stats/usageStore.ts';

export interface PanelProject {
  id: string;
  label: string;
  folder: string;
  enabled: boolean;
  targets: { name: string; enabled: boolean }[];
  setups: { variantId: string; title: string; target: string; sessions: string[]; consumers: number }[];
  status: { e2eVersion?: string; versionWarning?: string; node?: string; nodeSource?: string; error?: string };
  usage?: ProjectUsage;
}

export interface PanelSettings {
  showBrowser: boolean;
  showTraceOnFailure: boolean;
  revealOutput: 'never' | 'onRun' | 'onFailure';
  saveBeforeRun: 'prompt' | 'always' | 'never';
  concurrency: 'serial' | 'perProject';
  liveConfirmThreshold: number;
  agentServer: boolean;
}

/** Agent MCP server (ADR 0002) as the panel shows it: off, or on and waiting for trust or Node, or offered. */
export type AgentServerStatus = 'off' | 'needsTrust' | 'noNode' | 'offered';

export function agentServerStatus(enabled: boolean, trusted: boolean, hasNode: boolean): AgentServerStatus {
  if (!enabled) return 'off';
  if (!trusted) return 'needsTrust';
  return hasNode ? 'offered' : 'noNode';
}

export interface PanelState {
  trusted: boolean;
  projects: PanelProject[];
  settings: PanelSettings;
  /** One-shot, workspace state. */
  updateSnapshotsNextRun: boolean;
  /** Gated controls the installed e2e supports (SPIKE-09). */
  gated: { updateSnapshots: boolean };
  session: SessionUsage;
  agentServer: AgentServerStatus;
}

// ---- messages from the webview ----

export const SETTING_RULES = {
  showBrowser: { type: 'boolean' },
  showTraceOnFailure: { type: 'boolean' },
  revealOutput: { type: 'enum', values: ['never', 'onRun', 'onFailure'] },
  saveBeforeRun: { type: 'enum', values: ['prompt', 'always', 'never'] },
  concurrency: { type: 'enum', values: ['serial', 'perProject'] },
  liveConfirmThreshold: { type: 'int', min: 0, max: 10000 },
  agentServer: { type: 'boolean' },
} as const;
export type PanelSettingKey = keyof typeof SETTING_RULES;

export const PANEL_COMMANDS = ['refreshTests', 'doctor', 'showStats', 'cleanOldRuns', 'copyDiagnostics', 'openSettings', 'manageTrust', 'pinConfigs', 'resetUsage', 'showInsights', 'showModels', 'openReport', 'copyMcpConfig'] as const;
export type PanelCommand = (typeof PANEL_COMMANDS)[number];

export type PanelMessage =
  | { type: 'ready' }
  | { type: 'toggleConfig'; projectId: string; enabled: boolean }
  | { type: 'toggleTarget'; projectId: string; target: string; enabled: boolean }
  | { type: 'setSetting'; key: PanelSettingKey; value: boolean | string | number }
  | { type: 'setUpdateSnapshots'; enabled: boolean }
  | { type: 'runSetupConsumers'; projectId: string; setupVariantId: string }
  | { type: 'revealTest'; variantId: string }
  | { type: 'command'; command: PanelCommand };

/** Commands that must not run in Restricted Mode (they could start a process or change trust-sensitive state). */
export const RESTRICTED_SAFE: ReadonlySet<PanelMessage['type'] | PanelCommand> = new Set(['ready', 'openSettings', 'manageTrust', 'revealTest', 'copyDiagnostics']);

const isStr = (v: unknown, max = 2000): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';

export function parseMessage(raw: unknown): PanelMessage | { error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { error: 'message is not an object' };
  const m = raw as Record<string, unknown>;
  switch (m['type']) {
    case 'ready':
      return { type: 'ready' };
    case 'toggleConfig':
      return isStr(m['projectId']) && isBool(m['enabled']) ? { type: 'toggleConfig', projectId: m['projectId'], enabled: m['enabled'] } : { error: 'bad toggleConfig' };
    case 'toggleTarget':
      return isStr(m['projectId']) && isStr(m['target'], 200) && isBool(m['enabled']) ? { type: 'toggleTarget', projectId: m['projectId'], target: m['target'], enabled: m['enabled'] } : { error: 'bad toggleTarget' };
    case 'setUpdateSnapshots':
      return isBool(m['enabled']) ? { type: 'setUpdateSnapshots', enabled: m['enabled'] } : { error: 'bad setUpdateSnapshots' };
    case 'runSetupConsumers':
      return isStr(m['projectId']) && isStr(m['setupVariantId']) ? { type: 'runSetupConsumers', projectId: m['projectId'], setupVariantId: m['setupVariantId'] } : { error: 'bad runSetupConsumers' };
    case 'revealTest':
      return isStr(m['variantId']) ? { type: 'revealTest', variantId: m['variantId'] } : { error: 'bad revealTest' };
    case 'command':
      return (PANEL_COMMANDS as readonly unknown[]).includes(m['command']) ? { type: 'command', command: m['command'] as PanelCommand } : { error: 'unknown command' };
    case 'setSetting': {
      const key = m['key'];
      if (typeof key !== 'string' || !(key in SETTING_RULES)) return { error: 'unknown setting' };
      const rule = SETTING_RULES[key as PanelSettingKey];
      const value = m['value'];
      const ok =
        rule.type === 'boolean'
          ? isBool(value)
          : rule.type === 'enum'
            ? typeof value === 'string' && (rule.values as readonly string[]).includes(value)
            : typeof value === 'number' && Number.isInteger(value) && value >= rule.min && value <= rule.max;
      return ok ? { type: 'setSetting', key: key as PanelSettingKey, value: value as boolean | string | number } : { error: `bad value for ${key}` };
    }
    default:
      return { error: 'unknown message type' };
  }
}

/** In Restricted Mode only read-only or trust-related messages are accepted. */
export function allowedWhenUntrusted(msg: PanelMessage): boolean {
  return RESTRICTED_SAFE.has(msg.type) || (msg.type === 'command' && RESTRICTED_SAFE.has(msg.command));
}
