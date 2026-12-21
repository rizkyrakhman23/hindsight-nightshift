import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { endOrphans, parseArgs, supervise } from '../../src/crew/supervisor.mjs';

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
    const result = await supervise({ args: ['--repo', 'r'], hours: 1, runDir, entry: 'main.mjs', spawnFn: fakeSpawn(['SIGKILL', 1, 0], calls), cleanup: (pid) => [pid + 1000], sleep: async () => {}, log: (l) => lines.push(l) });
    assert.equal(result.restarts, 2);
    assert.equal(result.reason, 'finished');
    assert.equal(calls.length, 3);
    assert.ok(calls.every((a) => a.includes('--hours') && a.includes('--repo')));
    assert.ok(lines.some((l) => l.includes('child exited code=signal:SIGKILL')));
    assert.equal(lines.filter((l) => l.startsWith('ended orphaned')).length, 2);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('supervise stops restarting once the deadline has passed', async () => {
  const runDir = mkdtempSync(path.join(tmpdir(), 'sup-'));
  try {
    let t = 0;
    const calls = [];
    const result = await supervise({ args: [], hours: 1, runDir, entry: 'm.mjs', spawnFn: fakeSpawn([1, 1, 1], calls), now: () => t, cleanup: () => [], sleep: async () => { t += 2 * 3600000; }, log: () => {} });
    assert.equal(result.reason, 'deadline');
    assert.equal(calls.length, 1);
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
});

test('endOrphans ends the children of the dead crew, and does nothing off Windows', () => {
  const calls = [];
  const run = (cmd, args) => { calls.push([cmd, ...args]); return { stdout: cmd.startsWith('powershell') ? '11\r\n12\r\n' : '' }; };
  assert.deepEqual(endOrphans(7, { platform: 'win32', run }), ['11', '12']);
  assert.match(calls[0].join(' '), /ParentProcessId=7/);
  assert.deepEqual(calls[1], ['taskkill.exe', '/F', '/T', '/PID', '11']);
  assert.deepEqual(endOrphans(7, { platform: 'linux', run }), []);
  assert.equal(calls.length, 3);
});
