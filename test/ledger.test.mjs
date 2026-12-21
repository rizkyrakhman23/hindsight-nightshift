import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ledger, ZERO_HASH, canonicalJson, verifyChain } from '../src/ledger.mjs';

function tempDir() {
  return mkdtempSync(path.join(tmpdir(), 'ledger-test-'));
}

test('first entry prev is zeros', () => {
  const dir = tempDir();
  try {
    const ledger = new Ledger(path.join(dir, 'l.jsonl'));
    const entry = ledger.append({ kind: 'commit', claim: 'first', evidence: { sha: 'abc' } });
    assert.equal(entry.prev, ZERO_HASH);
    assert.equal(entry.seq, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hashes chain', () => {
  const dir = tempDir();
  try {
    const ledger = new Ledger(path.join(dir, 'l.jsonl'));
    const a = ledger.append({ kind: 'commit', claim: 'a', evidence: { sha: '1' }, at: '2024-01-01T00:00:00.000Z' });
    const b = ledger.append({ kind: 'commit', claim: 'b', evidence: { sha: '2' }, at: '2024-01-02T00:00:00.000Z' });
    assert.equal(b.prev, a.hash);
    const chain = verifyChain(ledger.entries());
    assert.equal(chain.ok, true);
    assert.equal(chain.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tampering with one claim breaks the chain at that seq', () => {
  const dir = tempDir();
  try {
    const ledger = new Ledger(path.join(dir, 'l.jsonl'));
    ledger.append({ kind: 'commit', claim: 'a', evidence: { sha: '1' }, at: '2024-01-01T00:00:00.000Z' });
    ledger.append({ kind: 'commit', claim: 'b', evidence: { sha: '2' }, at: '2024-01-02T00:00:00.000Z' });
    const entries = ledger.entries();
    entries[1].claim = 'tampered';
    const chain = verifyChain(entries);
    assert.equal(chain.ok, false);
    assert.equal(chain.brokenAt, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('reordering entries breaks it', () => {
  const dir = tempDir();
  try {
    const ledger = new Ledger(path.join(dir, 'l.jsonl'));
    ledger.append({ kind: 'commit', claim: 'a', evidence: { sha: '1' }, at: '2024-01-01T00:00:00.000Z' });
    ledger.append({ kind: 'commit', claim: 'b', evidence: { sha: '2' }, at: '2024-01-02T00:00:00.000Z' });
    const entries = ledger.entries();
    const chain = verifyChain([entries[1], entries[0]]);
    assert.equal(chain.ok, false);
    assert.equal(chain.brokenAt, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a torn tail line is ignored and the next append is valid', () => {
  const dir = tempDir();
  try {
    const file = path.join(dir, 'l.jsonl');
    const ledger = new Ledger(file);
    ledger.append({ kind: 'commit', claim: 'a', evidence: { sha: '1' }, at: '2024-01-01T00:00:00.000Z' });
    writeFileSync(file, readFileSync(file, 'utf8') + '{"torn": tru');

    const reloaded = new Ledger(file);
    assert.equal(reloaded.entries().length, 1);
    assert.ok(reloaded.tornTail);
    const entry = reloaded.append({ kind: 'commit', claim: 'b', evidence: { sha: '2' }, at: '2024-01-02T00:00:00.000Z' });
    assert.equal(entry.seq, 2);
    const chain = verifyChain(reloaded.entries());
    assert.equal(chain.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('canonicalJson is key-order independent', () => {
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }));
  assert.equal(canonicalJson({ b: 1, a: 2 }), '{"a":2,"b":1}');
});
