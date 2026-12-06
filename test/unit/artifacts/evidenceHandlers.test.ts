// EvidenceHandler registry (VSF-004, PRD §9.6) on the same 0.26.1-shaped results tree as evidence.test.ts.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { locateEvidence, locateEvidenceItems, ownedPath, type Evidence } from '../../../src/artifacts/evidence.ts';
import { defaultEvidenceHandlers } from '../../../src/artifacts/evidenceHandlers/index.ts';
import { classify, evidencePicks, type EvidenceHandler, type EvidenceOpenHost } from '../../../src/artifacts/evidenceHandlers/registry.ts';
import type { ArtifactRef } from '../../../src/model/results.ts';

const root = mkdtempSync(join(tmpdir(), 'e2e-evhandlers-'));
after(() => rmSync(root, { recursive: true, force: true }));
const out = join(root, '.e2e', 'vscode-runs', 'r1');
const results = join(out, 'results');
const failed = '61ec727af7bebd70' + '0'.repeat(48);
const failedDir = join(results, 'outcomes-fails-on-assertion-61ec727af7bebd70');
const a1 = join(failedDir, 'attempt-1');
mkdirSync(join(a1, 'screenshots'), { recursive: true });
writeFileSync(join(failedDir, 'trace.md'), '# ✗ fails on assertion');
writeFileSync(join(a1, 'screen-at-failure.txt'), 'h1');
writeFileSync(join(a1, 'screenshots', '001-failure.png'), 'png');
writeFileSync(join(a1, 'video.webm'), 'webm');
writeFileSync(join(a1, 'odd.png'), 'png');
writeFileSync(join(a1, 'data.json'), '{}');
const outside = join(root, 'secret.txt');
writeFileSync(outside, 'x');

// Report order as e2e 0.26.1 writes it: the log comes before the screenshot.
const reportArtifacts: ArtifactRef[] = [
  { kind: 'log', mediaType: 'text/plain', path: join(a1, 'screen-at-failure.txt') },
  { kind: 'screenshot', mediaType: 'image/png', path: join(a1, 'screenshots', '001-failure.png') },
];
const mixed: ArtifactRef[] = [
  ...reportArtifacts,
  { kind: 'log', mediaType: 'image/png', path: join(a1, 'odd.png') }, // image wins over kind 'log'
  { kind: 'attachment', mediaType: 'application/json', path: join(a1, 'data.json') },
  { kind: 'trace', mediaType: 'text/markdown', path: join(a1, 'data.json') }, // a report "trace" is other, as before
  { kind: 'trace', mediaType: 'image/png', path: join(a1, 'odd.png') }, // …but an image called "trace" is a screenshot (review R1)
  { kind: 'trace', mediaType: 'text/plain', path: join(a1, 'screen-at-failure.txt') }, // …and a text file called "trace" a log
  { kind: 'log', path: outside },
];

/** The classification from before VSF-004, kept verbatim as the reference for AC1. */
function legacyLocate(runId: string, artifacts: readonly ArtifactRef[]): Evidence {
  const evidence: Evidence = { runId, screenshots: [], logs: [], other: [] };
  for (const a of artifacts) {
    if (!ownedPath(results, a.path)) continue;
    if (a.kind === 'screenshot' || a.mediaType?.startsWith('image/')) evidence.screenshots.push(a.path);
    else if (a.kind === 'log' || a.mediaType === 'text/plain') evidence.logs.push(a.path);
    else evidence.other.push(a.path);
  }
  evidence.testDir = failedDir;
  evidence.trace = join(failedDir, 'trace.md');
  return evidence;
}

const video: EvidenceHandler = {
  id: 'video',
  bucket: 'other',
  pick: { icon: 'device-camera-video', noun: 'Video' },
  canHandle: (a) => a.path.endsWith('.webm'),
  open: (path, host) => host.openFile(path),
};
const webm: ArtifactRef = { kind: 'video', mediaType: 'video/webm', path: join(a1, 'video.webm') };

