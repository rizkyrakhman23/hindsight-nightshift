import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runJobWorkflow } from '../../src/crew/jobflow.mjs';

const job = { key: 'index.js:1:1:X:1' };
const order = ['a', 'b', 'c'];

function table(calls, overrides = {}) {
  const base = {
    a: async () => { calls.push('a'); return { ok: true }; },
    b: async () => { calls.push('b'); return { ok: true }; },
    c: async () => { calls.push('c'); return { ok: true, verdict: 'merged' }; },
  };
  return { ...base, ...overrides };
}

test('steps run once in order and the verdict comes from the last step', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jf-'));
  try {
    const calls = [];
    const out = await runJobWorkflow({ deps: {}, ctx: {}, job, jobDir: dir, steps: table(calls), order });
    assert.deepEqual(calls, ['a', 'b', 'c']);
    assert.equal(out.verdict, 'merged');
    JSON.parse(readFileSync(path.join(dir, 'results.json'), 'utf8'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a throwing step becomes an exception result and the workflow still ends', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jf-'));
  try {
    const calls = [];
    const out = await runJobWorkflow({ deps: {}, ctx: {}, job, jobDir: dir, order, steps: table(calls, { b: async () => { throw new Error('boom'); }, c: async (d, c, j, prior) => ({ ok: false, verdict: 'rejected', reason: prior.b.reason }) }) });
    assert.equal(out.verdict, 'rejected');
    assert.match(out.reason, /exception: boom/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('stored results are reused, so finished steps never run again', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jf-'));
  try {
    writeFileSync(path.join(dir, 'results.json'), JSON.stringify({ a: { ok: true }, b: { ok: true } }));
    const calls = [];
    const out = await runJobWorkflow({ deps: {}, ctx: {}, job, jobDir: dir, steps: table(calls), order });
    assert.deepEqual(calls, ['c']);
    assert.equal(out.verdict, 'merged');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a second call on a finished job repeats nothing', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'jf-'));
  try {
    const calls = [];
    await runJobWorkflow({ deps: {}, ctx: {}, job, jobDir: dir, steps: table(calls), order });
    const again = await runJobWorkflow({ deps: {}, ctx: {}, job, jobDir: dir, steps: table(calls), order });
    assert.deepEqual(calls, ['a', 'b', 'c']);
    assert.equal(again.verdict, 'merged');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
