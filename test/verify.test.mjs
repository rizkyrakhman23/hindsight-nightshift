import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ledger, sha256 } from '../src/ledger.mjs';
import { builtinChecks, verifyLedger } from '../src/verify.mjs';

function tempDir() {
  return mkdtempSync(path.join(tmpdir(), 'verify-test-'));
}

test('verifyLedger trust math (2 verified, 1 failed, 1 unchecked => 0.5)', async () => {
  const ledger = new Ledger(path.join(tempDir(), 'l.jsonl'));
  const entries = [];
  entries.push(ledger.append({ kind: 'ok', claim: '1', evidence: {}, at: '2024-01-01T00:00:00.000Z' }));
  entries.push(ledger.append({ kind: 'ok', claim: '2', evidence: {}, at: '2024-01-02T00:00:00.000Z' }));
  entries.push(ledger.append({ kind: 'bad', claim: '3', evidence: {}, at: '2024-01-03T00:00:00.000Z' }));
  entries.push(ledger.append({ kind: 'none', claim: '4', evidence: {}, at: '2024-01-04T00:00:00.000Z' }));

  const result = await verifyLedger(entries, {
    ok: () => ({ ok: true, detail: 'fine' }),
    bad: () => ({ ok: false, detail: 'nope' }),
  });
  assert.equal(result.trust, 0.5);
  assert.deepEqual(result.summary, { verified: 2, failed: 1, unchecked: 1, total: 4 });
});

test('a throwing check is failed', async () => {
  const ledger = new Ledger(path.join(tempDir(), 'l.jsonl'));
  const entries = [ledger.append({ kind: 'boom', claim: 'x', evidence: {}, at: '2024-01-01T00:00:00.000Z' })];
  const result = await verifyLedger(entries, {
    boom: () => { throw new Error('exploded'); },
  });
  assert.equal(result.results[0].status, 'failed');
  assert.equal(result.results[0].detail, 'exploded');
  assert.equal(result.trust, 0);
});

test('the commit check passes for a real commit in a temp git repo and fails for a fake sha', async () => {
  const dir = tempDir();
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    writeFileSync(path.join(dir, 'a.txt'), 'hello');
    execFileSync('git', ['add', 'a.txt'], { cwd: dir });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init'], { cwd: dir });
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();

    const checks = builtinChecks({ repoDir: dir });
    const ok = await checks.commit({ seq: 1, kind: 'commit', evidence: { sha } });
    assert.equal(ok.ok, true);

    const bad = await checks.commit({ seq: 2, kind: 'commit', evidence: { sha: 'f'.repeat(40) } });
    assert.equal(bad.ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('file-hash passes and fails correctly', async () => {
  const dir = tempDir();
  try {
    writeFileSync(path.join(dir, 'f.txt'), 'data');
    const checks = builtinChecks({ repoDir: dir });
    const ok = await checks['file-hash']({ seq: 1, kind: 'file-hash', evidence: { path: 'f.txt', sha256: sha256('data') } });
    assert.equal(ok.ok, true);

    const bad = await checks['file-hash']({ seq: 2, kind: 'file-hash', evidence: { path: 'f.txt', sha256: 'f'.repeat(64) } });
    assert.equal(bad.ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
