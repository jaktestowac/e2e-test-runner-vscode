// The one reader for e2eRunner.* settings: typed by name and validated (settingsSchema.ts).
import * as vscode from 'vscode';
import { settingKey } from './identity.ts';
import { sanitizeSetting, type SettingName, type SettingValue } from './settingsSchema.ts';

export function setting<N extends SettingName>(name: N, scope?: vscode.ConfigurationScope): SettingValue<N> {
  return sanitizeSetting(name, vscode.workspace.getConfiguration(undefined, scope).get<unknown>(settingKey(name)));
}
