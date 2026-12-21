import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ledger } from '../../src/ledger.mjs';
import { buildReport } from '../../src/crew/report.mjs';

test('report counts outcomes, lists failures and flags a broken chain', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rep-'));
  try {
    const l = new Ledger(path.join(dir, 'ledger.jsonl'));
    l.append({ kind: 'night-start', claim: 'start', evidence: { survivors: 3 }, at: '2026-12-22T00:00:00Z' });
    l.append({ kind: 'kill-merged', claim: 'test kills a', evidence: { key: 'a', prNumber: 4 }, at: '2026-12-22T01:00:00Z' });
    l.append({ kind: 'kill-rejected', claim: 'guard: too many files', evidence: { key: 'b' }, at: '2026-12-22T02:00:00Z' });
    l.append({ kind: 'kill-needs-person', claim: 'suspect equivalent', evidence: { key: 'c' }, at: '2026-12-22T07:00:00Z' });
    writeFileSync(path.join(dir, 'savings.jsonl'), '{"inputTokens":100,"outputTokens":10}\n{"inputTokens":50,"outputTokens":5}\n');
    writeFileSync(path.join(dir, 'supervisor.log'), '[t] child exited code=signal:SIGKILL\n[t] child exited code=0\n');
    const text = buildReport({ runDir: dir });
    assert.match(text, /Mutants killed and merged: 1/);
    assert.match(text, /Rejected.*: 1/);
    assert.match(text, /Needs a person.*: 1/);
    assert.match(text, /150 in, 15 out/);
    assert.match(text, /recovered from: 1/);
    assert.match(text, /7\.00 h/);
    assert.match(text, /Chain: intact/);
    assert.match(text, /b: guard: too many files/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
