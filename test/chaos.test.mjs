import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { toolJournalSource } from '@future-agi/omega-core';
import orders from '../src/chaos/scenarios/orders.mjs';
import { sweep } from '../src/chaos/sweep.mjs';
import { renderComparison, renderMatrix } from '../src/chaos/matrix.mjs';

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

test('orders scenario builds a journaled runner when OMEGA_TOOL_JOURNAL_DIR is set', () => {
  const journalDir = tempDir();
  const hooks = { beforeTool() {}, afterTool() {}, onCheckpoint() {} };
  process.env.OMEGA_TOOL_JOURNAL_DIR = journalDir;
  try {
    const { runner } = orders.build(tempDir(), hooks);
    assert.notEqual(toolJournalSource(runner), 'none', 'journal should be on when OMEGA_TOOL_JOURNAL_DIR is set');
  } finally {
    delete process.env.OMEGA_TOOL_JOURNAL_DIR;
    rmSync(journalDir, { recursive: true, force: true });
  }
});

test('renderComparison marks fixed, same and worse points and writes the summary line', () => {
  const mk = (journal, verdicts) => ({
    scenario: 'orders',
    generatedAt: '2026-01-01T00:00:00.000Z',
    journal,
    points: verdicts.map(([point, verdict]) => ({ point, verdict })),
    summary: { total: verdicts.length, exactlyOnce: 0, atLeastOnce: 0, failed: 0 },
  });
  const off = mk(false, [
    ['checkpoint:1', 'exactlyOnce'],
    ['inside:check_stock', 'atLeastOnce'],
    ['inside:charge_card', 'exactlyOnce'],
    ['inside:book_courier', 'atLeastOnce'],
  ]);
  const on = mk(true, [
    ['checkpoint:1', 'exactlyOnce'],       // same: already exactly-once
    ['inside:check_stock', 'exactlyOnce'], // fixed: journal removed the duplicate
    ['inside:charge_card', 'atLeastOnce'], // worse: journal introduced a duplicate
    ['inside:book_courier', 'atLeastOnce'], // same: still at-least-once
  ]);
  const md = renderComparison(off, on);
  const rows = md.split('\n').filter((l) => l.startsWith('|') && !l.startsWith('| point') && !l.startsWith('|--'));
  assert.deepEqual(rows, [
    '| checkpoint:1 | exactlyOnce | exactlyOnce | same |',
    '| inside:check_stock | atLeastOnce | exactlyOnce | fixed |',
    '| inside:charge_card | exactlyOnce | atLeastOnce | worse |',
    '| inside:book_courier | atLeastOnce | atLeastOnce | same |',
  ], 'one row per kill point, same order, with fixed/same/worse cells');
  assert.ok(
    md.includes('journal fixed 1 of 2 at-least-once points'),
    `summary line should count at-least-once points fixed, got:\n${md}`,
  );
});
