import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256 } from '../../src/ledger.mjs';
import { nightChecks } from '../../src/crew/replay.mjs';
import { verifyLedger } from '../../src/verify.mjs';

const LIB = 'export const isAdult = (age) => age >= 18;\n';
const KEY = 'lib.js:1:37:EqualityOperator:1';
const HEAD = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { isAdult } from './lib.js';\n";
const testFile = (...ages) => HEAD + ages.map(([age, want]) => `test('${age}', () => assert.equal(isAdult(${age}), ${want}));\n`).join('');

let root;
let clone;
let reportPath;
let reportText;
const commits = {};

before(() => {
  root = mkdtempSync(join(tmpdir(), 'replay-test-'));
  const origin = join(root, 'origin');
  clone = join(root, 'clone');
  mkdirSync(origin);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...args], { cwd: origin, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const commit = (message, content) => { writeFileSync(join(origin, 'lib.test.mjs'), content); git('add', '-A'); git('commit', '-q', '-m', message); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'main');
  writeFileSync(join(origin, 'lib.js'), LIB);
  writeFileSync(join(origin, 'package.json'), '{"type":"module"}\n');
  commit('base', testFile([30, true], [5, false]));
  // PR 1 checks the boundary; PR 2 adds a test that proves nothing; PR 3 is never merged.
  const pull = (number, content, land) => {
    git('checkout', '-q', '-b', `pr${number}`, 'main');
    commits[number] = commit('test', content);
    git('update-ref', `refs/pull/${number}/head`, 'HEAD');
    git('checkout', '-q', 'main');
    if (land) commit(number === 1 ? `test: check the age boundary (#${number})` : `test: kill mutant ${KEY} (#${number})`, content);
  };
  pull(2, testFile([30, true], [5, false], [40, true]), true);
  pull(1, testFile([30, true], [5, false], [18, true]), true);
  pull(3, testFile([18, true]), false);
  execFileSync('git', ['-c', 'core.autocrlf=false', 'clone', '-q', origin, clone], { stdio: 'ignore' });
  const column = LIB.indexOf('>=') + 1;
  assert.equal(KEY, `lib.js:1:${column}:EqualityOperator:1`);
  reportText = JSON.stringify({ files: { 'lib.js': { source: LIB, mutants: [{ id: '1', mutatorName: 'EqualityOperator', replacement: '>', status: 'Survived', location: { start: { line: 1, column }, end: { line: 1, column: column + 2 } } }] } } });
  reportPath = join(root, 'mutation.json');
  writeFileSync(reportPath, reportText);
});

after(() => rmSync(root, { recursive: true, force: true }));

const checks = (entries = []) => nightChecks({ entries, repoDir: clone, reportPath, testCommand: [process.execPath, '--test', 'lib.test.mjs'] });
const merged = (prNumber, commitSha = commits[prNumber], key = KEY) => ({ evidence: { key, prNumber, commitSha } });

test('a real kill is verified: the mutant dies with the PR and survives without it', async () => {
  const result = await checks()['kill-merged'](merged(1));
  assert.deepEqual(result, { ok: true, detail: `${KEY}: dies with PR #1, survives without it` });
});

test('a merged test that does not kill the mutant is exposed', async () => {
  const result = await checks()['kill-merged'](merged(2));
  assert.equal(result.ok, false);
  assert.match(result.detail, /mutant survived/);
});

test('claims about unmerged PRs, unknown commits and unknown mutants fail', async () => {
  const check = checks()['kill-merged'];
  assert.match((await check(merged(3))).detail, /not on origin\/main/);
  assert.match((await check(merged(1, 'f'.repeat(40)))).detail, /not found/);
  assert.match((await check(merged(1, commits[1], 'lib.js:9:9:X:9'))).detail, /not a survivor/);
});

test('a kill that was already there before the PR is not credited', async () => {
  const always = async () => ({ ok: true });
  const check = nightChecks({ entries: [], repoDir: clone, reportPath, testCommand: ['x'], kill: always })['kill-merged'];
  assert.match((await check(merged(1))).detail, /already died before/);
});

test('start and end entries are checked against the report and the ledger', async () => {
  const entries = [{ seq: 1, kind: 'kill-merged' }, { seq: 2, kind: 'kill-rejected' }];
  const table = checks(entries);
  const start = (evidence) => table['night-start']({ evidence }).ok;
  assert.equal(start({ reportSha256: sha256(reportText), survivors: 1 }), true);
  assert.equal(start({ reportSha256: sha256('other'), survivors: 1 }), false);
  const end = (evidence) => table['night-end']({ seq: 3, evidence });
  assert.equal(end({ merged: 1, rejected: 1, needsPerson: 0 }).ok, true);
  assert.equal(end({ merged: 0, rejected: 1, needsPerson: 0 }).unchecked, true);
  const { summary } = await verifyLedger([{ seq: 1, kind: 'kill-rejected' }, { seq: 2, kind: 'kill-needs-person' }], table);
  assert.equal(summary.unchecked, 2);
});
