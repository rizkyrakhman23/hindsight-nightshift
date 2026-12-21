import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NightState } from '../../src/crew/state.mjs';

function tempState() {
  const dir = mkdtempSync(path.join(tmpdir(), 'nightstate-'));
  return { dir, file: path.join(dir, 'state.json'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('claim returns true then false', () => {
  const { file, cleanup } = tempState();
  try {
    const state = new NightState(file);
    const key = 'javascript:S1:src/a.mjs:3';
    assert.equal(state.claim(key), true);
    assert.equal(state.claim(key), false);
    assert.equal(state.jobStatus(key), 'claimed');
    assert.equal(state.jobStatus('missing:key:1'), undefined);
  } finally {
    cleanup();
  }
});

test('set merges extra fields and persists across reloads', () => {
  const { file, cleanup } = tempState();
  try {
    const state = new NightState(file);
    const key = 'javascript:S1:src/a.mjs:3';
    state.set(key, 'fixed', { branch: 'crew/fix-1', sha: 'abc' });
    assert.equal(state.jobStatus(key), 'fixed');
    const reloaded = new NightState(file);
    assert.equal(reloaded.jobStatus(key), 'fixed');
    reloaded.set(key, 'merged', { pr: 42 });
    assert.deepEqual(reloaded.all()[key], { branch: 'crew/fix-1', sha: 'abc', status: 'merged', pr: 42 });
  } finally {
    cleanup();
  }
});

test('counts reports one entry per status', () => {
  const { file, cleanup } = tempState();
  try {
    const state = new NightState(file);
    state.set('a', 'claimed');
    state.set('b', 'fixed');
    state.set('c', 'fixed');
    state.set('d', 'needs-person');
    const counts = state.counts();
    assert.equal(counts.claimed, 1);
    assert.equal(counts.fixed, 2);
    assert.equal(counts.merged, 0);
    assert.equal(counts.rejected, 0);
    assert.equal(counts['needs-person'], 1);
  } finally {
    cleanup();
  }
});

test('a leftover .tmp file does not break writes', () => {
  const { file, cleanup } = tempState();
  try {
    writeFileSync(`${file}.tmp`, 'garbage from a crashed run');
    const state = new NightState(file);
    state.set('k1', 'claimed');
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(parsed.jobs.k1.status, 'claimed');
    assert.equal(existsSync(`${file}.tmp`), false);
  } finally {
    cleanup();
  }
});

test('a torn file loads as empty state with the recovered flag', () => {
  const { file, cleanup } = tempState();
  try {
    writeFileSync(file, '{"jobs": {"a": {"status": "claimed"');
    const state = new NightState(file);
    assert.equal(state.recovered, true);
    assert.deepEqual(state.all(), {});
    state.set('fresh', 'claimed');
    assert.equal(new NightState(file).jobStatus('fresh'), 'claimed');
  } finally {
    cleanup();
  }
});

test('a non-object json file loads as recovered too', () => {
  const { file, cleanup } = tempState();
  try {
    writeFileSync(file, '[]');
    const state = new NightState(file);
    assert.equal(state.recovered, true);
    assert.deepEqual(state.all(), {});
  } finally {
    cleanup();
  }
});

test('a missing file is empty without the recovered flag', () => {
  const { file, cleanup } = tempState();
  try {
    const state = new NightState(file);
    assert.equal(state.recovered, false);
    assert.deepEqual(state.all(), {});
  } finally {
    cleanup();
  }
});