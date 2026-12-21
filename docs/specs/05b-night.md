# Spec 05b: the night crew (src/crew/night.mjs and src/crew/night-main.mjs, tests in test/crew/night.test.mjs)

Project rules: Node 22+, ESM `.mjs`, no new dependencies besides the installed `@future-agi/omega-core`. All outside effects go
through injected dependencies so tests run with fakes in seconds. Read first: `src/crew/*.mjs` (adapters you will call),
`src/ledger.mjs`, `src/verify.mjs`, `src/chaos/scenarios/orders.mjs` and `docs/reference/omega-recipe-39.mjs` (how this project
builds and checkpoints an Omega workflow). Do not edit files other than the three above.

## What the crew does
Target repo (a clone, `repoDir`) has Stryker survivors in a report. Each survivor is one job. One job = an Omega workflow that
asks Tirion to write a test that kills the mutant, proves the claim by replaying it, opens a pull request, waits for the
SonarQube Cloud gate on that exact commit, and merges only if everything passed. Anything else is closed and recorded honestly.

## Per-job Omega workflow (`buildJobWorkflow`)
Use `defineWorkflow` with `toolStep` nodes in this order, build the runner exactly like orders.mjs does but with
`journal: false` (the sweep proved the Omega journal halts runs instead of resuming them; do not enable it), save the
checkpoint to `<jobDir>/checkpoint.json` on every `workflow.checkpointed` event (atomic: write tmp then rename). Every node
calls an injected dependency and returns a small JSON object; failure of a node returns `{ ok:false, reason }` and later
nodes skip themselves (they return `{ ok:false, reason:"skipped" }`) so the workflow always completes with a verdict.
1. `prepare`: `git.pruneWorktrees()`, remove a stale worktree dir and local+remote branch `hindsight/<jobSlug>` if present,
   `git.fetch()`, `git.addWorktree(branch, worktreeDir, "origin/main")`.
2. `fix`: `tirion.run({ prompt, cwd: worktreeDir })`. The prompt (build it in a function `buildMutantPrompt(job, testCommand)`)
   states: the tests currently pass although line L of FILE is changed from ORIGINAL to REPLACEMENT (include `job.context`);
   write or extend a test under `test/` that FAILS when that change is applied and PASSES on the original; do not touch
   anything outside `test/`; no `.skip`, `.only`, TODO, or lint/coverage ignore comments; run the tests; print `JOB DONE`.
   Record token usage from the result.
3. `check`: `git.diffStat`, `git.addedText`, then `mutation.guardTestDiff(...)`; if it passes run
   `mutation.verifyKill({ repoDir: worktreeDir, file: job.file, job, testCommand, runs: 3 })`. Verdict ok only if both pass.
4. `publish`: `git.commitAll(worktreeDir, "test: kill mutant <key>")` (returns the sha or null; null = nothing changed = fail),
   `git.push`, then open the pull request. Make it idempotent: first call `git.findPullRequest(branch, ghRepo)`; if one exists
   reuse its number and do not open another.
5. `gate`: `sonar.waitForCommit(projectKey, sha, { pullRequest: number })`, then `sonar.gate(projectKey, { pullRequest: number })`.
   Gate ok only when the status is `OK`. If the wait times out, the verdict is `needs-person` (not a merge).
6. `decide`: when all previous nodes are ok call `git.mergePullRequest({ number, sha, ghRepo })` (exact head sha match).
   Otherwise `git.closePullRequest` with a comment that names the reason. Then remove the worktree.
Each job ends with exactly one ledger entry (see Ledger) and a state status: `merged`, `rejected` (a guard, kill-check, Tirion
or gate failure, with `reason`), or `needs-person` (equivalent-suspect that was not killed, gate timeout, or two failed attempts).

## runNight
`async function runNight(config, deps)`:
- `config`: `{ repoDir, ghRepo, projectKey, reportPath, runDir, testCommand, baseBranch="main", deadlineMs (absolute epoch ms; do
  not start a new job after it), maxJobs=Infinity, maxAttempts=2, jobTimeoutSec=1500, model, sonarTimeoutMs=900000 }`.