describe('EvidenceHandler registry', () => {
  test('AC1: default handlers give the same Evidence as the old if-chain', () => {
    for (const artifacts of [reportArtifacts, mixed, []]) {
      assert.deepEqual(locateEvidence('r1', out, failed, artifacts), legacyLocate('r1', artifacts));
    }
  });

  test('AC1: screenshot is registered before log, so an image the report calls a log stays a screenshot', () => {
    const ids = defaultEvidenceHandlers.map((h) => h.id);
    assert.ok(ids.indexOf('screenshot') < ids.indexOf('log'), ids.join());
  });

  test('AC2: a new handler is one list entry — classified and offered without other changes', () => {
    const { evidence, items } = locateEvidenceItems('r1', out, failed, [...reportArtifacts, webm], { handlers: [...defaultEvidenceHandlers, video] });
    assert.deepEqual(evidence.other, [webm.path]);
    const picks = evidencePicks(items, 't', 'r1');
    assert.deepEqual(picks.at(-1), { label: '$(device-camera-video) Video — t', description: 'video.webm', path: webm.path, handler: video });
  });

  test('AC3: the first registered handler wins', () => {
    const first: EvidenceHandler = { ...video, id: 'first' };
    assert.equal(classify([first, video], webm)?.handler.id, 'first');
    assert.equal(classify([video, first], webm)?.handler.id, 'video');
  });

  test('AC3: a throwing handler declines and is logged; the next one is asked', () => {
    const logs: string[] = [];
    const broken: EvidenceHandler = { ...video, id: 'broken', canHandle: () => { throw new Error('boom'); } };
    const hit = classify([broken, video], webm, (m) => logs.push(m));
    assert.equal(hit?.handler.id, 'video');
    assert.deepEqual(logs, ['evidence handler "broken" failed: boom']);
    assert.equal(classify([broken], webm), undefined);
  });

  test('AC4: no handler ever sees a path outside results/', () => {
    const seen: string[] = [];
    const spy: EvidenceHandler = { ...video, id: 'spy', canHandle: (a) => (seen.push(a.path), false) };
    locateEvidenceItems('r1', out, failed, [...mixed, { kind: 'screenshot', path: join(results, '..', '..', 'x.png') }], { handlers: [spy] });
    assert.ok(seen.length > 0);
    assert.ok(seen.every((p) => ownedPath(results, p)), seen.join('\n'));
  });

  test('AC4: no handler sees a file reached through a symlinked folder that points outside', (t) => {
    const link = join(results, 'evil-cccccccccccccccc');
    try {
      symlinkSync(root, link, 'junction');
    } catch {
      t.skip('symlinks not permitted here');
      return;
    }
    const seen: string[] = [];
    const spy: EvidenceHandler = { ...video, id: 'spy', canHandle: (a) => (seen.push(a.path), false) };
    const { evidence } = locateEvidenceItems('r1', out, failed, [{ kind: 'log', path: join(link, 'secret.txt') }], { handlers: [spy] });
    assert.deepEqual(seen.filter((p) => p.includes('evil-')), []);
    assert.deepEqual(evidence.other, []);
  });

  test('AC5 (unit part): default picks keep the old labels, descriptions and order', () => {
    const { items } = locateEvidenceItems('r1', out, failed, reportArtifacts);
    assert.deepEqual(
      evidencePicks(items, 'outcomes › fails on assertion', 'r1').map(({ label, description }) => ({ label, description })),
      [
        { label: '$(book) Trace — outcomes › fails on assertion', description: 'run r1' },
        { label: '$(file-media) Screenshot — outcomes › fails on assertion', description: '001-failure.png' },
        { label: '$(output) Log — outcomes › fails on assertion', description: 'screen-at-failure.txt' },
      ],
    );
  });

  test('unclaimed artifacts are not offered as picks', () => {
    const { items } = locateEvidenceItems('r1', out, failed, mixed);
    assert.ok(!evidencePicks(items, 't', 'r1').some((p) => p.path.endsWith('data.json')));
  });

  test('handlers open through the host: trace → openTrace, files → openFile', async () => {
    const calls: string[] = [];
    const host: EvidenceOpenHost = { openFile: async (p) => void calls.push(`file ${p}`), openTrace: async (p) => void calls.push(`trace ${p}`) };
    for (const h of defaultEvidenceHandlers) await h.open(`/x/${h.id}`, host);
    assert.deepEqual(calls, ['trace /x/trace', 'file /x/screenshot', 'file /x/log']);
  });
});
