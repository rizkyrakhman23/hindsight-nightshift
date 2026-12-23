// Offline stand-ins for the three outside services the crew talks to: Tirion, GitHub (git + gh) and SonarQube Cloud.
// They exist so anyone can run the pull-the-plug test without keys, on any OS. Everything they do is written to
// <worldDir>/world.jsonl, one line per call, so the record survives a killed process and can be counted afterwards.
// Nothing here is used by the real crew (src/crew/night-main.mjs).
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The one mutant the offline crew works on (the same one the live pull-the-plug test killed, runs/plug1).
export const OFFLINE_JOB = { key: 'index.js:249:21:EqualityOperator:216', file: 'index.js', line: 249, original: '===', replacement: '!==' };

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

export function readWorld(worldDir) {
  const file = join(worldDir, 'world.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line));
}

export function countCalls(events, service, call) {
  return events.filter((e) => e.service === service && e.call === call).length;
}

export function createStandIns(worldDir, { delayMs = 0, now = () => new Date().toISOString(), pid = process.pid } = {}) {
  mkdirSync(worldDir, { recursive: true });
  const record = (service, call, detail = {}) => {
    appendFileSync(join(worldDir, 'world.jsonl'), `${JSON.stringify({ at: now(), pid, service, call, ...detail })}\n`);
  };
  const nextPr = () => 100 + countCalls(readWorld(worldDir), 'github', 'openPullRequest') + 1;
  const ok = { code: 0, stdout: '', stderr: '' };

  const git = {
    pruneWorktrees: async () => {},
    fetch: async () => {},
    addWorktree: async (branch) => { record('github', 'addWorktree', { branch }); return ok; },
    removeWorktree: async () => {},
    deleteBranch: async () => {},
    diffStat: async () => ({ files: ['test/test.js'], insertions: 12, deletions: 0 }),
    addedText: async () => "test('stand-in test', () => {});",
    commitAll: async () => { record('github', 'commitAll'); return 'standin0000000'; },
    push: async (dir, branch) => { record('github', 'push', { branch }); return ok; },
    findPullRequest: async () => null,
    openPullRequest: async ({ branch }) => { const number = nextPr(); record('github', 'openPullRequest', { branch, number }); return number; },
    mergePullRequest: async ({ number, sha }) => { record('github', 'mergePullRequest', { number, sha }); return ok; },
    closePullRequest: async ({ number }) => { record('github', 'closePullRequest', { number }); },
  };

  const tirion = {
    run: async () => {
      record('tirion', 'start');
      await pause(delayMs);
      record('tirion', 'finish');
      return { ok: true, status: 'done', sessionId: `standin-${pid}`, modelSteps: 1, toolCalls: 1, inputTokens: 0, outputTokens: 0 };
    },
  };

  const sonar = {
    waitForCommit: async (projectKey, sha) => { await pause(delayMs); record('sonar', 'waitForCommit', { sha }); return true; },
    gate: async () => { record('sonar', 'gate', { status: 'OK' }); return { status: 'OK', conditions: [] }; },
  };

  const mutation = {
    guardTestDiff: () => ({ ok: true, reasons: [] }),
    verifyKill: async () => { await pause(delayMs); record('mutation', 'verifyKill'); return { ok: true, mutantExitCode: 1, mutantOutputSha256: 'standin', baselineRuns: 3 }; },
  };

  return { git, tirion, sonar, mutation, exec: async () => ok };
}
