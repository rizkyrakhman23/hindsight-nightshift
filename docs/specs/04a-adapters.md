# Spec 04a: crew adapters (src/crew/sonar.mjs, src/crew/tirion.mjs, src/crew/gitops.mjs, src/crew/state.mjs)

Project rules: Node 22+, ESM `.mjs`, zero new dependencies, `node:test` tests in `test/crew/`, run with `node --test`.
Every adapter takes its side-effecting dependency as an injectable argument so tests need no network, no git remote and no
model. Do not edit files outside the ones named here. Small functions, no comments that restate code.

## src/crew/sonar.mjs (SonarQube Cloud public REST API, no token needed for public projects)
`createSonar({ baseUrl = "https://sonarcloud.io", fetchJson })` where `fetchJson(url)` returns parsed JSON
(default: global `fetch` + `.json()`, throwing on non-2xx). Returns:
- `listIssues(projectKey, { pullRequest, branch } = {})`: GET `/api/issues/search?componentKeys=<key>&resolved=false&ps=500`
  (+ `&pullRequest=<n>` or `&branch=<b>`). Returns `[{ key, rule, severity, type, file, line, message }]` where `file` is the
  component path after the first `:`.
- `gate(projectKey, { pullRequest, branch } = {})`: GET `/api/qualitygates/project_status?projectKey=<key>` (+ params).
  Returns `{ status, conditions: [{ metric, status, actual, threshold }] }`.
- `analysedCommit(projectKey, { pullRequest, branch })`: GET `/api/project_analyses/search?project=<key>` (+ `&pullRequest=`
  or `&branch=`) and return the `revision` of the newest analysis, or `null`.
- `waitForCommit(projectKey, sha, { pullRequest, branch, timeoutMs = 600000, intervalMs = 15000, sleep })`: poll
  `analysedCommit` until it equals `sha`; return `true`, or `false` on timeout. `sleep(ms)` is injectable.

## src/crew/tirion.mjs
`runTirion({ prompt, cwd, model, provider = "vllm", timeoutSec = 900, spawn })` runs
`tirion --prompt <prompt text> --build-provider-profile <provider> --build-base-model <model> --access workspace
--format result-json --timeout <timeoutSec>` with `cwd`, with `child_process.spawn` (injectable), collects stdout, parses the
LAST non-empty stdout line as JSON, and returns
`{ ok, status, sessionId, modelSteps, toolCalls, inputTokens, outputTokens, error, exitCode }` where `ok` is
`status === "completed"`. Missing or unparsable JSON gives `{ ok: false, error: "no result json", ... }`, never a throw.
Also export `buildPrompt({ issue, file, snippet, rules })` that returns a single string: the issue key, rule, message,
file and line, the code snippet, the instruction "Fix only this issue with the smallest possible change. Do not touch other
files. Do not edit tests unless the issue is in a test file. Run the project's tests. Print `JOB DONE` when finished.", and
the rules list.

## src/crew/gitops.mjs
`createGitOps({ repoDir, run })` where `run(cmd, args, opts)` returns `{ code, stdout, stderr }` (default: `spawnSync`
wrapper, never throws). Methods: `headSha()`, `addWorktree(branch, dir, base = "main")`, `removeWorktree(dir)`,
`diffStat(dir)` returning `{ files: [paths], insertions, deletions }` from `git diff --numstat base`,
`commitAll(dir, message)` returning the commit sha or `null` when there is nothing to commit,
`push(dir, branch)`, `openPullRequest({ branch, title, body, ghRepo })` through `gh pr create` returning the PR number,
`mergePullRequest({ number, sha, ghRepo })` through `gh pr merge <n> --squash --match-head-commit <sha>`,
`closePullRequest({ number, comment, ghRepo })`. All inputs are passed as separate argv entries, never through a shell string.
`guard({ files, insertions, deletions }, { allowedPaths, maxFiles = 3, maxLines = 60 })` returns
`{ ok, reasons: [] }`: fail when a file is outside `allowedPaths` (array of path prefixes), when more than `maxFiles` files
changed, or when insertions + deletions exceed `maxLines`.

## src/crew/state.mjs
`class NightState` over a JSON file (atomic write: write `<file>.tmp`, then rename). Methods: `load()`,
`jobStatus(key)` (`undefined | "claimed" | "fixed" | "merged" | "rejected" | "needs-person"`),
`claim(key)` (returns false if the key already has any status), `set(key, status, extra = {})`, `all()`, and
`counts()` returning a count per status. A job key is `<ruleKey>:<file>:<line>`. A torn or invalid file loads as empty
state plus a `recovered: true` flag instead of throwing.

## Tests (test/crew/*.test.mjs)
- sonar: fake `fetchJson` returns canned issue, gate and analysis payloads; check URL construction (including pullRequest),
  the mapping, and that `waitForCommit` returns true after two polls and false on timeout using a fake `sleep`.
- tirion: fake `spawn` emitting a canned result line; check parsing, the failed case, and that `buildPrompt` contains the
  issue key and the sentence "smallest possible change".
- gitops: use a real temporary git repo (`git init`, one commit on `main`), check `addWorktree`, `commitAll` returning a
  sha then `null`, `diffStat`, and `guard` accept and reject cases (outside path, too many files, too many lines).
  `push`, `openPullRequest` and `mergePullRequest` are tested only through an injected fake `run` that records argv.
- state: claim twice returns true then false; atomic write survives a leftover `.tmp`; invalid JSON loads as empty with
  `recovered`.

## Done when
`node --test` passes. Finish by printing `JOB DONE`.
