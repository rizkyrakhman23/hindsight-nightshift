import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createGitOps, guard } from '../../src/crew/gitops.mjs';

function realRun(command, args, options = {}) {
  const prefixed = command === 'git' ? ['-c', 'user.name=Crew Test', '-c', 'user.email=crew@example.invalid', ...args] : args;
  const result = spawnSync(command, prefixed, { encoding: 'utf8', ...options });
  return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function makeRepo() {
  const repoDir = mkdtempSync(path.join(tmpdir(), 'gitops-repo-'));
  const init = realRun('git', ['init', '-b', 'main'], { cwd: repoDir });
  assert.equal(init.code, 0, `git init failed: ${init.stderr}`);
  const commit = realRun('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoDir });
  assert.equal(commit.code, 0, `initial commit failed: ${commit.stderr}`);
  return repoDir;
}

test('headSha, addWorktree, commitAll, diffStat and removeWorktree against a real repo', () => {
  const repoDir = makeRepo();
  const workRoot = mkdtempSync(path.join(tmpdir(), 'gitops-wt-'));
  const worktreeDir = path.join(workRoot, 'fix-branch');
  try {
    const ops = createGitOps({ repoDir, run: realRun });
    assert.match(ops.headSha(), /^[0-9a-f]{40}$/i);

    const added = ops.addWorktree('crew/fix-1', worktreeDir, 'main');
    assert.equal(added.code, 0, added.stderr);
    assert.ok(existsSync(path.join(worktreeDir, '.git')));

    mkdirSync(path.join(worktreeDir, 'src'), { recursive: true });
    writeFileSync(path.join(worktreeDir, 'src', 'thing.mjs'), 'export const a = 1;\nexport const b = 2;\n');

    const sha = ops.commitAll(worktreeDir, 'fix thing');
    assert.match(sha, /^[0-9a-f]{40}$/i);
    assert.equal(ops.commitAll(worktreeDir, 'nothing to do'), null);
    // Already committed (by the agent, or before a crash): report that commit instead of "no change".
    assert.equal(ops.commitAll(worktreeDir, 'nothing to do', 'main'), sha);
    assert.equal(ops.commitAll(repoDir, 'nothing to do', 'main'), null);

    const stat = ops.diffStat(worktreeDir);
    assert.deepEqual(stat.files, ['src/thing.mjs']);
    assert.equal(stat.insertions, 2);
    assert.equal(stat.deletions, 0);

    const removed = ops.removeWorktree(worktreeDir);
    assert.equal(removed.code, 0, removed.stderr);
    assert.equal(existsSync(worktreeDir), false);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
    rmSync(workRoot, { recursive: true, force: true });
  }
});

test('push records argv without a shell', () => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    return { code: 0, stdout: '', stderr: '' };
  };
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  const result = ops.push('C:/repo/wt', 'crew/fix-1');
  assert.equal(result.code, 0);
  assert.deepEqual(calls, [{ command: 'git', args: ['push', '-u', 'origin', 'crew/fix-1'], options: { cwd: 'C:/repo/wt' } }]);
});

test('openPullRequest returns the PR number from the URL', () => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    return { code: 0, stdout: 'https://github.com/acme/repo/pull/42\n', stderr: '' };
  };
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  const number = ops.openPullRequest({ branch: 'crew/fix-1', title: 'Fix K1', body: 'Body text', ghRepo: 'acme/repo' });
  assert.equal(number, 42);
  assert.equal(calls[0].command, 'gh');
  assert.deepEqual(calls[0].args, ['pr', 'create', '--head', 'crew/fix-1', '--title', 'Fix K1', '--body', 'Body text', '--repo', 'acme/repo']);
  assert.equal(calls[0].options.cwd, 'C:/repo');
});

test('openPullRequest returns null when gh fails', () => {
  const run = () => ({ code: 1, stdout: '', stderr: 'no gh auth' });
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  assert.equal(ops.openPullRequest({ branch: 'b', title: 't', body: 'x', ghRepo: 'acme/repo' }), null);
});

test('mergePullRequest uses squash with the head sha', () => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    return { code: 0, stdout: '', stderr: '' };
  };
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  const result = ops.mergePullRequest({ number: 42, sha: 'abc123', ghRepo: 'acme/repo' });
  assert.equal(result.code, 0);
  assert.deepEqual(calls[0].args, ['pr', 'merge', '42', '--squash', '--match-head-commit', 'abc123', '--repo', 'acme/repo']);
});

test('closePullRequest passes the comment and repo', () => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    return { code: 0, stdout: '', stderr: '' };
  };
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  ops.closePullRequest({ number: 7, comment: 'superseded', ghRepo: 'acme/repo' });
  assert.deepEqual(calls[0].args, ['pr', 'close', '7', '--comment', 'superseded', '--repo', 'acme/repo']);
});

test('fetch runs git fetch with the remote', () => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    return { code: 0, stdout: '', stderr: '' };
  };
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  const result = ops.fetch();
  assert.equal(result.code, 0);
  assert.deepEqual(calls, [{ command: 'git', args: ['fetch', 'origin'], options: { cwd: 'C:/repo' } }]);
  ops.fetch('upstream');
  assert.deepEqual(calls[1].args, ['fetch', 'upstream']);
});

