import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const RUN_TIMEOUT_MS = 120000;
const STRYKER_TIMEOUT_MS = 1800000;
const EQUIV_MUTATORS = new Set(['ConditionalExpression', 'EqualityOperator', 'BlockStatement']);
const EQUIV_KEYWORDS = ['quickselect', 'sort', 'partition', 'compare', 'heap', 'stack.push', 'splice'];
const FORBIDDEN_TEXT = ['.skip(', '.only(', 'describe.skip', 'it.skip', 'test.skip', 'todo', '// eslint-disable', 'istanbul ignore', 'c8 ignore', 'process.exit'];

function defaultRun(command, args, options = {}) {
  try {
    // A nested `node --test` inherits NODE_TEST_CONTEXT and then reports exit 0 even when tests fail.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const result = spawnSync(command, args, { encoding: 'utf8', cwd: options.cwd, env, timeout: options.timeoutMs ?? RUN_TIMEOUT_MS });
    const timedOut = result.error?.code === 'ETIMEDOUT' || (result.signal != null && result.status == null);
    if (result.error) return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: String(result.error.message ?? result.error), timedOut };
    return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '', timedOut };
  } catch (error) {
    return { code: 1, stdout: '', stderr: String(error?.message ?? error), timedOut: false };
  }
}

function defaultReadFile(target) {
  return readFile(target, 'utf8');
}

function defaultWriteFile(target, text) {
  return writeFile(target, text, 'utf8');
}

export function offsetOf(source, line, column) {
  const text = typeof source === 'string' ? source : String(source ?? '');
  let offset = 0;
  let currentLine = 1;
  while (currentLine < line && offset < text.length) {
    const newline = text.indexOf('\n', offset);
    if (newline === -1) break;
    offset = newline + 1;
    currentLine += 1;
  }
  return Math.min(offset + column - 1, text.length);
}

export function applyMutant(source, job) {
  const start = offsetOf(source, job.line, job.column);
  const end = offsetOf(source, job.endLine, job.endColumn);
  const span = source.slice(start, end);
  if (span !== job.original) {
    throw new Error(`mutant span mismatch at ${job.file ?? '?'}:${job.line}:${job.column}: expected ${JSON.stringify(job.original)}, found ${JSON.stringify(span)}`);
  }
  return source.slice(0, start) + job.replacement + source.slice(end);
}

function contextFor(source, startLine) {
  const lines = source.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  const first = Math.max(1, startLine - 3);
  const last = Math.min(lines.length, startLine + 3);
  const out = [];
  for (let n = first; n <= last; n += 1) {
    out.push(`${n === startLine ? '>' : ' '} ${n} | ${lines[n - 1]}`);
  }
  return out.join('\n');
}

export function classifyEquivalentSuspect(job) {
  if (job === null || typeof job !== 'object') return null;
  const original = typeof job.original === 'string' ? job.original : '';
  if (EQUIV_MUTATORS.has(job.mutator)) {
    // Only the mutated line counts: the 7-line context also holds neighbours that say nothing about this mutant.
    const marked = typeof job.context === 'string' ? job.context.split('\n').find((line) => line.startsWith('>')) : undefined;
    const haystack = marked ?? original;
    const word = EQUIV_KEYWORDS.find((keyword) => haystack.includes(keyword));
    if (word) return `likely equivalent: ${job.mutator} inside ${word} code`;
  }
  // An early-exit guard switched off (`if (x) return ...` -> `if (false) ...`) usually only costs speed:
  // the work it skipped is filtered again further on.
  const markedLine = typeof job.context === 'string' ? job.context.split('\n').find((line) => line.startsWith('>')) ?? '' : '';
  if (job.mutator === 'ConditionalExpression' && job.replacement === 'false' && /\bif\s*\(.*\)\s*(return|continue|break)\b/.test(markedLine)) {
    return 'likely equivalent: early-exit guard switched off';
  }
  if (job.replacement === '' && /^\s*(continue|break|return)\s*;\s*$/.test(original)) {
    return `likely equivalent: empty replacement for ${original.trim()}`;
  }
  return null;
}

export function parseSurvivors(report, { statuses = ['Survived'] } = {}) {
  const wanted = new Set(Array.isArray(statuses) ? statuses : ['Survived']);
  const files = report?.files ?? {};
  const jobs = [];
  for (const [file, entry] of Object.entries(files)) {
    const source = typeof entry?.source === 'string' ? entry.source : '';
    for (const mutant of Array.isArray(entry?.mutants) ? entry.mutants : []) {
      if (!mutant || !wanted.has(mutant.status)) continue;
      const start = mutant.location?.start ?? {};
      const end = mutant.location?.end ?? {};
      const job = {
        key: `${file}:${start.line}:${start.column}:${mutant.mutatorName}:${mutant.id}`,
        file,
        id: mutant.id,
        mutator: mutant.mutatorName,
        line: start.line,
        column: start.column,
        endLine: end.line,
        endColumn: end.column,
        original: source.slice(offsetOf(source, start.line, start.column), offsetOf(source, end.line, end.column)),
        replacement: mutant.replacement,
        context: contextFor(source, start.line),
      };
      job.equivalentSuspect = classifyEquivalentSuspect(job);
      jobs.push(job);
    }
  }
  jobs.sort((a, b) => {
    if (a.file !== b.file) return a.file < b.file ? -1 : 1;
    if (a.line !== b.line) return a.line - b.line;
    return a.column - b.column;
  });
  return jobs;
}

