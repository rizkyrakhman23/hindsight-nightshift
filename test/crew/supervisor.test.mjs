import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs, supervise } from '../../src/crew/supervisor.mjs';

function fakeSpawn(codes, calls) {
  return (cmd, args) => {
    const child = new EventEmitter();
    child.pid = 100 + calls.length;
    calls.push(args);
    const code = codes.shift();
    setImmediate(() => (typeof code === 'string' ? child.emit('exit', null, code) : child.emit('exit', code, null)));
    return child;
  };
}

test('parseArgs reads flags with values and bare flags', () => {
  assert.deepEqual(parseArgs(['--a', '1', '--b', '--c', 'x']), { a: '1', b: true, c: 'x' });
});

test('supervise restarts a killed child and stops after a normal exit', async () => {
  const runDir = mkdtempSync(path.join(tmpdir(), 'sup-'));
  try {
    const calls = [];
    const lines = [];
    const result = await supervise({ args: ['--repo', 'r'], hours: 1, runDir, entry: 'main.mjs', spawnFn: fakeSpawn(['SIGKILL', 1, 0], calls), sleep: async () => {}, log: (l) => lines.push(l) });
    assert.equal(result.restarts, 2);
    assert.equal(result.reason, 'finished');
    assert.equal(calls.length, 3);
    assert.ok(calls.every((a) => a.includes('--hours') && a.includes('--repo')));
    assert.ok(lines.some((l) => l.includes('child exited code=signal:SIGKILL')));
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('supervise stops restarting once the deadline has passed', async () => {
  const runDir = mkdtempSync(path.join(tmpdir(), 'sup-'));
  try {
    let t = 0;
    const calls = [];
    const result = await supervise({ args: [], hours: 1, runDir, entry: 'm.mjs', spawnFn: fakeSpawn([1, 1, 1], calls), now: () => t, sleep: async () => { t += 2 * 3600000; }, log: () => {} });
    assert.equal(result.reason, 'deadline');
    assert.equal(calls.length, 1);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});