test('addedText returns only added lines against a real repo', () => {
  const repoDir = makeRepo();
  try {
    const ops = createGitOps({ repoDir, run: realRun });
    writeFileSync(path.join(repoDir, 'notes.txt'), 'alpha\nbeta\ngamma\n');
    assert.ok(ops.commitAll(repoDir, 'notes'));
    assert.equal(ops.addedText(repoDir), '');

    writeFileSync(path.join(repoDir, 'notes.txt'), 'alpha\ngamma\ndelta\n');
    assert.equal(ops.addedText(repoDir), 'delta');
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('findPullRequest returns the first entry with a lowercased state', () => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    return { code: 0, stdout: '[{"number":12,"state":"MERGED","headRefOid":"abc123"}]', stderr: '' };
  };
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  const pr = ops.findPullRequest('crew/fix-1', 'acme/repo');
  assert.deepEqual(pr, { number: 12, state: 'merged', headSha: 'abc123' });
  assert.equal(calls[0].command, 'gh');
  assert.deepEqual(calls[0].args, ['pr', 'list', '--head', 'crew/fix-1', '--state', 'all', '--json', 'number,state,headRefOid', '--limit', '1', '--repo', 'acme/repo']);
  assert.equal(calls[0].options.cwd, 'C:/repo');
});

test('findPullRequest omits --repo when no ghRepo is given', () => {
  const calls = [];
  const run = (command, args) => {
    calls.push({ command, args });
    return { code: 0, stdout: '[]', stderr: '' };
  };
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  assert.equal(ops.findPullRequest('crew/fix-1'), null);
  assert.deepEqual(calls[0].args, ['pr', 'list', '--head', 'crew/fix-1', '--state', 'all', '--json', 'number,state,headRefOid', '--limit', '1']);
});

test('findPullRequest returns null when gh fails', () => {
  const run = () => ({ code: 1, stdout: '', stderr: 'gh: not logged in' });
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  assert.equal(ops.findPullRequest('b', 'acme/repo'), null);
});

test('findPullRequest never throws on unexpected output', () => {
  const run = () => ({ code: 0, stdout: 'not json', stderr: '' });
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  assert.equal(ops.findPullRequest('b'), null);
});

test('deleteBranch removes the local branch', () => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    return { code: 0, stdout: '', stderr: '' };
  };
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  const result = ops.deleteBranch('crew/fix-1');
  assert.equal(result.code, 0);
  assert.deepEqual(calls, [{ command: 'git', args: ['branch', '-D', 'crew/fix-1'], options: { cwd: 'C:/repo' } }]);
});

test('deleteBranch also deletes the remote branch and returns the last result', () => {
  const calls = [];
  const run = (command, args) => {
    calls.push({ command, args });
    return { code: 0, stdout: '', stderr: '' };
  };
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  const result = ops.deleteBranch('crew/fix-1', { remote: true });
  assert.equal(result.code, 0);
  assert.deepEqual(calls.map((call) => call.args), [['branch', '-D', 'crew/fix-1'], ['push', 'origin', '--delete', 'crew/fix-1']]);
});

test('deleteBranch ignores failures', () => {
  const run = () => ({ code: 128, stdout: '', stderr: 'error: branch not found' });
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  const result = ops.deleteBranch('nope', { remote: true });
  assert.equal(result.code, 128);
});

test('pruneWorktrees runs git worktree prune', () => {
  const calls = [];
  const run = (command, args, options) => {
    calls.push({ command, args, options });
    return { code: 0, stdout: '', stderr: '' };
  };
  const ops = createGitOps({ repoDir: 'C:/repo', run });
  const result = ops.pruneWorktrees();
  assert.equal(result.code, 0);
  assert.deepEqual(calls, [{ command: 'git', args: ['worktree', 'prune'], options: { cwd: 'C:/repo' } }]);
});

test('guard accepts a small in-scope diff', () => {
  const result = guard({ files: ['src/crew/sonar.mjs', 'src/crew/state.mjs'], insertions: 10, deletions: 2 }, { allowedPaths: ['src/crew/'] });
  assert.deepEqual(result, { ok: true, reasons: [] });
});

test('guard rejects files outside allowed paths', () => {
  const result = guard({ files: ['src/crew/sonar.mjs', 'secrets.txt'], insertions: 1, deletions: 0 }, { allowedPaths: ['src/crew/'] });
  assert.equal(result.ok, false);
  assert.equal(result.reasons.length, 1);
  assert.match(result.reasons[0], /outside allowed paths/);
});

test('guard rejects too many files', () => {
  const result = guard({ files: ['src/a.mjs', 'src/b.mjs', 'src/c.mjs', 'src/d.mjs'], insertions: 4, deletions: 0 }, { allowedPaths: ['src/'] });
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((reason) => /too many files/.test(reason)));
});

test('guard rejects too many changed lines', () => {
  const result = guard({ files: ['src/a.mjs'], insertions: 40, deletions: 25 }, { allowedPaths: ['src/'], maxLines: 60 });
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((reason) => /too many changed lines/.test(reason)));
});

test('guard defaults are three files and sixty lines', () => {
  const result = guard({ files: ['src/a.mjs', 'src/b.mjs', 'src/c.mjs', 'src/d.mjs'], insertions: 35, deletions: 30 }, { allowedPaths: ['src/'] });
  assert.equal(result.ok, false);
  assert.equal(result.reasons.length, 2);
});