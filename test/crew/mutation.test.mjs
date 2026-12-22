import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  applyMutant,
  classifyEquivalentSuspect,
  guardTestDiff,
  mutationScore,
  offsetOf,
  parseSurvivors,
  runStryker,
  verifyKill,
} from '../../src/crew/mutation.mjs';

const LIB_SOURCE = 'export function isAdult(age) { return age >= 18; }\n';
const MUTATED_SOURCE = LIB_SOURCE.replace('>=', '>');
const SURVIVOR_COLUMN = LIB_SOURCE.indexOf('>=') + 1;

function makeReport() {
  return {
    schemaVersion: '1.0',
    files: {
      'lib.js': {
        language: 'javascript',
        source: LIB_SOURCE,
        mutants: [
          {
            id: 'mutant-1',
            mutatorName: 'EqualityOperator',
            replacement: '>',
            status: 'Survived',
            location: { start: { line: 1, column: SURVIVOR_COLUMN }, end: { line: 1, column: SURVIVOR_COLUMN + 2 } },
          },
          {
            id: 'mutant-2',
            mutatorName: 'StringLiteral',
            replacement: '"adult"',
            status: 'Killed',
            location: { start: { line: 1, column: 1 }, end: { line: 1, column: 6 } },
          },
        ],
      },
    },
  };
}

function survivorJob() {
  return parseSurvivors(makeReport())[0];
}

test('parseSurvivors returns only the survivor with original, context and key', () => {
  const jobs = parseSurvivors(makeReport());
  assert.equal(jobs.length, 1);
  const job = jobs[0];
  assert.equal(job.key, `lib.js:1:${SURVIVOR_COLUMN}:EqualityOperator:mutant-1`);
  assert.equal(job.file, 'lib.js');
  assert.equal(job.id, 'mutant-1');
  assert.equal(job.mutator, 'EqualityOperator');
  assert.equal(job.line, 1);
  assert.equal(job.column, SURVIVOR_COLUMN);
  assert.equal(job.endLine, 1);
  assert.equal(job.endColumn, SURVIVOR_COLUMN + 2);
  assert.equal(job.original, '>=');
  assert.equal(job.replacement, '>');
  assert.equal(job.context, `> 1 | ${LIB_SOURCE.trimEnd()}`);
  assert.equal(job.equivalentSuspect, null);
});

test('parseSurvivors honours the statuses filter and sorts by file, line, column', () => {
  const killed = parseSurvivors(makeReport(), { statuses: ['Killed'] });
  assert.equal(killed.length, 1);
  assert.equal(killed[0].id, 'mutant-2');

  const report = {
    schemaVersion: '1.0',
    files: {
      'b.js': {
        source: 'x\ny\n',
        mutants: [{ id: 'b1', mutatorName: 'M', replacement: '', status: 'Survived', location: { start: { line: 2, column: 1 }, end: { line: 2, column: 2 } } }],
      },
      'a.js': {
        source: 'x\ny\n',
        mutants: [
          { id: 'a2', mutatorName: 'M', replacement: '', status: 'Survived', location: { start: { line: 1, column: 5 }, end: { line: 1, column: 6 } } },
          { id: 'a1', mutatorName: 'M', replacement: '', status: 'Survived', location: { start: { line: 1, column: 2 }, end: { line: 1, column: 3 } } },
        ],
      },
    },
  };
  assert.deepEqual(parseSurvivors(report).map((job) => job.key), ['a.js:1:2:M:a1', 'a.js:1:5:M:a2', 'b.js:2:1:M:b1']);
});

test('offsetOf handles \n and \r\n line endings', () => {
  const crlf = 'one\r\ntwo\r\nthree\n';
  assert.equal(offsetOf(crlf, 1, 1), 0);
  assert.equal(crlf.slice(offsetOf(crlf, 2, 1), offsetOf(crlf, 2, 1) + 3), 'two');
  assert.equal(offsetOf(crlf, 3, 1), 10);
  assert.equal(crlf[offsetOf(crlf, 3, 1)], 't');
  const lf = 'a\nbb\ncc\n';
  assert.equal(offsetOf(lf, 3, 2), 6);
  assert.equal(lf[offsetOf(lf, 3, 2)], 'c');
});

test('applyMutant replaces the mutant span', () => {
  assert.equal(applyMutant(LIB_SOURCE, survivorJob()), MUTATED_SOURCE);
});

test('applyMutant throws when the span does not match the job', () => {
  const job = survivorJob();
  assert.throws(() => applyMutant(LIB_SOURCE.replace('>=', '=='), job), /span mismatch/);
});

