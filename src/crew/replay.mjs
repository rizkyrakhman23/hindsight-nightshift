// Replays what a night ledger claims, against a clone of the target repository. For every merged kill it checks out
// the exact pull request commit and proves two things: with the new test the mutant dies, and without it the mutant lives.
import { existsSync, mkdtempSync, readFileSync, rmSync, rmdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { sha256 } from '../ledger.mjs';
import { defaultRun } from './gitops.mjs';
import { parseSurvivors, verifyKill } from './mutation.mjs';

const failed = (detail) => ({ ok: false, detail });
const NIGHT_END_COUNTS = { merged: 'kill-merged', rejected: 'kill-rejected', needsPerson: 'kill-needs-person' };

export function nightChecks({ entries, repoDir, reportPath, testCommand, baseBranch = 'main', run = defaultRun, kill = verifyKill }) {
  const repo = resolve(repoDir);
  const git = (args) => run('git', args, { cwd: repo });
  const reportText = readFileSync(reportPath, 'utf8');
  const jobs = new Map(parseSurvivors(JSON.parse(reportText)).map((job) => [job.key, job]));
  const main = `origin/${baseBranch}`;

  // Runs `use(dir)` in a throwaway checkout of `ref`, with the clone's node_modules linked in.
  async function inCheckout(ref, use) {
    const parent = mkdtempSync(join(tmpdir(), 'hindsight-replay-'));
    const dir = join(parent, 'checkout');
    const link = join(dir, 'node_modules');
    // Byte-for-byte checkout: the mutant spans in the report use the line endings stored in the repository.
    const added = git(['-c', 'core.autocrlf=false', 'worktree', 'add', '--detach', dir, ref]);
    if (added.code !== 0) throw new Error(`cannot check out ${ref}: ${added.stderr.trim()}`);
    try {
      const modules = join(repo, 'node_modules');
      if (existsSync(modules)) symlinkSync(modules, link, 'junction');
      return await use(dir);
    } finally {
      // Unlink first, so removing the checkout can never reach into the real node_modules.
      if (existsSync(link)) unlinkDirectory(link);
      git(['worktree', 'remove', '--force', dir]);
      rmSync(parent, { recursive: true, force: true });
    }
  }

  async function replayMerged({ evidence }) {
    const job = jobs.get(evidence.key);
    if (!job) return failed(`${evidence.key} is not a survivor in the baseline report`);
    git(['fetch', 'origin', baseBranch, `refs/pull/${evidence.prNumber}/head`]);
    if (git(['cat-file', '-t', evidence.commitSha]).stdout.trim() !== 'commit') return failed(`commit ${evidence.commitSha} not found`);
    // A squash merge keeps the pull request number but may take its subject from the agent's own commit message.
    const landed = git(['log', main, '--format=%s']).stdout.split('\n').some((subject) => subject.endsWith(`(#${evidence.prNumber})`));
    if (!landed) return failed(`PR #${evidence.prNumber} is not on ${main}`);
    const before = git(['merge-base', evidence.commitSha, main]).stdout.trim();
    const replay = (dir) => kill({ repoDir: dir, file: job.file, job, testCommand, runs: 1 });

    const withTest = await inCheckout(evidence.commitSha, replay);
    if (!withTest.ok) return failed(`${evidence.key}: ${withTest.reason}`);
    const withoutTest = await inCheckout(before, replay);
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
