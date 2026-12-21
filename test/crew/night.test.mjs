import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { slugOf } from '../../src/crew/job.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ledger, verifyChain } from '../../src/ledger.mjs';
import { NightState } from '../../src/crew/state.mjs';
import * as realMutation from '../../src/crew/mutation.mjs';
import { runNight } from '../../src/crew/night.mjs';

const SOURCE = 'a >= 1;\nb > 2;\nsort(c);\n';
function report() {
  const mk = (id, line, original, replacement, mutatorName = 'EqualityOperator') => ({ id, mutatorName, replacement, status: 'Survived', location: { start: { line, column: 3 }, end: { line, column: 3 + original.length } } });
  return { schemaVersion: '1.0', files: { 'index.js': { language: 'javascript', source: SOURCE, mutants: [mk('1', 1, '>=', '>'), mk('2', 2, '>', '>='), mk('3', 3, 'sort', '', 'BlockStatement')] } } };
}

function setup(over = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'night-'));
  const reportPath = path.join(dir, 'mutation.json');
  writeFileSync(reportPath, JSON.stringify(report()));
  const calls = { tirion: 0, open: 0, merge: [], close: 0, push: 0 };
  let prs = {};
  const git = {
    pruneWorktrees: () => ({ code: 0 }), removeWorktree: () => ({ code: 0 }), deleteBranch: () => ({ code: 0 }), fetch: () => ({ code: 0 }),
    addWorktree: () => ({ code: 0 }),
    diffStat: () => ({ files: ['test/test.js'], insertions: 5, deletions: 0 }),
    addedText: () => "t('x', () => {});",
    commitAll: (d, m) => 'sha-' + m.length,
    push: () => { calls.push += 1; if (over.pushThrowsOnce && calls.push === 1) throw new Error('killed'); return { code: 0 }; },
    findPullRequest: (branch) => prs[branch] ?? null,
    openPullRequest: ({ branch }) => { calls.open += 1; prs[branch] = { number: 100 + calls.open, state: 'open', headSha: 'x' }; return 100 + calls.open; },
    mergePullRequest: (a) => { calls.merge.push(a); return { code: 0 }; },
    closePullRequest: () => { calls.close += 1; return { code: 0 }; },
  };
  const deps = {
    git,
    tirion: { run: async () => { calls.tirion += 1; return { ok: true, status: 'completed', sessionId: 's', modelSteps: 3, toolCalls: 4, inputTokens: 10, outputTokens: 2 }; } },
    sonar: { waitForCommit: async () => true, gate: async () => ({ status: 'OK', conditions: [] }) },
    mutation: { ...realMutation, verifyKill: async () => ({ ok: true, mutantExitCode: 1, mutantOutputSha256: 'h', baselineRuns: 3, reason: null }), ...(over.mutation ?? {}) },
    state: new NightState(path.join(dir, 'state.json')),
    ledger: new Ledger(path.join(dir, 'ledger.jsonl')),
    now: over.now ?? (() => 1000),
    log: (l) => deps.logs.push(l),
    logs: [],
  };
  const config = { repoDir: dir, ghRepo: 'o/r', projectKey: 'k', reportPath, runDir: dir, testCommand: ['node', '--test'], deadlineMs: over.deadlineMs ?? 10 ** 12, maxAttempts: 2 };
  return { dir, deps, config, calls };
}

test('three jobs merge with the exact sha and the ledger chain verifies', async () => {
  const { dir, deps, config, calls } = setup();
  try {
    const r = await runNight(config, deps);
    assert.equal(r.merged, 3);
    assert.equal(r.stoppedBecause, 'no jobs left');
    assert.equal(calls.merge.length, 3);
    assert.ok(calls.merge.every((m) => /^sha-/.test(m.sha) && m.ghRepo === 'o/r'));
    const kinds = deps.ledger.entries().map((e) => e.kind);
    assert.deepEqual([kinds[0], kinds.at(-1)], ['night-start', 'night-end']);
    assert.equal(kinds.filter((k) => k === 'kill-merged').length, 3);
    assert.ok(verifyChain(deps.ledger.entries()).ok);
    JSON.parse(readFileSync(path.join(dir, 'heartbeat.json'), 'utf8'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a guard rejection is recorded with its reason and nothing merges', async () => {
  const { dir, deps, config, calls } = setup();
  deps.git.diffStat = () => ({ files: ['src/x.js'], insertions: 1, deletions: 0 });
  try {
    const r = await runNight(config, deps);
    assert.equal(r.merged, 0);
    assert.equal(calls.merge.length, 0);
    assert.ok(deps.ledger.entries().some((e) => e.kind === 'kill-rejected' && /guard/.test(e.claim)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('after a kill the job resumes from stored results: no second Tirion run, one PR, one merge', async () => {
  const { dir, deps, config, calls } = setup();
  try {
    const key = realMutation.parseSurvivors(report())[0].key;
    const slug = slugOf(key);
    // State left by a process that was killed right after the fix step finished.
    deps.state.set(key, 'claimed', { attempt: 1 });
    mkdirSync(path.join(dir, 'jobs', slug), { recursive: true });
    writeFileSync(path.join(dir, 'jobs', slug, 'results.json'), JSON.stringify({ prepare: { ok: true }, fix: { ok: true, tirion: { sessionId: 'old', inputTokens: 7, outputTokens: 1 } } }));
    const r = await runNight({ ...config, maxJobs: 1 }, deps);
    assert.equal(r.merged, 1);
    assert.equal(calls.tirion, 0);
    assert.equal(calls.open, 1);
    assert.equal(calls.merge.length, 1);
    assert.ok(deps.logs.some((l) => l.includes(`resume key=${key} attempt=2`)));
    const entry = deps.ledger.entries().find((e) => e.kind === 'kill-merged');
    assert.equal(entry.evidence.tirion.sessionId, 'old');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('merged jobs are skipped on a second run', async () => {
  const { dir, deps, config, calls } = setup();
  try {
    await runNight(config, deps);
    const before = calls.merge.length;
    const again = await runNight(config, { ...deps, state: new NightState(path.join(dir, 'state.json')) });
    assert.equal(again.jobs, 0);
    assert.equal(calls.merge.length, before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a deadline in the past starts no job', async () => {
  const { dir, deps, config } = setup({ now: () => 5000, deadlineMs: 1000 });
  try {
    const r = await runNight(config, deps);
    assert.equal(r.jobs, 0);
    assert.equal(r.stoppedBecause, 'deadline');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an exhausted attempt counter turns into needs-person', async () => {
  const { dir, deps, config } = setup();
  try {
    const key = realMutation.parseSurvivors(report())[0].key;
    deps.state.set(key, 'claimed', { attempt: 2 });
    const r = await runNight({ ...config, maxJobs: 0 }, deps);
    assert.ok(r.needsPerson >= 0);
    await runNight(config, deps);
    assert.equal(deps.state.jobStatus(key), 'needs-person');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
