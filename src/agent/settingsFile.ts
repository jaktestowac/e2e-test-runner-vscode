// e2eRunner.* settings for the agent server (ADR 0002, decision 4): read from <root>/.vscode/settings.json
// (JSONC), sanitized with the same rules as the extension, then overridden by command-line flags.
// User-level VS Code settings are not read. No vscode imports.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { settingKey } from '../identity.ts';
import { isRecord } from '../model/guards.ts';
import { sanitizeSetting, type SettingValue } from '../settingsSchema.ts';

type AgentSettingName = 'configPaths' | 'nodePath' | 'discoveryTimeoutMs' | 'liveConfirmThreshold' | 'costBudgetPerRun';
export type AgentSettings = { [N in AgentSettingName]: SettingValue<N> };

export type SettingOverrides = Partial<Pick<AgentSettings, 'nodePath' | 'liveConfirmThreshold' | 'costBudgetPerRun'>>;

/** Removes // and /* *\/ comments and trailing commas outside strings (VS Code settings are JSONC). */
export function stripJsonc(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
    } else if (c === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j]!)) j++;
      if (text[j] !== '}' && text[j] !== ']') out += c;
      i++;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** The settings object of a settings.json (or the `settings` block of a .code-workspace file). */
export function parseSettingsText(text: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(stripJsonc(text));
    if (!isRecord(v)) return {};
    return isRecord(v['settings']) && v['folders'] !== undefined ? v['settings'] : v;
  } catch {
    return {};
  }
}

export function readAgentSettings(root: string, overrides: SettingOverrides = {}): AgentSettings {
  let raw: Record<string, unknown> = {};
  try {
    raw = parseSettingsText(readFileSync(join(root, '.vscode', 'settings.json'), 'utf8'));
  } catch {}
  const get = <N extends AgentSettingName>(name: N): SettingValue<N> => sanitizeSetting(name, raw[settingKey(name)]);
  return {
    configPaths: get('configPaths'),
    nodePath: overrides.nodePath ?? get('nodePath'),
    discoveryTimeoutMs: get('discoveryTimeoutMs'),
    liveConfirmThreshold: overrides.liveConfirmThreshold === undefined ? get('liveConfirmThreshold') : sanitizeSetting('liveConfirmThreshold', overrides.liveConfirmThreshold),
    costBudgetPerRun: overrides.costBudgetPerRun === undefined ? get('costBudgetPerRun') : sanitizeSetting('costBudgetPerRun', overrides.costBudgetPerRun),
  };
}
