# Spec 05a: extra git helpers (edit only src/crew/gitops.mjs and test/crew/gitops.test.mjs)

Read both files first and keep their style (ESM, injectable `run`, no shell). Add these functions to the object returned by
`createGitOps` (keep every existing one unchanged):

- `fetch(remote = "origin")`: `git fetch <remote>`; returns the run result.
- `addedText(dir, base = "main")`: runs `git diff -U0 <base>` in `dir` and returns only the added lines (lines starting with a
  single `+` but not `+++`), without the leading `+`, joined with `\n`. Returns "" when nothing changed.
- `findPullRequest(branch, ghRepo)`: runs `gh pr list --head <branch> --state all --json number,state,headRefOid --limit 1`
  (add `--repo <ghRepo>` when given); returns `{ number, state, headSha }` for the first entry, or `null` when the list is
  empty or gh fails (never throws). `state` is the lowercase of gh's `state` (`open`, `merged`, `closed`).
- `deleteBranch(branch, { remote = false } = {})`: `git branch -D <branch>`; when `remote` is true also
  `git push origin --delete <branch>`. Ignore failures (return the last run result).
- `pruneWorktrees()`: `git worktree prune`.

Tests use the same fake `run` style already used in `gitops.test.mjs` (record argv; no real processes except where the
existing real-repo test is). Test each new function, including `addedText` with a real temporary git repo (one added line,
one removed line, check only the added text is returned), and `findPullRequest` for empty list, gh failure and a merged entry.
Run `node --test test/crew/gitops.test.mjs`. Finish by printing `JOB DONE`.
