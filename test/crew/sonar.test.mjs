import test from 'node:test';
import assert from 'node:assert/strict';
import { createSonar } from '../../src/crew/sonar.mjs';

test('listIssues builds the URL and maps issues', async () => {
  const calls = [];
  const sonar = createSonar({
    fetchJson: async (url) => {
      calls.push(url);
      return {
        issues: [
          { key: 'K1', rule: 'javascript:S1234', severity: 'MAJOR', type: 'CODE_SMELL', component: 'proj:src/crew/sonar.mjs', textRange: { startLine: 42 }, message: 'Fix me' },
          { key: 'K2', rule: 'r2', severity: 'MINOR', type: 'BUG', component: 'plaincomponent', message: 'no range' },
        ],
      };
    },
  });
  const issues = await sonar.listIssues('proj');
  assert.equal(calls[0], 'https://sonarcloud.io/api/issues/search?componentKeys=proj&resolved=false&ps=500');
  assert.deepEqual(issues[0], { key: 'K1', rule: 'javascript:S1234', severity: 'MAJOR', type: 'CODE_SMELL', file: 'src/crew/sonar.mjs', line: 42, message: 'Fix me' });
  assert.equal(issues[1].file, 'plaincomponent');
  assert.equal(issues[1].line, null);
});

test('listIssues adds pullRequest and branch scopes and honours baseUrl', async () => {
  const calls = [];
  const sonar = createSonar({
    baseUrl: 'https://sonar.example.com',
    fetchJson: async (url) => {
      calls.push(url);
      return { issues: [] };
    },
  });
  await sonar.listIssues('proj', { pullRequest: 7 });
  await sonar.listIssues('proj', { branch: 'main' });
  assert.equal(calls[0], 'https://sonar.example.com/api/issues/search?componentKeys=proj&resolved=false&ps=500&pullRequest=7');
  assert.equal(calls[1], 'https://sonar.example.com/api/issues/search?componentKeys=proj&resolved=false&ps=500&branch=main');
});

test('gate maps project status conditions', async () => {
  const calls = [];
  const sonar = createSonar({
    fetchJson: async (url) => {
      calls.push(url);
      return {
        projectStatus: {
          status: 'ERROR',
          conditions: [
            { metricKey: 'duplicated_lines_density', status: 'OK', actualValue: '0.0', threshold: '3' },
            { metricKey: 'coverage', status: 'ERROR', actualValue: '10.0', threshold: '80' },
          ],
        },
      };
    },
  });
  const result = await sonar.gate('proj', { pullRequest: 7 });
  assert.equal(calls[0], 'https://sonarcloud.io/api/qualitygates/project_status?projectKey=proj&pullRequest=7');
  assert.equal(result.status, 'ERROR');
  assert.deepEqual(result.conditions[0], { metric: 'duplicated_lines_density', status: 'OK', actual: '0.0', threshold: '3' });
  assert.deepEqual(result.conditions[1], { metric: 'coverage', status: 'ERROR', actual: '10.0', threshold: '80' });
});

test('analysedCommit returns the newest revision or null', async () => {
  const calls = [];
  let payload = { analyses: [{ revision: 'newsha', date: '2024-02-01' }, { revision: 'oldsha' }] };
  const sonar = createSonar({
    fetchJson: async (url) => {
      calls.push(url);
      return payload;
    },
  });
  assert.equal(await sonar.analysedCommit('proj', { branch: 'main' }), 'newsha');
  assert.equal(calls[0], 'https://sonarcloud.io/api/project_analyses/search?project=proj&branch=main');
  payload = { analyses: [] };
  assert.equal(await sonar.analysedCommit('proj'), null);
  assert.equal(calls[1], 'https://sonarcloud.io/api/project_analyses/search?project=proj');
});

test('waitForCommit returns true after two polls', async () => {
  let poll = 0;
  const sonar = createSonar({
    fetchJson: async () => {
      poll += 1;
      return { analyses: [{ revision: poll === 1 ? 'other' : 'deadbeef' }] };
    },
  });
  const slept = [];
  const result = await sonar.waitForCommit('proj', 'deadbeef', { sleep: async (ms) => { slept.push(ms); } });
  assert.equal(result, true);
  assert.equal(poll, 2);
  assert.deepEqual(slept, [15000]);
});

test('waitForCommit returns false on timeout', async () => {
  let poll = 0;
  const sonar = createSonar({
    fetchJson: async () => {
      poll += 1;
      return { analyses: [{ revision: 'never' }] };
    },
  });
  let slept = 0;
  const result = await sonar.waitForCommit('proj', 'deadbeef', { timeoutMs: 30000, intervalMs: 15000, sleep: async () => { slept += 1; } });
  assert.equal(result, false);
  assert.equal(poll, 3);
  assert.equal(slept, 2);
});
test('waitForCommit survives a network error and keeps polling', async () => {
  let calls = 0;
  const sonar = createSonar({
    fetchJson: async () => {
      calls += 1;
      if (calls === 1) throw new Error('fetch failed');
      return { pullRequests: [{ key: '1', commit: { sha: 'abc' } }] };
    },
  });
  assert.equal(await sonar.waitForCommit('p', 'abc', { pullRequest: 1, sleep: async () => {} }), true);
  assert.equal(calls, 2);
});

test('analysedCommit reads a pull request commit from project_pull_requests/list', async () => {
  const urls = [];
  const sonar = createSonar({
    fetchJson: async (url) => {
      urls.push(url);
      return { pullRequests: [{ key: '2', commit: { sha: 'other' } }, { key: '1', commit: { sha: 'c25a07e' } }] };
    },
  });
  assert.equal(await sonar.analysedCommit('proj', { pullRequest: 1 }), 'c25a07e');
  assert.equal(await sonar.analysedCommit('proj', { pullRequest: 3 }), null);
  assert.ok(urls.every((u) => u.includes('/api/project_pull_requests/list?project=proj')));
});
