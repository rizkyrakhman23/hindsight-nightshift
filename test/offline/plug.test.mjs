import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { countCalls, createStandIns, readWorld } from '../../src/offline/standins.mjs';
import { runOfflineCrew } from '../../src/offline/crew.mjs';
import { judge, plugOffline } from '../../src/offline/plug.mjs';

const fresh = () => mkdtempSync(path.join(tmpdir(), 'plug-offline-'));

test('stand-ins record every outside call and number pull requests', async () => {
  const dir = fresh();
  try {
    const s = createStandIns(dir);
    assert.deepEqual(readWorld(dir), []);
    await s.tirion.run({});
    assert.equal(await s.git.openPullRequest({ branch: 'b' }), 101);
    assert.equal(await s.git.openPullRequest({ branch: 'b' }), 102);
    await s.git.closePullRequest({ number: 101 });
    assert.equal((await s.sonar.gate('k')).status, 'OK');
    const events = readWorld(dir);
    assert.equal(countCalls(events, 'tirion', 'start'), 1);
    assert.equal(countCalls(events, 'github', 'openPullRequest'), 2);
    assert.equal(countCalls(events, 'github', 'closePullRequest'), 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the offline crew runs the real job steps to a merge', async () => {
  const dir = fresh();
  try {
    const out = await runOfflineCrew({ runDir: dir, delayMs: 0 });
    assert.equal(out.verdict, 'merged');
    assert.deepEqual(Object.keys(out.results), ['prepare', 'fix', 'check', 'publish', 'gate', 'decide']);
    const again = await runOfflineCrew({ runDir: dir, delayMs: 0 });
    assert.equal(again.verdict, 'merged');
    assert.equal(countCalls(readWorld(dir), 'tirion', 'start'), 1, 'a finished job never calls Tirion again');
    assert.match(readFileSync(path.join(dir, 'night.log'), 'utf8'), /verdict=merged/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('judge fails without a kill, on a second Tirion run, or on a changed fix', () => {
  const fix = { ok: true, tirion: { sessionId: 's' } };
  const results = { fix, decide: { verdict: 'merged' } };
  const one = (service, call) => ({ service, call });
  const events = [one('tirion', 'start'), one('github', 'openPullRequest'), one('github', 'mergePullRequest')];
  const killed = { fixBefore: JSON.stringify(fix) };
  assert.equal(judge({ killed, results, events }).pass, true);
  assert.equal(judge({ killed: null, results, events }).pass, false);
  assert.equal(judge({ killed, results, events: [...events, one('tirion', 'start')] }).pass, false);
  assert.equal(judge({ killed: { fixBefore: '{}' }, results, events }).pass, false);
});

test('pull the plug: a SIGKILLed crew is restarted by the supervisor and finishes without redoing the fix', { timeout: 240000 }, async () => {
  const dir = fresh();
  try {
    const lines = [];
    const report = await plugOffline({ runDir: dir, delayMs: 1500, say: (l) => lines.push(l) });
    assert.equal(report.pass, true, lines.join('\n'));
    assert.deepEqual(report.stepsDoneBeforeKill, ['prepare', 'fix']);
    assert.equal(report.tirionRuns, 1);
    assert.equal(report.prsOpened, 1);
    assert.equal(report.merges, 1);
    assert.ok(lines.some((l) => /PULLING THE PLUG/.test(l)));
    assert.ok(lines.some((l) => /restarts=1/.test(l)));
    assert.ok(existsSync(path.join(dir, 'plug-result.json')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
