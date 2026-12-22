import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ledger } from '../../src/ledger.mjs';
import { buildReport } from '../../src/crew/report.mjs';

function night(dir) {
  const l = new Ledger(path.join(dir, 'ledger.jsonl'));
  l.append({ kind: 'night-start', claim: 'start', evidence: { survivors: 9 }, at: '2026-12-22T00:00:00Z' });
  l.append({ kind: 'kill-merged', claim: 'test kills a', evidence: { key: 'a', prNumber: 4 }, at: '2026-12-22T01:00:00Z' });
  l.append({ kind: 'kill-merged', claim: 'test kills b', evidence: { key: 'b', prNumber: 5 }, at: '2026-12-22T02:00:00Z' });
  l.append({ kind: 'kill-rejected', claim: 'replay: baseline failed', evidence: { key: 'c' }, at: '2026-12-22T03:00:00Z' });
  l.append({ kind: 'kill-needs-person', claim: 'no test written', evidence: { key: 'd' }, at: '2026-12-22T04:00:00Z' });
  l.append({ kind: 'night-end', claim: 'end', evidence: { stoppedBecause: 'deadline' }, at: '2026-12-22T06:30:00Z' });
  writeFileSync(path.join(dir, 'savings.jsonl'), '{"inputTokens":1000,"outputTokens":10}\n{"inputTokens":500,"outputTokens":5}\n');
}

test('report without a replay says the merges are not checked yet', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rep-'));
  try {
    night(dir);
    writeFileSync(path.join(dir, 'supervisor.log'), '[t] child exited code=0\n');
    const text = buildReport({ runDir: dir });
    assert.match(text, /4 surviving mutants worked on in 6\.5 h \(00:00 UTC to 06:30 UTC\), out of 9/);
    assert.match(text, /2 new tests merged\. Not replayed yet/);
    assert.match(text, /Nothing crashed/);
    assert.match(text, /\*\*Needs you:\*\* 1 mutant Tirion wrote no test for.*1 rejected/);
    assert.match(text, /Ledger: 6 entries, hash chain intact/);
    assert.match(text, /\| #4 \| `a` \| not replayed \|/);
    assert.match(text, /`c`: replay: baseline failed/);
    assert.match(text, /1,500 input and 15 output tokens across 2 jobs/);
    assert.match(text, /Run ended because: deadline/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('report uses the replay, the score, crashes and the gate', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rep-'));
  try {
    night(dir);
    writeFileSync(path.join(dir, 'replay.json'), JSON.stringify({ results: [
      { seq: 2, status: 'verified', detail: 'a: dies with PR #4, survives without it' },
      { seq: 3, status: 'failed', detail: 'b: the mutant already died before this test was added' },
    ] }));
    writeFileSync(path.join(dir, 'score.json'), JSON.stringify({ before: 67.74, after: 70.1, stryker: '10.2.0', commit: 'abcdef123456' }));
    writeFileSync(path.join(dir, 'supervisor.log'), '[2026-12-22T01:30:00.000Z] child exited code=signal:SIGKILL\n');
    writeFileSync(path.join(dir, 'task.log'), '[2026-12-22T02:15:00.000Z] proxy exited code=1, restarting\n');
    const text = buildReport({ runDir: dir, gate: { status: 'OK', at: '2026-12-22T07:00:00Z' } });
    assert.match(text, /1 catch a change no test caught before, 1 only repeat a test merged earlier/);
    assert.match(text, /67\.74% before, 70\.1% after \(Stryker 10\.2\.0, commit abcdef1\)/);
    assert.match(text, /The crew died \(2026-12-22T01:30:00.000Z\)/);
    assert.match(text, /02:15 UTC: the model proxy stopped and was restarted automatically/);
    assert.match(text, /quality gate on the target's main: OK \(checked 07:00 UTC\)/);
    assert.match(text, /\| #5 \| `b` \| already caught by an earlier test \|/);
    assert.doesNotMatch(text, /Nothing crashed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
