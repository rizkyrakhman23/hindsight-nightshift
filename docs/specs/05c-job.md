# Spec 05c: one mutant job as plain steps (create src/crew/job.mjs and test/crew/job.test.mjs only)

IMPORTANT: do NOT read the repository broadly. All the dependency shapes you need are written below. Write
`src/crew/job.mjs` FIRST (within your first few steps), then the test, then run `node --test test/crew/job.test.mjs`.
ESM `.mjs`, Node 22, no new dependencies, every outside effect comes from the `deps` argument.

## Dependency shapes (all injected, all already exist elsewhere)
- `deps.git`: `{ pruneWorktrees(), fetch(), addWorktree(branch, dir, base) , removeWorktree(dir), deleteBranch(branch,{remote}), diffStat(dir, base) -> {files, insertions, deletions}, addedText(dir, base) -> string, commitAll(dir, message) -> sha|null, push(dir, branch) -> {code}, findPullRequest(branch, ghRepo) -> {number,state,headSha}|null, openPullRequest({branch,title,body,ghRepo}) -> number|null, mergePullRequest({number,sha,ghRepo}) -> {code,stderr}, closePullRequest({number,comment,ghRepo}) }` (sync functions; `await` them anyway).
- `deps.tirion.run({ prompt, cwd, model, timeoutSec })` -> `{ ok, status, sessionId, modelSteps, toolCalls, inputTokens, outputTokens, error }` (async).
- `deps.sonar`: `waitForCommit(projectKey, sha, { pullRequest, timeoutMs })` -> boolean (async); `gate(projectKey, { pullRequest })` -> `{ status, conditions }` (async).
- `deps.mutation`: `guardTestDiff({ files, insertions, deletions, addedText }) -> { ok, reasons }`; `verifyKill({ repoDir, file, job, testCommand, runs }) -> { ok, mutantExitCode, mutantOutputSha256, baselineRuns, reason }` (async).
- A `job` object: `{ key, file, line, original, replacement, context, equivalentSuspect }`.
- `ctx`: `{ repoDir, ghRepo, projectKey, testCommand, baseBranch, model, jobTimeoutSec, sonarTimeoutMs, worktreeDir, branch }`.

## Exports of job.mjs
- `slugOf(key)`: lowercase, every run of non `[a-z0-9]` replaced by `-`, trimmed of `-`, cut to 60 chars.
- `buildMutantPrompt(job, testCommand)`: string stating that the tests currently pass although line `job.line` of `job.file` is changed
  from `job.original` to `job.replacement` (include `job.context`); write or extend a test under `test/` that FAILS when that change
  is applied and PASSES on the original code; do not touch anything outside `test/`; no `.skip`, `.only`, TODO, eslint-disable,
  istanbul/c8 ignore comments; run `testCommand.join(" ")`; print `JOB DONE`.
- Each step is `async (deps, ctx, job, prior) => result`, where `prior` is the object of earlier results (`{ prepare, fix, ... }`).
  Every result has `ok` (boolean) and on failure `reason` (string). A step whose needed earlier result is not ok returns
  `{ ok: false, reason: "skipped" }` without doing anything.
  - `prepareStep`: pruneWorktrees; removeWorktree(ctx.worktreeDir) and deleteBranch(ctx.branch,{remote:true}) ignoring errors;
    fetch(); addWorktree(ctx.branch, ctx.worktreeDir, `origin/${ctx.baseBranch}`). ok:false `worktree failed` if `code !== 0`.
  - `fixStep`: `tirion.run({ prompt, cwd: ctx.worktreeDir, model: ctx.model, timeoutSec: ctx.jobTimeoutSec })`; result
    `{ ok: r.ok, reason: r.ok ? undefined : "tirion " + (r.status ?? r.error), tirion: { sessionId, modelSteps, toolCalls, inputTokens, outputTokens } }`.
  - `checkStep`: `diffStat`, `addedText`, `guardTestDiff` (ok:false `guard: <reasons joined by "; ">`), then `verifyKill` with
    `repoDir: ctx.worktreeDir, file: job.file, job, testCommand: ctx.testCommand, runs: 3`; failure reason `replay: <reason>`.
    Success result includes `{ mutantExitCode, mutantOutputSha256, baselineRuns }`.
  - `publishStep`: `sha = commitAll(worktreeDir, "test: kill mutant " + job.key)`; null -> ok:false `no change`. Then `push`
    (`code !== 0` -> ok:false `push failed`). Then `findPullRequest(ctx.branch, ctx.ghRepo)`; reuse its number if found, else
    `openPullRequest({ branch, title: "test: kill mutant " + job.key, body, ghRepo })` (null -> ok:false `pr failed`).
    Result `{ ok, sha, number }`.
  - `gateStep`: `waitForCommit(projectKey, sha, { pullRequest: number, timeoutMs: ctx.sonarTimeoutMs })`; false -> `{ ok:false, verdict:"needs-person", reason:"gate timeout" }`;
    else `gate(...)`; status other than `OK` -> `{ ok:false, reason:"gate " + status, gateStatus }`; else `{ ok:true, gateStatus:"OK" }`.
  - `decideStep`: all of prepare, fix, check, publish, gate ok -> `mergePullRequest({ number, sha, ghRepo })`; `code !== 0` -> ok:false `merge failed`;
    else `{ ok:true, verdict:"merged" }`. Otherwise, if a PR number exists, `closePullRequest` with a comment containing the first failing reason
    and return `{ ok:false, verdict: gate.verdict ?? "rejected", reason }`. Always `removeWorktree(ctx.worktreeDir)` at the end, ignoring errors.
    An `equivalentSuspect` job whose check failed returns verdict `needs-person` instead of `rejected`.
- `STEP_ORDER = ["prepare","fix","check","publish","gate","decide"]` and `STEPS = { prepare: prepareStep, ... }`.
- `async runJobSteps(deps, ctx, job)`: runs the steps in order sequentially (a thrown error becomes `{ ok:false, reason:"exception: ..." }`),
  returns `{ results, verdict, reason }` where verdict/reason come from `decide`.

## Tests (fakes only, fast)
Happy path (merge called once with the exact sha), guard reject (touches `src/x.js`; PR closed with comment; no merge), replay fail,
gate not OK, gate timeout -> needs-person, tirion failure (no push call), `findPullRequest` returns existing -> `openPullRequest`
not called, equivalent-suspect failure -> needs-person, thrown error in `tirion.run` -> reason starts with `exception`.
Finish by printing `JOB DONE`.
