// e2e's output kept with a run (VSF-024): capped, redacted like Copy Diagnostics plus secret env values.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { OUTPUT_LOG, OutputLog, redactOutput, tailLines } from '../../../src/artifacts/outputLog.ts';

const base = mkdtempSync(join(tmpdir(), 'e2e-outlog-'));
after(() => rmSync(base, { recursive: true, force: true }));

const redaction = { home: 'C:\\Users\\ada', folders: ['C:\\Users\\ada\\shop'], env: { OPENAI_API_KEY: 'sk-1234567890', SHORT_TOKEN: 'abc', PATH: 'C:\\Windows\\system32' } };

describe('output.log', () => {
  test('keeps about the last characters within the cap, from the next line on, and says how much was dropped', () => {
    const log = new OutputLog(10);
    log.append('line1\n');
    log.append('line2\n');
    // The cap kept "ne1\nline2\n"; the cut line's rest ("ne1") is dropped too.
    assert.equal(log.text(), '[6 earlier characters dropped; output.log keeps about the last 10]\nline2\n');
    log.append('x'.repeat(25));
    assert.ok(log.text().endsWith('x'.repeat(10)), 'one long line is kept as cut');
  });

  test('redacts workspace and home paths (both slash styles, any case, JSON-escaped) and long secret env values only', () => {
    const text = 'key sk-1234567890 in c:\\users\\ada\\shop\\tests\\a.e2e.ts and C:/Users/ada/.cache, json "C:\\\\Users\\\\ada\\\\x", token abc, path C:\\Windows\\system32';
    assert.equal(redactOutput(text, redaction), 'key <OPENAI_API_KEY> in <workspace0>\\tests\\a.e2e.ts and ~/.cache, json "~\\\\x", token abc, path C:\\Windows\\system32');
  });

  test('writes <dir>/output.log redacted, and nothing when there was no output', () => {
    const log = new OutputLog();
    assert.equal(log.write(join(base, 'empty'), redaction), undefined);
    assert.equal(existsSync(join(base, 'empty')), false);
    log.append('Error: browser not installed at C:\\Users\\ada\\.cache\n');
    const path = log.write(join(base, 'run1'), redaction);
    assert.equal(path, join(base, 'run1', OUTPUT_LOG));
    assert.equal(readFileSync(path!, 'utf8'), 'Error: browser not installed at ~\\.cache\n');
  });

  test('tailLines ignores the trailing newline and handles CRLF', () => {
    assert.deepEqual(tailLines('a\r\nb\nc\n', 2), ['b', 'c']);
    assert.deepEqual(tailLines('', 3), []);
  });
});