export function mutationScore(report) {
  let killed = 0;
  let timeout = 0;
  let survived = 0;
  let noCoverage = 0;
  for (const entry of Object.values(report?.files ?? {})) {
    for (const mutant of Array.isArray(entry?.mutants) ? entry.mutants : []) {
      if (mutant?.status === 'Killed') killed += 1;
      else if (mutant?.status === 'Timeout') timeout += 1;
      else if (mutant?.status === 'Survived') survived += 1;
      else if (mutant?.status === 'NoCoverage') noCoverage += 1;
    }
  }
  const total = killed + timeout + survived + noCoverage;
  const score = total === 0 ? 0 : Math.round(((killed + timeout) / total) * 10000) / 100;
  return { total, killed, timeout, survived, noCoverage, score };
}

function isTestPath(file, prefixes) {
  return prefixes.some((prefix) => {
    if (typeof prefix !== 'string' || prefix.length === 0) return false;
    const normalized = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
    return file === normalized || file.startsWith(`${normalized}/`);
  });
}

export function guardTestDiff({ files, insertions, deletions, addedText } = {}, { testPrefixes = ['test/'], maxFiles = 2, maxLines = 60 } = {}) {
  const reasons = [];
  const changed = Array.isArray(files) ? files : [];
  const added = Number(insertions) || 0;
  const removed = Number(deletions) || 0;
  const outside = changed.filter((file) => !isTestPath(file, testPrefixes));
  if (outside.length > 0) reasons.push(`files outside test prefixes: ${outside.join(', ')}`);
  if (changed.length > maxFiles) reasons.push(`too many files changed: ${changed.length} > ${maxFiles}`);
  if (added + removed > maxLines) reasons.push(`too many changed lines: ${added + removed} > ${maxLines}`);
  const text = typeof addedText === 'string' ? addedText : '';
  for (const forbidden of FORBIDDEN_TEXT) {
    if (text.includes(forbidden)) reasons.push(`forbidden pattern in added tests: ${forbidden}`);
  }
  return { ok: reasons.length === 0, reasons };
}

async function safeRun(runCommand, command, args, options) {
  try {
    const result = await runCommand(command, args, options);
    return {
      code: Number(result?.code ?? 1),
      stdout: typeof result?.stdout === 'string' ? result.stdout : '',
      stderr: typeof result?.stderr === 'string' ? result.stderr : '',
      timedOut: Boolean(result?.timedOut),
    };
  } catch (error) {
    return { code: 1, stdout: '', stderr: String(error?.message ?? error), timedOut: false };
  }
}

export async function verifyKill({ repoDir, file, job, testCommand, runs = 3, run, readFile: read, writeFile: write } = {}) {
  const runCommand = run ?? defaultRun;
  const readText = read ?? defaultReadFile;
  const writeText = write ?? defaultWriteFile;
  const [command, ...args] = Array.isArray(testCommand) ? testCommand : [String(testCommand)];
  const target = path.resolve(repoDir, file);
  const options = { cwd: repoDir, timeoutMs: RUN_TIMEOUT_MS };
  const original = await readText(target);

  let baselineRuns = 0;
  let baselinePassed = true;
  for (let i = 0; i < runs; i += 1) {
    const result = await safeRun(runCommand, command, args, options);
    baselineRuns += 1;
    if (result.code !== 0 || result.timedOut) baselinePassed = false;
  }
  if (!baselinePassed) {
    return { ok: false, baselinePassed: false, mutantFailed: false, baselineRuns, mutantExitCode: null, mutantOutputSha256: null, reason: 'baseline failed' };
  }

  const mutated = applyMutant(original, job);
  let mutantExitCode = null;
  let mutantOutputSha256 = null;
  let mutantFailed = false;
  let reason = null;
  try {
    await writeText(target, mutated);
    const result = await safeRun(runCommand, command, args, options);
    mutantExitCode = result.code;
    mutantOutputSha256 = createHash('sha256').update(result.stdout + result.stderr).digest('hex');
    if (result.timedOut) reason = 'mutant run timed out';
    else if (result.code !== 0) mutantFailed = true;
    else reason = 'mutant survived';
  } finally {
    await writeText(target, original);
    if ((await readText(target)) !== original) throw new Error(`failed to restore ${file} in ${repoDir}`);
  }
  return { ok: mutantFailed, baselinePassed: true, mutantFailed, baselineRuns, mutantExitCode, mutantOutputSha256, reason: mutantFailed ? null : reason };
}

export async function runStryker({ repoDir, configFile = 'stryker.conf.json', run } = {}) {
  const runCommand = run ?? defaultRun;
  const result = await safeRun(runCommand, 'npx', ['stryker', 'run', configFile], { cwd: repoDir, timeoutMs: STRYKER_TIMEOUT_MS });
  const reportPath = path.join(repoDir, 'mutation.json');
  const present = existsSync(reportPath);
  return { ok: result.code === 0 && present, reportPath: present ? reportPath : null };
}

// True when the tests on the current branch already catch the mutant, so no new test is needed.
export async function alreadyKilled({ repoDir, file, job, testCommand, run }) {
  const result = await verifyKill({ repoDir, file, job, testCommand, runs: 1, run });
  return result.ok === true;
}
