// Contract tests: real `e2e list --reporter json` output captured from e2e 0.26.1 (SPIKE-01).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { ContractError, parseListOutput } from '../../../src/runner/adapters/v0_26/listContract.ts';

const fixture = (name: string): string => readFileSync(new URL(`../../fixtures/contracts/0.26.1/${name}`, import.meta.url), 'utf8');
const PROJECT = 'p:test';

for (const name of ['list.json', 'list-linux.json']) {
  describe(`captured listing ${name}`, () => {
    const variants = parseListOutput(fixture(name), PROJECT);

    test('parses every pair', () => {
      assert.equal(variants.length, 40);
    });

    test('source positions become 0-based', () => {
      const passes = variants.find((v) => v.titlePath.join('>') === 'passes' && v.target === 'wide');
      assert.deepEqual(passes?.source, { file: 'tests/outcomes.e2e.ts', line: 4, column: 0 });
    });

    test('variant ids are unique and namespaced by project', () => {
      assert.equal(new Set(variants.map((v) => v.id)).size, variants.length);
      for (const v of variants) assert.ok(v.id.startsWith(`${PROJECT}|v:`));
    });

    test('keeps setup, serial, session, skip and tag metadata', () => {
      const setup = variants.find((v) => v.kind === 'setup' && v.target === 'wide');
      assert.deepEqual(setup?.sessions, ['user']);
      assert.equal(variants.find((v) => v.titlePath.join('>') === 'uses the saved session')?.session, 'user');
      assert.ok(variants.find((v) => v.titlePath.join('>') === 'checkout>pays')?.serialId);
      const skipped = variants.find((v) => v.disposition === 'skip');
      assert.equal(skipped?.reason, 'fixture: intentional skip');
      assert.deepEqual(variants.find((v) => v.titlePath.join('>') === 'tagged smoke')?.tags, ['smoke']);
    });

    test('Unicode and space paths survive', () => {
      assert.ok(variants.some((v) => v.file === 'tests/ünïcode dir/spaced name.e2e.ts'));
    });
  });
}

test('empty listing yields no variants', () => {
  assert.deepEqual(parseListOutput(fixture('list-empty.json'), PROJECT), []);
});

describe('rejects output that breaks the contract', () => {
  const valid = JSON.parse(fixture('list.json'));
  const mutate = (fn: (pair: Record<string, unknown>) => void): string => {
    const copy = structuredClone(valid);
    fn(copy.pairs[0]);
    return JSON.stringify(copy);
  };

  const cases: Record<string, string> = {
    'not JSON': 'NO_TESTS: nothing',
    'wrong top level': JSON.stringify({ tests: [] }),
    'missing id': mutate((p) => delete p['id']),
    'non-hex id': mutate((p) => (p['id'] = 'abc')),
    'unknown kind': mutate((p) => (p['kind'] = 'hook')),
    'unknown disposition': mutate((p) => (p['disposition'] = 'maybe')),
    'zero line': mutate((p) => (p['source'] = { file: 'a', line: 0, column: 1 })),
    'empty title path': mutate((p) => (p['titlePath'] = [])),
    'tags not strings': mutate((p) => (p['tags'] = [1])),
  };
  for (const [name, input] of Object.entries(cases)) {
    test(name, () => assert.throws(() => parseListOutput(input, PROJECT), ContractError));
  }

  test('duplicate ids', () => {
    const copy = structuredClone(valid);
    copy.pairs[1].id = copy.pairs[0].id;
    assert.throws(() => parseListOutput(JSON.stringify(copy), PROJECT), /duplicated/);
  });
});

