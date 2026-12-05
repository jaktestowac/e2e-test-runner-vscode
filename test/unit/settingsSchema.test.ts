import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { SETTINGS, sanitizeSetting, type SettingName } from '../../src/settingsSchema.ts';

interface Declared {
  type: string;
  default: unknown;
  enum?: string[];
  minimum?: number;
  maximum?: number;
}

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const configuration = Array.isArray(pkg.contributes.configuration) ? pkg.contributes.configuration : [pkg.contributes.configuration];
const declared = new Map<string, Declared>(configuration.flatMap((c: { properties: Record<string, Declared> }) => Object.entries(c.properties)));

describe('settings schema', () => {
  test('covers exactly the settings package.json declares', () => {
    assert.deepEqual(Object.keys(SETTINGS).map((k) => `e2eRunner.${k}`).sort(), [...declared.keys()].sort());
  });

  for (const [name, rule] of Object.entries(SETTINGS)) {
    test(`${name} matches package.json default, enum and range`, () => {
      const d = declared.get(`e2eRunner.${name}`)!;
      assert.deepEqual(rule.default, d.default);
      if ('values' in rule) assert.deepEqual([...rule.values], d.enum);
      if ('min' in rule) {
        assert.equal(rule.min, d.minimum);
        assert.equal(rule.max, d.maximum);
      }
    });
  }

  test('unset uses the default', () => {
    assert.equal(sanitizeSetting('discoveryTimeoutMs', undefined), 30_000);
  });

  test('a wrong type falls back to the default', () => {
    const cases: [SettingName, unknown, unknown][] = [
      ['autoDiscover', 'yes', true],
      ['discoveryTimeoutMs', '30000', 30_000],
      ['discoveryTimeoutMs', Number.NaN, 30_000],
      ['discoveryTimeoutMs', null, 30_000],
      ['nodePath', 42, ''],
      ['configPaths', 'e2e.config.ts', []],
    ];
    for (const [name, raw, expected] of cases) assert.deepEqual(sanitizeSetting(name, raw), expected, `${name} = ${String(raw)}`);
  });

  test('an unknown enum value falls back to the default (a typo never enables parallel runs)', () => {
    assert.equal(sanitizeSetting('concurrency', 'parallel'), 'serial');
    assert.equal(sanitizeSetting('revealOutput', 'ALWAYS'), 'onFailure');
    assert.equal(sanitizeSetting('concurrency', 'perProject'), 'perProject');
  });

  test('numbers are rounded and clamped to the declared range', () => {
    assert.equal(sanitizeSetting('discoveryTimeoutMs', 0), 5_000);
    assert.equal(sanitizeSetting('discoveryTimeoutMs', 1e12), 600_000);
    assert.equal(sanitizeSetting('liveConfirmThreshold', -3), 0);
    assert.equal(sanitizeSetting('liveConfirmThreshold', 7.6), 8);
  });

  test('the cost budget keeps decimals and is clamped', () => {
    assert.equal(sanitizeSetting('costBudgetPerRun', 0.25), 0.25);
    assert.equal(sanitizeSetting('costBudgetPerRun', -1), 0);
    assert.equal(sanitizeSetting('costBudgetPerRun', '5'), 0);
  });

  test('non-string entries are dropped from string arrays', () => {
    assert.deepEqual(sanitizeSetting('configPaths', ['a/e2e.config.ts', 3, null, 'b/e2e.config.ts']), ['a/e2e.config.ts', 'b/e2e.config.ts']);
  });
});