test('classifyEquivalentSuspect flags sort-context mutators', () => {
  const reason = classifyEquivalentSuspect({
    mutator: 'EqualityOperator',
    original: 'a > b',
    replacement: 'a >= b',
    context: '1 | function partition(items) {\n> 2 |   return compare(a, b) > 0;\n3 | }',
  });
  assert.equal(typeof reason, 'string');
  assert.ok(reason.length > 0);
});

test('classifyEquivalentSuspect ignores unrelated mutators and code', () => {
  assert.equal(classifyEquivalentSuspect({ mutator: 'EqualityOperator', original: '>=', replacement: '>', context: `> 1 | ${LIB_SOURCE.trimEnd()}` }), null);
  assert.equal(classifyEquivalentSuspect({ mutator: 'StringLiteral', original: 'sort(items)', replacement: '"x"', context: '1 | sort(items);' }), null);
});

test('classifyEquivalentSuspect flags empty replacements of control-flow statements', () => {
  assert.equal(typeof classifyEquivalentSuspect({ mutator: 'BlockStatement', original: 'continue;', replacement: '', context: '1 | for (;;) { continue; }' }), 'string');
  assert.equal(typeof classifyEquivalentSuspect({ mutator: 'BlockStatement', original: 'break;', replacement: '', context: '1 | while (x) { break; }' }), 'string');
  assert.equal(typeof classifyEquivalentSuspect({ mutator: 'BlockStatement', original: 'return;', replacement: '', context: '1 | function f() { return; }' }), 'string');
  assert.equal(classifyEquivalentSuspect({ mutator: 'BlockStatement', original: 'continue; // why', replacement: '', context: '1 | continue; // why' }), null);
});

test('mutationScore counts statuses and rounds the score', () => {
  const report = {
    files: {
      'a.js': { mutants: [
        { status: 'Killed' }, { status: 'Killed' }, { status: 'Timeout' }, { status: 'Survived' }, { status: 'NoCoverage' }, { status: 'CompileError' }, { status: 'Ignored' },
      ] },
    },
  };
  assert.deepEqual(mutationScore(report), { total: 5, killed: 2, timeout: 1, survived: 1, noCoverage: 1, score: 60 });

  const rounded = { files: { 'a.js': { mutants: [{ status: 'Killed' }, { status: 'Killed' }, { status: 'Survived' }] } } };
  assert.equal(mutationScore(rounded).score, 66.67);
  assert.deepEqual(mutationScore({ files: {} }), { total: 0, killed: 0, timeout: 0, survived: 0, noCoverage: 0, score: 0 });
});

test('guardTestDiff accepts a small in-scope test diff', () => {
  const result = guardTestDiff({ files: ['test/adults.test.mjs', 'test/boundary.test.mjs'], insertions: 12, deletions: 1, addedText: "test('isAdult accepts 18', () => {\n  assert.equal(isAdult(18), true);\n});" });
  assert.deepEqual(result, { ok: true, reasons: [] });
});

test('guardTestDiff rejects files outside the test prefixes', () => {
  const result = guardTestDiff({ files: ['src/lib.js'], insertions: 1, deletions: 0, addedText: '' });
  assert.equal(result.ok, false);
  assert.equal(result.reasons.length, 1);
  assert.match(result.reasons[0], /outside test prefixes/);
});

test('guardTestDiff rejects too many files', () => {
  const result = guardTestDiff({ files: ['test/a.mjs', 'test/b.mjs', 'test/c.mjs'], insertions: 3, deletions: 0, addedText: '' });
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((reason) => /too many files/.test(reason)));
});

test('guardTestDiff rejects too many added or removed lines', () => {
  const result = guardTestDiff({ files: ['test/a.mjs'], insertions: 40, deletions: 25, addedText: '' });
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((reason) => /too many changed lines/.test(reason)));
});

test('guardTestDiff rejects every forbidden pattern in added text', () => {
  const forbidden = ['.skip(', '.only(', 'describe.skip', 'it.skip', 'test.skip', 'todo', '// eslint-disable', 'istanbul ignore', 'c8 ignore', 'process.exit'];
  for (const pattern of forbidden) {
    const result = guardTestDiff({ files: ['test/a.mjs'], insertions: 1, deletions: 0, addedText: `x ${pattern} y` });
    assert.equal(result.ok, false, pattern);
    assert.ok(result.reasons.some((reason) => reason.includes(pattern)), pattern);
  }
});