- `deps`: `{ tirion:{run}, sonar, git (createGitOps result), mutation (module namespace), state (NightState), ledger (Ledger),
  now(), sleep(ms), log(line), readReport(path), writeFile, mkdir }`; all injectable, defaults wired in `night-main.mjs`.
- Startup: read the report, `mutation.parseSurvivors`, order jobs: non-suspects first by file then line, then suspects.
  Jobs whose state status is `merged`, `rejected` or `needs-person` are skipped. Jobs left in `claimed` (the process was killed)
  are resumed FIRST: if `<jobDir>/checkpoint.json` exists use `runner.resume` from it, else rerun the workflow; increment
  `attempt`; after `maxAttempts` mark `needs-person` with reason `attempts exhausted`. Log `resume key=... attempt=N`.
- Loop: while `now() < deadlineMs` and jobs done < `maxJobs`: claim the next job (`state.claim(key)`; set `attempt`), run its
  workflow, write the verdict. After each job write `<runDir>/heartbeat.json` with `{ at, jobsDone, merged, rejected,
  needsPerson, current }` and append a savings line to `<runDir>/savings.jsonl`
  (`{ at, key, inputTokens, outputTokens, modelSteps, toolCalls, sessionId }`).
- Never crash on one job: catch, log, mark rejected with `reason: "exception: ..."`, continue.
- Return `{ jobs: n, merged, rejected, needsPerson, stoppedBecause: "deadline"|"maxJobs"|"no jobs left" }`.
- Every log line is `[<ISO time>] <event> key=<key> ...` via `deps.log` (the main script also appends to `<runDir>/night.log`).

## Ledger entries (use `ledger.append({ kind, claim, evidence, at })`)
- On start of the run: kind `night-start`, evidence `{ report sha256, survivors, deadline, repo, ghRepo, node, tirion model }`.
- Per job: kind `kill-merged` or `kill-rejected` or `kill-needs-person`; `claim` is one sentence
  (`"test <path> kills mutant <key>"` or the rejection reason); `evidence` has `{ key, prNumber, commitSha, mutantExitCode,
  mutantOutputSha256, baselineRuns, gateStatus, tirion: { sessionId, inputTokens, outputTokens } }`. Read `src/verify.mjs`
  and, where its `builtinChecks` understand a `commit` or `file-hash` evidence shape, use that shape for the commit sha.
- On end: kind `night-end` with the returned counts.

## night-main.mjs
Entry script: `node src/crew/night-main.mjs --repo <dir> --gh-repo <owner/name> --project-key <key> --report <file>
--run-dir <dir> --hours <n> [--max-jobs n] [--model m]`. Wires real deps (`createGitOps`, `createSonar`, `runTirion` wrapped as
`tirion.run`, `NightState(<runDir>/state.json)`, `Ledger(<runDir>/ledger.jsonl)`), appends every log line to
`<runDir>/night.log` and prints it, computes `deadlineMs = now + hours*3600000`, runs `runNight`, exits 0 on a normal end.
Default `testCommand` is `["node","--test","test/test.js"]` overridable by `--test-command "<cmd args>"`. Only the main file
touches the real world; keep it short and free of logic that is not wiring.

## Tests (`test/crew/night.test.mjs`, fakes only, fast)
Build fakes for git (records calls; `findPullRequest` returns null first), tirion, sonar (gate OK), mutation (real `guardTestDiff`
and `parseSurvivors`; fake `verifyKill`), a real `NightState` and `Ledger` in a temp dir, and a tiny hand-made Stryker report with
3 survivors (one a suspect). Cover: (1) happy path merges with the exact sha and writes a `kill-merged` ledger entry; (2) guard
rejection (diff touches `src/`) closes the PR path and records `kill-rejected` with the reason; (3) gate failure closes; (4) gate
timeout is `needs-person`; (5) Tirion failure is rejected without opening a PR; (6) restart safety: make the fake `git.push` throw
once on the first run (simulating a kill after the commit), start `runNight` again with the same state and run dir, assert no second
PR is opened (findPullRequest returns the existing one) and the job still merges once, and that the log has a `resume` line;
(7) a job already `merged` in state is skipped; (8) deadline stops new jobs; (9) ledger passes `verifyChain` after a run; (10) one
exception in a dep does not stop the other jobs.
Run `node --test test/crew/night.test.mjs`. Finish by printing `JOB DONE`.
