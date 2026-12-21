import { spawnSync } from 'node:child_process';

export function defaultRun(command, args, options = {}) {
  try {
    const result = spawnSync(command, args, { encoding: 'utf8', ...options });
    if (result.error) return { code: result.status ?? 1, stdout: '', stderr: String(result.error.message ?? result.error) };
    return { code: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  } catch (error) {
    return { code: 1, stdout: '', stderr: String(error?.message ?? error) };
  }
}

function isAllowedPath(file, prefixes) {
  return prefixes.some((prefix) => {
    if (typeof prefix !== 'string' || prefix.length === 0) return false;
    const normalized = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix;
    return file === normalized || file.startsWith(`${normalized}/`);
  });
}

export function guard(diff, { allowedPaths, maxFiles = 3, maxLines = 60 } = {}) {
  const files = Array.isArray(diff?.files) ? diff.files : [];
  const insertions = Number(diff?.insertions) || 0;
  const deletions = Number(diff?.deletions) || 0;
  const reasons = [];
  const outside = files.filter((file) => !isAllowedPath(file, allowedPaths ?? []));
  if (outside.length > 0) reasons.push(`files outside allowed paths: ${outside.join(', ')}`);
  if (files.length > maxFiles) reasons.push(`too many files changed: ${files.length} > ${maxFiles}`);
  if (insertions + deletions > maxLines) reasons.push(`too many changed lines: ${insertions + deletions} > ${maxLines}`);
  return { ok: reasons.length === 0, reasons };
}

export function createGitOps({ repoDir, run = defaultRun }) {
  const git = (args, options = {}) => run('git', args, { cwd: repoDir, ...options });
  const gh = (args, options = {}) => run('gh', args, { cwd: repoDir, ...options });

  function headSha() {
    return git(['rev-parse', 'HEAD']).stdout.trim();
  }

  function addWorktree(branch, dir, base = 'main') {
    return git(['worktree', 'add', '-b', branch, dir, base]);
  }

  function removeWorktree(dir) {
    return git(['worktree', 'remove', '--force', dir]);
  }

  function diffStat(dir, base = 'main') {
    const result = git(['diff', '--numstat', base], { cwd: dir });
    const files = [];
    let insertions = 0;
    let deletions = 0;
    for (const line of result.stdout.split('\n')) {
      const parts = line.split('\t');
      if (parts.length < 3) continue;
      files.push(parts[2]);
      const added = Number.parseInt(parts[0], 10);
      const removed = Number.parseInt(parts[1], 10);
      if (Number.isFinite(added)) insertions += added;
      if (Number.isFinite(removed)) deletions += removed;
    }
    return { files, insertions, deletions };
  }

  // With `base`, a clean tree that is already ahead of it returns HEAD: the agent committed its own work, or the
  // process died between the commit and saving the step result. Neither may be mistaken for "no change".
  function commitAll(dir, message, base) {
    git(['add', '-A'], { cwd: dir });
    const staged = git(['diff', '--cached', '--quiet'], { cwd: dir });
    if (staged.code === 0) {
      if (!base) return null;
      const ahead = git(['rev-list', '--count', `${base}..HEAD`], { cwd: dir });
      if (ahead.code !== 0 || !(Number.parseInt(ahead.stdout, 10) > 0)) return null;
      return git(['rev-parse', 'HEAD'], { cwd: dir }).stdout.trim() || null;
    }
    const committed = git(['commit', '-m', message], { cwd: dir });
    if (committed.code !== 0) return null;
    const sha = git(['rev-parse', 'HEAD'], { cwd: dir }).stdout.trim();
    return sha.length > 0 ? sha : null;
  }

  function push(dir, branch) {
    return git(['push', '-u', 'origin', branch], { cwd: dir });
  }

  function openPullRequest({ branch, title, body, ghRepo }) {
    const args = ['pr', 'create', '--head', branch, '--title', title, '--body', body];
    if (ghRepo) args.push('--repo', ghRepo);
    const result = gh(args);
    if (result.code !== 0) return null;
    const match = /\/pull\/(\d+)/.exec(result.stdout);
    return match ? Number(match[1]) : null;
  }

  function mergePullRequest({ number, sha, ghRepo }) {
    const args = ['pr', 'merge', String(number), '--squash', '--match-head-commit', sha];
    if (ghRepo) args.push('--repo', ghRepo);
    return gh(args);
  }

  function closePullRequest({ number, comment, ghRepo }) {
    const args = ['pr', 'close', String(number)];
    if (comment) args.push('--comment', comment);
    if (ghRepo) args.push('--repo', ghRepo);
    return gh(args);
  }

  function fetch(remote = 'origin') {
    return git(['fetch', remote]);
  }

  function addedText(dir, base = 'main') {
    const result = git(['diff', '-U0', base], { cwd: dir });
    const added = [];
    for (const line of result.stdout.split('\n')) {
      if (!line.startsWith('+') || line.startsWith('+++')) continue;
      added.push(line.slice(1));
    }
    return added.join('\n');
  }

  function findPullRequest(branch, ghRepo) {
    const args = ['pr', 'list', '--head', branch, '--state', 'all', '--json', 'number,state,headRefOid', '--limit', '1'];
    if (ghRepo) args.push('--repo', ghRepo);
    const result = gh(args);
    if (result.code !== 0) return null;
    try {
      const entries = JSON.parse(result.stdout);
      if (!Array.isArray(entries) || entries.length === 0) return null;
      const [first] = entries;
      return { number: first.number, state: String(first.state).toLowerCase(), headSha: first.headRefOid };
    } catch {
      return null;
    }
  }

  function deleteBranch(branch, { remote = false } = {}) {
    const deleted = git(['branch', '-D', branch]);
    if (!remote) return deleted;
    return git(['push', 'origin', '--delete', branch]);
  }

  function pruneWorktrees() {
    return git(['worktree', 'prune']);
  }

  return { headSha, addWorktree, removeWorktree, diffStat, commitAll, push, openPullRequest, mergePullRequest, closePullRequest, fetch, addedText, findPullRequest, deleteBranch, pruneWorktrees };
}