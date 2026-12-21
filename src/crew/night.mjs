import { runJobWorkflow } from "./jobflow.mjs";
import { slugOf } from "./job.mjs";
import { sha256 } from "../ledger.mjs";
import { join } from "node:path";
import { appendFileSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";

const MUTATOR_RANK = {
  BooleanLiteral: 0, ArithmeticOperator: 0, EqualityOperator: 1, MethodExpression: 1, LogicalOperator: 1,
  UnaryOperator: 1, AssignmentOperator: 1, ArrayDeclaration: 2, CallExpression: 2, ConditionalExpression: 3, BlockStatement: 3,
};

export function mutatorRank(mutator) {
  return MUTATOR_RANK[mutator] ?? 2;
}

export async function runNight(config, deps) {
  const text = readFileSync(config.reportPath, "utf8");
  const parsed = deps.mutation.parseSurvivors(JSON.parse(text));
  // Most killable first: value-level mutants before control-flow removals, suspected equivalents last.
  const jobs = [
    ...parsed.filter((j) => !j.equivalentSuspect),
    ...parsed.filter((j) => j.equivalentSuspect),
  ].map((job, index) => ({ job, index }))
    .sort((a, b) => (Boolean(a.job.equivalentSuspect) - Boolean(b.job.equivalentSuspect)) || (mutatorRank(a.job.mutator) - mutatorRank(b.job.mutator)) || (a.index - b.index))
    .map(({ job }) => job);

  if (!deps.ledger.entries().some((e) => e.kind === "night-start")) {
    deps.ledger.append({
      kind: "night-start",
      claim: "night run started",
      evidence: {
        survivors: jobs.length,
        suspects: parsed.filter((j) => j.equivalentSuspect).length,
        deadlineMs: config.deadlineMs,
        repo: config.ghRepo,
        reportSha256: sha256(text),
      },
    });
  }

  const resumed = jobs.filter((j) => deps.state.jobStatus(j.key) === "claimed");
  const fresh = jobs.filter((j) => deps.state.jobStatus(j.key) === undefined);
  const pending = [...resumed, ...fresh];

  const runDir = config.runDir;
  mkdirSync(runDir, { recursive: true });
  const savingsPath = join(runDir, "savings.jsonl");
  const heartbeatPath = join(runDir, "heartbeat.json");
  const maxAttempts = config.maxAttempts ?? 2;

  let done = 0;
  let merged = 0;
  let rejected = 0;
  let needsPerson = 0;
  let stoppedBecause = "no jobs left";

  for (const job of pending) {
    if (deps.now() >= config.deadlineMs) {
      stoppedBecause = "deadline";
      break;
    }
    if (done >= config.maxJobs) {
      stoppedBecause = "maxJobs";
      break;
    }

    const key = job.key;
    let attempt;
    if (deps.state.jobStatus(key) === "claimed") {
      attempt = (deps.state.all()[key]?.attempt ?? 1) + 1;
      deps.log(`resume key=${key} attempt=${attempt}`);
      if (attempt > maxAttempts) {
        deps.state.set(key, "needs-person", { reason: "attempts exhausted" });
        deps.ledger.append({
          kind: "kill-needs-person",
          claim: "attempts exhausted",
          evidence: { key },
        });
        needsPerson++;
        continue;
      }
      deps.state.set(key, "claimed", { attempt });
    } else {
      deps.state.claim(key);
      deps.state.set(key, "claimed", { attempt: 1 });
    }

    const slug = slugOf(key);
    const ctx = {
      ...config,
      worktreeDir: join(runDir, "worktrees", slug),
      branch: "hindsight/" + slug,
    };
    const jobDir = join(runDir, "jobs", slug);

    let out;
    try {
      out = await runJobWorkflow({ deps, ctx, job, jobDir });
    } catch (err) {
      out = { verdict: "rejected", reason: "exception: " + err.message, results: {} };
    }

    deps.state.set(key, out.verdict, {
      reason: out.reason,
      prNumber: out.results.publish?.number,
      commitSha: out.results.publish?.sha,
    });

    const kind = "kill-" + out.verdict;
    const alreadyLogged = deps.ledger
      .entries()
      .some((e) => e.kind === kind && e.evidence?.key === key);
    if (!alreadyLogged) {
      const evidence = {
        key,
        prNumber: out.results.publish?.number,
        commitSha: out.results.publish?.sha,
        mutantExitCode: out.results.check?.mutantExitCode,
        mutantOutputSha256: out.results.check?.mutantOutputSha256,
        baselineRuns: out.results.check?.baselineRuns,
        gateStatus: out.results.gate?.gateStatus,
        tirion: out.results.fix?.tirion,
      };
      for (const k of Object.keys(evidence)) {
        if (evidence[k] === undefined) delete evidence[k];
      }
      deps.ledger.append({
        kind,
        claim: out.verdict === "merged" ? `test kills mutant ${key}` : (out.reason ?? out.verdict),
        evidence,
      });
    }

    done++;
    if (out.verdict === "merged") merged++;
    else if (out.verdict === "rejected") rejected++;
    else if (out.verdict === "needs-person") needsPerson++;

    const at = new Date(deps.now()).toISOString();
    appendFileSync(
      savingsPath,
      JSON.stringify({ at, key, ...(out.results.fix?.tirion ?? {}) }) + "\n",
    );
    writeFileSync(
      heartbeatPath,
      JSON.stringify({ at, jobsDone: done, merged, rejected, needsPerson, current: null }),
    );
    deps.log(`[${at}] job-done key=${key} verdict=${out.verdict}`);
  }

  deps.ledger.append({
    kind: "night-end",
    claim: "night run ended",
    evidence: { jobsDone: done, merged, rejected, needsPerson, stoppedBecause },
  });
  return { jobs: done, merged, rejected, needsPerson, stoppedBecause };
}
