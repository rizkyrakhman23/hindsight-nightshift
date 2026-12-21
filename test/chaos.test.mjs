import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sweep } from '../src/chaos/sweep.mjs';
import { renderMatrix } from '../src/chaos/matrix.mjs';

const scenarioPath = resolve('src/chaos/scenarios/orders.mjs');

function tempDir() {
  return mkdtempSync(join(tmpdir(), 'chaos-test-'));
}

test('chaos sweep on orders scenario: selected points killed, resumed succeeded, bank charged exactly once', async () => {
  const workRoot = tempDir();
  const seen = [];
  try {
    const result = await sweep({
      scenarioPath,
      workRoot,
      only: ['checkpoint:2', 'inside:book_courier'],
      onPoint: (r) => seen.push(r.point),
    });
    assert.deepEqual(seen, ['checkpoint:2', 'inside:book_courier'], 'onPoint should fire per swept point');
    assert.equal(result.points.length, 2, 'should sweep exactly the two requested points');
    for (const p of result.points) {
      assert.equal(p.killed, true, `point ${p.point} should be killed`);
      assert.equal(p.resumedStatus, 'succeeded', `point ${p.point} resumed status should be succeeded`);
      // Bank must be exactly 1 at every point (idempotent charge).
      assert.equal(p.effects.bank, 1, `point ${p.point} bank should be 1, got ${p.effects.bank}`);
    }
    const md = renderMatrix(result);
    // Matrix should have a row per point (header + separator + rows).
    const rows = md.split('\n').filter((l) => l.startsWith('|') && !l.startsWith('| point') && !l.startsWith('|--'));
    assert.equal(rows.length, result.points.length, 'matrix should have one row per point');
  } finally {
    rmSync(workRoot, { recursive: true, force: true });
  };
});
