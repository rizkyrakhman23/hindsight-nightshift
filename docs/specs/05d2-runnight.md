# Spec 05d2: the night loop (create src/crew/night.mjs ONLY, no test file in this job)

Be brief: write the file in your first 2 steps, do not read other files except what is named here, do not think long, then print `JOB DONE`.
Imports: `import { runJobWorkflow } from "./jobflow.mjs"; import { slugOf } from "./job.mjs"; import { sha256 } from "../ledger.mjs"; import { join } from "node:path"; import { appendFileSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";`

## `export async function runNight(config, deps)`
`config`: `{ repoDir, ghRepo, projectKey, reportPath, runDir, testCommand, baseBranch = "main", deadlineMs, maxJobs = Infinity, maxAttempts = 2, jobTimeoutSec = 1500, model, sonarTimeoutMs = 900000 }`.
`deps`: `{ tirion, sonar, git, mutation, state, ledger, now, log }` (`mutation` = namespace of src/crew/mutation.mjs: `parseSurvivors(report)`; `state` = NightState with `jobStatus(key)`, `claim(key)`, `set(key, status, extra)`; `ledger` = Ledger with `append({kind, claim, evidence})` and `entries()`).
1. `text = readFileSync(config.reportPath, "utf8")`; `jobs = deps.mutation.parseSurvivors(JSON.parse(text))`; order: jobs without `equivalentSuspect` first, then suspects (keep parse order within each).
2. If `ledger.entries()` has no `night-start`: append `{ kind: "night-start", claim: "night run started", evidence: { survivors: jobs.length, suspects: <count>, deadlineMs, repo: ghRepo, reportSha256: sha256(text) } }`.
3. Pending list: jobs whose `state.jobStatus(key)` is `"claimed"` first (these are resumes after a kill), then jobs with status `undefined`. Skip merged/rejected/needs-person.
4. Loop over pending while `deps.now() < deadlineMs` and `done < maxJobs`:
   - attempt: for a resumed job read `state.get(key)?.attempt ?? 1` plus 1 and log `resume key=<key> attempt=<n>`; if `attempt > maxAttempts` then `state.set(key,"needs-person",{reason:"attempts exhausted"})` and append ledger `kill-needs-person` (claim "attempts exhausted", evidence `{key}`), continue. For a new job: `state.claim(key)` then `state.set(key,"claimed",{attempt:1})`.
   - `slug = slugOf(key)`; `ctx = { ...config, worktreeDir: join(runDir,"worktrees",slug), branch: "hindsight/"+slug }`; `jobDir = join(runDir,"jobs",slug)`.
   - `out = await runJobWorkflow({ deps, ctx, job, jobDir })` inside try/catch; a throw gives `{ verdict:"rejected", reason:"exception: "+message, results:{} }`.
   - `state.set(key, out.verdict, { reason: out.reason, prNumber: out.results.publish?.number, commitSha: out.results.publish?.sha })`.
   - Ledger kind = `"kill-" + out.verdict`; skip the append if `ledger.entries()` already has an entry of that kind with `evidence.key === key`. claim = verdict merged ? `test kills mutant <key>` : (reason ?? verdict). evidence = `{ key, prNumber, commitSha, mutantExitCode: out.results.check?.mutantExitCode, mutantOutputSha256: out.results.check?.mutantOutputSha256, baselineRuns: out.results.check?.baselineRuns, gateStatus: out.results.gate?.gateStatus, tirion: out.results.fix?.tirion }` (undefined fields omitted).
   - Append a JSON line to `<runDir>/savings.jsonl`: `{ at, key, ...out.results.fix?.tirion }`; rewrite `<runDir>/heartbeat.json` with `{ at, jobsDone, merged, rejected, needsPerson, current: null }` (counts of this run). `mkdirSync(runDir,{recursive:true})` first.
   - `deps.log("[<ISO>] job-done key=<key> verdict=<verdict>")`.
5. End: append ledger `night-end` (claim "night run ended", evidence = the counts) and return `{ jobs: done, merged, rejected, needsPerson, stoppedBecause }` where stoppedBecause is `"deadline"` | `"maxJobs"` | `"no jobs left"`.
Use `new Date(deps.now()).toISOString()` for `at`.