test('verifyKill kills the mutant and restores the original', async () => {
  const repoDir = mkdtempSync(path.join(tmpdir(), 'mutation-fake-'));
  try {
    const libPath = path.join(repoDir, 'lib.js');
    writeFileSync(libPath, LIB_SOURCE);
    const calls = [];
    const run = (command, args, options) => {
      calls.push({ command, args, options });
      const content = readFileSync(path.join(options.cwd, 'lib.js'), 'utf8');
      if (content.includes('age > 18')) return { code: 1, stdout: 'not ok 1 - boundary', stderr: '', timedOut: false };
      return { code: 0, stdout: 'ok', stderr: '', timedOut: false };
    };
    const result = await verifyKill({ repoDir, file: 'lib.js', job: survivorJob(), testCommand: ['node', '--test'], run });
    assert.equal(result.ok, true);
    assert.equal(result.baselinePassed, true);
    assert.equal(result.mutantFailed, true);
    assert.equal(result.baselineRuns, 3);
    assert.equal(result.mutantExitCode, 1);
    assert.equal(result.reason, null);
    assert.equal(result.mutantOutputSha256, createHash('sha256').update('not ok 1 - boundary').digest('hex'));
    assert.equal(readFileSync(libPath, 'utf8'), LIB_SOURCE);
    assert.equal(calls.length, 4);
    assert.equal(calls[0].command, 'node');
    assert.deepEqual(calls[0].args, ['--test']);
    assert.equal(calls[0].options.cwd, repoDir);
    assert.equal(calls[0].options.timeoutMs, 120000);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('verifyKill restores the original even when the runner throws', async () => {
  const repoDir = mkdtempSync(path.join(tmpdir(), 'mutation-throw-'));
  try {
    const libPath = path.join(repoDir, 'lib.js');
    writeFileSync(libPath, LIB_SOURCE);
    let call = 0;
    const run = () => {
      call += 1;
      if (call <= 3) return { code: 0, stdout: '', stderr: '', timedOut: false };
      throw new Error('runner exploded');
    };
    const result = await verifyKill({ repoDir, file: 'lib.js', job: survivorJob(), testCommand: ['node', '--test'], run });
    assert.equal(readFileSync(libPath, 'utf8'), LIB_SOURCE);
    assert.equal(result.baselinePassed, true);
    assert.equal(result.baselineRuns, 3);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('verifyKill reports baseline failures without touching the file', async () => {
  const repoDir = mkdtempSync(path.join(tmpdir(), 'mutation-baseline-'));
  try {
    const libPath = path.join(repoDir, 'lib.js');
    writeFileSync(libPath, LIB_SOURCE);
    const result = await verifyKill({ repoDir, file: 'lib.js', job: survivorJob(), testCommand: ['node', '--test'], run: () => ({ code: 1, stdout: '', stderr: 'fail', timedOut: false }) });
    assert.equal(result.ok, false);
    assert.equal(result.baselinePassed, false);
    assert.equal(result.baselineRuns, 3);
    assert.equal(result.reason, 'baseline failed');
    assert.equal(readFileSync(libPath, 'utf8'), LIB_SOURCE);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('verifyKill reports a survived mutant and a timed-out mutant run', async () => {
  const repoDir = mkdtempSync(path.join(tmpdir(), 'mutation-survived-'));
  try {
    const libPath = path.join(repoDir, 'lib.js');
    writeFileSync(libPath, LIB_SOURCE);
    const survived = await verifyKill({ repoDir, file: 'lib.js', job: survivorJob(), testCommand: ['node', '--test'], run: () => ({ code: 0, stdout: 'ok', stderr: '', timedOut: false }) });
    assert.equal(survived.ok, false);
    assert.equal(survived.mutantFailed, false);
    assert.equal(survived.reason, 'mutant survived');
    assert.equal(readFileSync(libPath, 'utf8'), LIB_SOURCE);

    let call = 0;
    const timedOut = await verifyKill({ repoDir, file: 'lib.js', job: survivorJob(), testCommand: ['node', '--test'], run: () => {
      call += 1;
      if (call <= 3) return { code: 0, stdout: '', stderr: '', timedOut: false };
      return { code: 1, stdout: '', stderr: '', timedOut: true };
    } });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.reason, 'mutant run timed out');
    assert.equal(readFileSync(libPath, 'utf8'), LIB_SOURCE);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('runStryker runs npx stryker run and finds the report', async () => {
  const repoDir = mkdtempSync(path.join(tmpdir(), 'mutation-stryker-'));
  try {
    writeFileSync(path.join(repoDir, 'mutation.json'), '{}');
    const calls = [];
    const run = (command, args, options) => {
      calls.push({ command, args, options });
      return { code: 0, stdout: '', stderr: '', timedOut: false };
    };
    const result = await runStryker({ repoDir, run });
    assert.equal(result.ok, true);
    assert.equal(result.reportPath, path.join(repoDir, 'mutation.json'));
    assert.equal(calls[0].command, 'npx');
    assert.deepEqual(calls[0].args, ['stryker', 'run', 'stryker.conf.json']);
    assert.equal(calls[0].options.cwd, repoDir);
    assert.equal(calls[0].options.timeoutMs, 1800000);

    const custom = await runStryker({ repoDir, configFile: 'custom.json', run });
    assert.deepEqual(calls[1].args, ['stryker', 'run', 'custom.json']);
    assert.equal(custom.ok, true);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('runStryker is not ok without a report or with a failing run', async () => {
  const repoDir = mkdtempSync(path.join(tmpdir(), 'mutation-stryker2-'));
  try {
    const missing = await runStryker({ repoDir, run: () => ({ code: 0, stdout: '', stderr: '', timedOut: false }) });
    assert.equal(missing.ok, false);
    assert.equal(missing.reportPath, null);
    writeFileSync(path.join(repoDir, 'mutation.json'), '{}');
    const failing = await runStryker({ repoDir, run: () => ({ code: 2, stdout: '', stderr: 'boom', timedOut: false }) });
    assert.equal(failing.ok, false);
    assert.equal(failing.reportPath, path.join(repoDir, 'mutation.json'));
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

function makeProject({ boundary = false } = {}) {
  const repoDir = mkdtempSync(path.join(tmpdir(), 'mutation-e2e-'));
  writeFileSync(path.join(repoDir, 'package.json'), '{"type":"module"}\n');
  writeFileSync(path.join(repoDir, 'lib.js'), LIB_SOURCE);
  writeFileSync(path.join(repoDir, 'adults.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { isAdult } from './lib.js';",
    '',
    "test('isAdult accepts 30 and rejects 5', () => {",
    '  assert.equal(isAdult(30), true);',
    '  assert.equal(isAdult(5), false);',
    '});',
    '',
  ].join('\n'));
  if (boundary) {
    writeFileSync(path.join(repoDir, 'boundary.test.mjs'), [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { isAdult } from './lib.js';",
      '',
      "test('isAdult accepts 18', () => {",
      '  assert.equal(isAdult(18), true);',
      '});',
      '',
    ].join('\n'));
  }
  return repoDir;
}

test('verifyKill sees the mutant killed end to end with node --test', async () => {
  const repoDir = makeProject({ boundary: true });
  try {
    const result = await verifyKill({ repoDir, file: 'lib.js', job: survivorJob(), testCommand: [process.execPath, '--test', 'boundary.test.mjs'] });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.baselinePassed, true);
    assert.equal(result.mutantFailed, true);
    assert.equal(result.baselineRuns, 3);
    assert.equal(result.reason, null);
    assert.match(result.mutantOutputSha256, /^[0-9a-f]{64}$/);
    assert.equal(readFileSync(path.join(repoDir, 'lib.js'), 'utf8'), LIB_SOURCE);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('verifyKill sees the mutant survive when no test checks 18', async () => {
  const repoDir = makeProject({ boundary: false });
  try {
    const result = await verifyKill({ repoDir, file: 'lib.js', job: survivorJob(), testCommand: [process.execPath, '--test', 'adults.test.mjs'] });
    assert.equal(result.ok, false);
    assert.equal(result.mutantFailed, false);
    assert.equal(result.reason, 'mutant survived');
    assert.equal(readFileSync(path.join(repoDir, 'lib.js'), 'utf8'), LIB_SOURCE);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('alreadyKilled is true only when the current tests fail on the mutant', async () => {
  const { alreadyKilled } = await import('../../src/crew/mutation.mjs');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'already-'));
  try {
    writeFileSync(join(dir, 'lib.js'), 'module.exports = (a) => a >= 18;\n');
    const job = { file: 'lib.js', line: 1, column: 27, endLine: 1, endColumn: 29, original: '>=', replacement: '>' };
    const check = (testBody) => {
      writeFileSync(join(dir, 'check.js'), `const f = require('./lib.js'); process.exit(${testBody} ? 0 : 1);\n`);
      return alreadyKilled({ repoDir: dir, file: 'lib.js', job, testCommand: [process.execPath, 'check.js'] });
    };
    assert.equal(await check('f(18) === true'), true);
    assert.equal(await check('f(30) === true'), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
