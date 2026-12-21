# Spec 05d: Omega workflow per job and the night loop (create src/crew/night.mjs and test/crew/night.test.mjs only)

IMPORTANT: read ONLY `src/crew/job.mjs` (exports `STEP_ORDER`, `STEPS`, `slugOf`; each step is `async (deps, ctx, job, prior) =>
{ ok, reason?, ... }`; `decide` returns `{ ok, verdict, reason }`), `src/chaos/scenarios/orders.mjs` (the Omega wiring pattern: `tool`,
`ToolRegistry`, `OmegaRuntime`, `ProviderRegistry`, `AgentWorkflowRunner`, `defineWorkflow`, `inputStep`, `toolStep`, `outputStep`,
`onEvent` with `workflow.checkpointed`, `runner.run(workflow, {input})` and `runner.resume(workflow, {input}, {checkpoint})`;
see how `src/chaos/child.mjs` calls run/resume if you need it) and `src/crew/state.mjs` (`NightState`: `jobStatus(key)`, `claim(key)`,
`set(key, status, extra)`, `get`/`counts`, statuses claimed|fixed|merged|rejected|needs-person) and `src/ledger.mjs` (`Ledger.append({kind, claim, evidence, at})`).
Write `night.mjs` in your first steps, then the test. ESM, Node 22, no new dependencies. Do not use a model provider: the workflow has no
agent step (a `ProviderRegistry` with no providers is fine if the runtime accepts it; otherwise register a trivial `scriptedModel` from
`@future-agi/omega-core/testing` exactly as orders.mjs does).

## `runJobWorkflow({ deps, ctx, job, jobDir })`
Builds and runs an Omega workflow `night-job` with one `toolStep` per name in `STEP_ORDER`, each backed by a `tool({ name, ... })` whose
`execute` does:
1. if `<jobDir>/results.json` already holds a result for this step name, return that stored result unchanged (this is what makes a resume
   safe: finished steps are never repeated; do NOT enable Omega's journal, pass `journal: false` like orders.mjs does);
2. else run `STEPS[name](deps, ctx, job, storedResults)`, store the result in `results.json` (atomic tmp+rename), return it.
Save the checkpoint to `<jobDir>/checkpoint.json` (atomic) on every `workflow.checkpointed` event. If `<jobDir>/checkpoint.json` exists use
`runner.resume(...)` with it, otherwise `runner.run(...)`. Step failures are results, not exceptions, so the workflow always completes.
Return `{ verdict, reason, results }` where verdict/reason come from the stored `decide` result (`"merged" | "rejected" | "needs-person"`;
use `"rejected"` with reason `workflow incomplete` if decide is missing).

## `runNight(config, deps)`
`config`: `{ repoDir, ghRepo, projectKey, reportPath, runDir, testCommand, baseBranch="main", deadlineMs, maxJobs=Infinity, maxAttempts=2,
jobTimeoutSec=1500, model, sonarTimeoutMs=900000 }`. `deps`: `{ tirion, sonar, git, mutation, state, ledger, now(), log(line), readReport(path)->object, writeFile, mkdir, readFile, exists }`
(defaults for the last five are the `node:fs` ones; `mutation` is the namespace of `src/crew/mutation.mjs`).
- Start: read report, `mutation.parseSurvivors`, order: non-suspects (by file, line) then suspects. Ledger entry `night-start` with
  `{ survivors, suspects, deadlineMs, repo: ghRepo, reportSha256 }` (use `sha256` from `src/ledger.mjs` on the report file text; skip when the
  start entry for this run already exists, i.e. when the ledger already has a `night-start`).
- Resume first: jobs whose state status is `claimed` (killed run) are executed before new ones; attempt = previous attempt + 1 (store it with
  `state.set(key, "claimed", { attempt })`); log `resume key=<key> attempt=<n>`; when attempt > maxAttempts: `needs-person`, reason `attempts exhausted`.
- Loop while `now() < deadlineMs` and done < maxJobs: skip keys whose status is merged|rejected|needs-person; `state.claim(key)`; `ctx` per job:
  `{ ...config, worktreeDir: <runDir>/worktrees/<slug>, branch: "hindsight/" + slug }`, `jobDir = <runDir>/jobs/<slug>`; run `runJobWorkflow`;
  set state status to the verdict (extra: `{ reason, prNumber, commitSha }`); append a ledger entry `kill-merged` | `kill-rejected` |
  `kill-needs-person` with `claim` ("test kills mutant <key>" or the reason) and `evidence` `{ key, prNumber, commitSha, mutantExitCode,
  mutantOutputSha256, baselineRuns, gateStatus, tirion: { sessionId, inputTokens, outputTokens } }` taken from the stored step results;
  append a line to `<runDir>/savings.jsonl` (`{ at, key, inputTokens, outputTokens, modelSteps, toolCalls, sessionId }`) and rewrite `<runDir>/heartbeat.json`
  (`{ at, jobsDone, merged, rejected, needsPerson, current }`). Make the ledger append for a key idempotent: do not append if an entry with that kind-family and
  `evidence.key` already exists (a job that finished but whose process died before state was saved must not double-log).
- A job-level throw is caught, logged, and recorded as rejected `exception: <message>`; the loop continues.
- End: ledger entry `night-end` with the counts; return `{ jobs, merged, rejected, needsPerson, stoppedBecause: "deadline"|"maxJobs"|"no jobs left" }`.
- Log lines via `deps.log`: `[<ISO>] <event> key=<key> ...`.

## Tests (fakes only; real NightState, Ledger and Omega runner in a temp dir; fast)
Fake `deps.git`, `tirion`, `sonar`, `mutation.verifyKill` (real `parseSurvivors`/`guardTestDiff`), hand-made Stryker report with 3 survivors (one suspect).
Cover: (1) three jobs merge, ledger has `night-start`, 3x `kill-merged`, `night-end`, and `verifyChain` ok; (2) a guard rejection records `kill-rejected` with
reason and closes the PR; (3) kill simulation: make `git.push` throw on its first call, rerun `runNight` with the same dirs: the job is resumed (log has a
`resume` line), `openPullRequest` was called at most once overall, `tirion.run` called once for that job (stored `fix` result reused), final merge once;
(4) merged jobs from state are skipped on a second `runNight`; (5) deadline in the past starts no job; (6) `maxAttempts` exhausted becomes needs-person;
(7) one throwing job does not stop the others. Run `node --test test/crew/night.test.mjs`. Finish by printing `JOB DONE`.
