// Replays what a night ledger claims, against a clone of the target repository. For every merged kill it checks out
// the exact pull request commit and proves two things: with the new test the mutant dies, and without it the mutant lives.
import { existsSync, mkdtempSync, readFileSync, rmSync, rmdirSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sha256 } from '../ledger.mjs';
import { parseSurvivors, verifyKill } from './mutation.mjs';

function defaultGit(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

const failed = (detail) => ({ ok: false, detail });
const NIGHT_END_COUNTS = { merged: 'kill-merged', rejected: 'kill-rejected', needsPerson: 'kill-needs-person' };

export function nightChecks({ entries, repoDir, reportPath, testCommand, baseBranch = 'main', git = defaultGit, kill = verifyKill }) {
  const repo = resolve(repoDir);
  const reportText = readFileSync(reportPath, 'utf8');
  const jobs = new Map(parseSurvivors(JSON.parse(reportText)).map((job) => [job.key, job]));
  const main = `origin/${baseBranch}`;

  // Runs `use(dir)` in a throwaway checkout of `ref`, with the clone's node_modules linked in.
  async function inCheckout(ref, use) {
    const parent = mkdtempSync(join(tmpdir(), 'hindsight-replay-'));
    const dir = join(parent, 'checkout');
    const link = join(dir, 'node_modules');
    const added = git(['worktree', 'add', '--detach', dir, ref], repo);
    if (added.code !== 0) throw new Error(`cannot check out ${ref}: ${added.stderr.trim()}`);
    try {
      const modules = join(repo, 'node_modules');
      if (existsSync(modules)) symlinkSync(modules, link, 'junction');
      return await use(dir);
    } finally {
      // Unlink first, so removing the checkout can never reach into the real node_modules.
      if (existsSync(link)) unlinkDirectory(link);
      git(['worktree', 'remove', '--force', dir], repo);
      rmSync(parent, { recursive: true, force: true });
    }
  }

  async function replayMerged({ evidence }) {
    const job = jobs.get(evidence.key);
    if (!job) return failed(`${evidence.key} is not a survivor in the baseline report`);
    git(['fetch', 'origin', baseBranch, `refs/pull/${evidence.prNumber}/head`], repo);
    if (git(['cat-file', '-t', evidence.commitSha], repo).stdout.trim() !== 'commit') return failed(`commit ${evidence.commitSha} not found`);
    const landed = git(['log', main, '--fixed-strings', `--grep=${evidence.key} (#${evidence.prNumber})`, '--format=%H'], repo).stdout.trim();
    if (!landed) return failed(`PR #${evidence.prNumber} is not on ${main}`);
    const before = git(['merge-base', evidence.commitSha, main], repo).stdout.trim();
    const run = (dir) => kill({ repoDir: dir, file: job.file, job, testCommand, runs: 1 });

    const withTest = await inCheckout(evidence.commitSha, run);
    if (!withTest.ok) return failed(`${evidence.key}: ${withTest.reason}`);
    const withoutTest = await inCheckout(before, run);
    if (withoutTest.ok) return failed(`${evidence.key}: the mutant already died before this test was added`);
    if (withoutTest.reason !== 'mutant survived') return failed(`${evidence.key}: ${withoutTest.reason} without the new test`);
    return { ok: true, detail: `${evidence.key}: dies with PR #${evidence.prNumber}, survives without it` };
  }

  return {
    'night-start': ({ evidence }) => {
      const same = evidence.reportSha256 === sha256(reportText) && evidence.survivors === jobs.size;
      return { ok: same, detail: same ? `baseline report matches, ${jobs.size} survivors` : 'baseline report differs from the one the run used' };
    },
    'kill-merged': replayMerged,
    'kill-rejected': () => ({ ok: false, unchecked: true, detail: 'nothing was merged, nothing to replay' }),
    'kill-needs-person': () => ({ ok: false, unchecked: true, detail: 'nothing was merged, nothing to replay' }),
    'night-end': ({ evidence, seq }) => {
      const wrong = Object.entries(NIGHT_END_COUNTS)
        .filter(([field, kind]) => evidence[field] !== entries.filter((e) => e.seq < seq && e.kind === kind).length)
        .map(([field]) => field);
      if (wrong.length === 0) return { ok: true, detail: 'totals match the entries above' };
      return { ok: false, unchecked: true, detail: `totals cover only the last process of the run (${wrong.join(', ')} differ)` };
    },
  };
}

function unlinkDirectory(link) {
  if (process.platform === 'win32') rmdirSync(link);
  else rmSync(link);
}