describe('edge cases: every malformed field rejects the whole listing', () => {
  const valid = JSON.parse(fixture('list.json'));
  const mutate = (fn: (pair: Record<string, unknown>) => void): string => {
    const copy = structuredClone(valid);
    fn(copy.pairs[0]);
    return JSON.stringify(copy);
  };

  const cases: Record<string, [string, RegExp]> = {
    'top level is null': ['null', /top level/],
    'top level is an array': ['[]', /top level/],
    'pairs is an object': [JSON.stringify({ pairs: {} }), /top level/],
    'pair is null': [JSON.stringify({ pairs: [null] }), /pairs\[0\] must be an object/],
    'pair is an array': [JSON.stringify({ pairs: [[]] }), /pairs\[0\] must be an object/],
    'id in upper-case hex': [mutate((p) => (p['id'] = String(p['id']).toUpperCase())), /sha256/],
    'id one character short': [mutate((p) => (p['id'] = String(p['id']).slice(1))), /sha256/],
    'id is a number': [mutate((p) => (p['id'] = 7)), /pairs\[0\]\.id must be a string/],
    'title path is a string': [mutate((p) => (p['titlePath'] = 'passes')), /titlePath/],
    'title path holds a number': [mutate((p) => (p['titlePath'] = ['a', 1])), /titlePath/],
    'sessions not strings': [mutate((p) => (p['sessions'] = [1])), /sessions/],
    'file missing': [mutate((p) => delete p['file']), /pairs\[0\]\.file must be a string/],
    'target missing': [mutate((p) => delete p['target']), /pairs\[0\]\.target/],
    'agent missing': [mutate((p) => delete p['agent']), /pairs\[0\]\.agent/],
    'kind in another case': [mutate((p) => (p['kind'] = 'Test')), /kind is "Test"/],
    'source is a string': [mutate((p) => (p['source'] = 'tests/a.e2e.ts:1')), /source must be an object/],
    'source column zero': [mutate((p) => (p['source'] = { file: 'a', line: 1, column: 0 })), /column/],
    'source line fractional': [mutate((p) => (p['source'] = { file: 'a', line: 1.5, column: 1 })), /line/],
    'source line as a string': [mutate((p) => (p['source'] = { file: 'a', line: '3', column: 1 })), /line/],
    'source file missing': [mutate((p) => (p['source'] = { line: 1, column: 1 })), /source\.file/],
    'reason not a string': [mutate((p) => (p['reason'] = 1)), /reason must be a string when present/],
    'serialId not a string': [mutate((p) => (p['serialId'] = {})), /serialId/],
    'session not a string': [mutate((p) => (p['session'] = ['user'])), /session must be a string/],
  };
  for (const [name, [input, message]] of Object.entries(cases)) {
    test(name, () => assert.throws(() => parseListOutput(input, PROJECT), (e: unknown) => e instanceof ContractError && message.test(e.message)));
  }

  test('a bad pair late in the list still rejects everything', () => {
    const copy = structuredClone(valid);
    copy.pairs.at(-1).disposition = 'later';
    assert.throws(() => parseListOutput(JSON.stringify(copy), PROJECT), /pairs\[39\]\.disposition/);
  });
});

describe('edge cases that are tolerated', () => {
  const pair = (over: Record<string, unknown>): string => {
    const base = JSON.parse(fixture('list.json')).pairs[0];
    for (const [k, v] of Object.entries(over)) {
      if (v === undefined) delete base[k];
      else base[k] = v;
    }
    return JSON.stringify({ pairs: [base] });
  };

  test('missing or null tags and sessions become empty lists', () => {
    for (const v of [undefined, null]) {
      const [variant] = parseListOutput(pair({ tags: v, sessions: v }), PROJECT);
      assert.deepEqual(variant!.tags, []);
      assert.deepEqual(variant!.sessions, []);
    }
  });

  test('no source, reason, serialId or session → the fields are absent, not empty', () => {
    const [variant] = parseListOutput(pair({ source: undefined, reason: undefined, serialId: undefined, session: undefined }), PROJECT);
    assert.equal('source' in variant!, false);
    assert.equal('reason' in variant!, false);
    assert.equal('serialId' in variant!, false);
    assert.equal('session' in variant!, false);
  });

  test('line 1, column 1 is the first position (0, 0)', () => {
    const [variant] = parseListOutput(pair({ source: { file: 'a.e2e.ts', line: 1, column: 1 } }), PROJECT);
    assert.deepEqual(variant!.source, { file: 'a.e2e.ts', line: 0, column: 0 });
  });

  test('an empty reason string is kept', () => {
    assert.equal(parseListOutput(pair({ reason: '' }), PROJECT)[0]!.reason, '');
  });

  test('whitespace and CRLF around the JSON are fine', () => {
    assert.equal(parseListOutput(`\r\n${fixture('list.json').replace(/\n/g, '\r\n')}\r\n`, PROJECT).length, 40);
  });

  test('the same framework id in two projects gives two different variant ids', () => {
    const text = fixture('list.json');
    const a = parseListOutput(text, 'p:a')[0]!;
    const b = parseListOutput(text, 'p:b')[0]!;
    assert.equal(a.frameworkId, b.frameworkId);
    assert.notEqual(a.id, b.id);
  });
});

test('unknown extra fields are tolerated', () => {
  const copy = JSON.parse(fixture('list.json'));
  copy.pairs[0].somethingNew = { x: 1 };
  copy.extraTopLevel = true;
  assert.equal(parseListOutput(JSON.stringify(copy), PROJECT).length, 40);
});
