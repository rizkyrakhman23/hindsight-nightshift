/**
 * Spec 05c: one mutant job as plain steps.
 *
 * Every outside effect comes from the `deps` argument; each step is
 * `async (deps, ctx, job, prior) => result` where every result carries `ok`
 * (boolean) and, on failure, `reason` (string). A step whose needed earlier
 * result is not ok returns `{ ok: false, reason: "skipped" }` without doing
 * anything.
 */

export const STEP_ORDER = ["prepare", "fix", "check", "publish", "gate", "decide"];

/** Lowercase, runs of non [a-z0-9] -> "-", trimmed of "-", cut to 60 chars. */
export function slugOf(key) {
  return String(key ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
}

/**
 * Prompt for the mutant-killing test authoring step. States that the tests
 * currently pass although line `job.line` of `job.file` is changed from
 * `job.original` to `job.replacement`, includes `job.context`, and asks for a
 * test under `test/` that FAILS on the change and PASSES on the original code.
 */
export function buildMutantPrompt(job, testCommand, { testFile = "test/test.js", hint = "" } = {}) {
  const cmd = Array.isArray(testCommand) ? testCommand.join(" ") : String(testCommand ?? "");
  const context = job.context == null ? "" : `\nCode around it (the marked line is the mutated one):\n${job.context}\n`;
  return [
    `A mutation-testing tool found a gap in this project's tests. Line ${job.line} of ${job.file} can be changed`,
    `from \`${job.original}\` to \`${job.replacement}\` and every existing test still passes.`,
    context,
    `Task: append exactly ONE new \`test(...)\` block at the end of \`${testFile}\` that PASSES on the current code`,
    `and would FAIL if that change were made. Reuse the imports and helpers already in that file.`,
    hint ? `\nHint for this project: ${hint}\n` : ``,
    `Rules:`,
    `- Do NOT edit ${job.file} or any file outside \`test/\`, not even temporarily. A separate harness applies the mutation and checks your test.`,
    `- No \`.skip\`, \`.only\`, TODO, eslint-disable, istanbul or c8 ignore comments.`,
    `- Keep the test short (under 40 lines) and deterministic.`,
    `- If you are convinced that no input can tell the two versions apart (the change only affects speed), do not write a test:`,
    `  print \`EQUIVALENT: <one-line reason>\` and stop.`,
    `- Otherwise run \`${cmd}\` once at the end; it must pass. Then print \`JOB DONE\`.`,
  ].join("\n");
}

/** Every step whose needed earlier result must be ok. */
const REQUIRES = {
  prepare: [],
  fix: ["prepare"],
  check: ["fix"],
  publish: ["check"],
  gate: ["publish"],
  decide: ["prepare", "fix", "check", "publish", "gate"],
};

function skipped(prior, name) {
  const needed = REQUIRES[name] ?? [];
  const missing = needed.some((dep) => !(prior?.[dep]?.ok === true));
  return missing ? { ok: false, reason: "skipped" } : null;
}

export async function prepareStep(deps, ctx, job) {
  await deps.git.pruneWorktrees();
  try {
    await deps.git.removeWorktree(ctx.worktreeDir);
  } catch {
    // ignored
  }
  try {
    await deps.git.deleteBranch(ctx.branch, { remote: true });
  } catch {
    // ignored
  }
  await deps.git.fetch();
  const res = await deps.git.addWorktree(ctx.branch, ctx.worktreeDir, `origin/${ctx.baseBranch}`);
  if (!res || res.code !== 0) {
    return { ok: false, reason: "worktree failed" };
  }
  // An earlier test may already catch this change (often one written the same night for a neighbouring mutant).
  if (job && deps.mutation?.alreadyKilled && (await alreadyKilledOrUnknown(deps, ctx, job))) {
    return { ok: false, reason: "already killed on main" };
  }
  return { ok: true };
}

// A failed pre-check (for example a span that no longer matches) must not cost the job: the replay decides later.
async function alreadyKilledOrUnknown(deps, ctx, job) {
  try {
    return await deps.mutation.alreadyKilled({ repoDir: ctx.worktreeDir, file: job.file, job, testCommand: ctx.testCommand });
  } catch {
    return false;
  }
}

export async function fixStep(deps, ctx, job, prior) {
  const s = skipped(prior, "fix");
  if (s) return s;
  const prompt = buildMutantPrompt(job, ctx.testCommand, { testFile: ctx.testFile, hint: ctx.hint });
  const r = await deps.tirion.run({
    prompt,
    cwd: ctx.worktreeDir,
    model: ctx.model,
    timeoutSec: ctx.jobTimeoutSec,
  });
  // A run that timed out or stopped early can still have written a usable test: the check step replays it either way.
  const usable = Boolean(r.ok) || r.status === "cancelled" || r.status === "incomplete";
  return {
    ok: usable,
    reason: usable ? undefined : "tirion " + (r.status ?? r.error),
    tirionStatus: r.status ?? null,
    tirion: {
      sessionId: r.sessionId,
      modelSteps: r.modelSteps,
      toolCalls: r.toolCalls,
      inputTokens: r.inputTokens,
      outputTokens: r.outputTokens,
    },
  };
}

export async function checkStep(deps, ctx, job, prior) {
  const s = skipped(prior, "check");
  if (s) return s;
  const base = `origin/${ctx.baseBranch}`;
  const stat = await deps.git.diffStat(ctx.worktreeDir, base);
  const added = await deps.git.addedText(ctx.worktreeDir, base);
  if (!stat.files || stat.files.length === 0) {
    return { ok: false, noTest: true, reason: "no test written (Tirion judged the mutant equivalent or gave up)" };
  }
  const guard = deps.mutation.guardTestDiff({
    files: stat.files,
    insertions: stat.insertions,
    deletions: stat.deletions,
    addedText: added,
  });
  if (!guard.ok) {
    return { ok: false, reason: "guard: " + (guard.reasons ?? []).join("; ") };
  }
  // The target's own lint must pass too, or the crew would merge a test that turns the target's CI red.
  if (Array.isArray(ctx.lintCommand) && ctx.lintCommand.length > 0) {
    const [cmd, ...args] = ctx.lintCommand;
    const lint = await deps.exec(cmd, args, { cwd: ctx.worktreeDir });
    if (!lint || lint.code !== 0) {
      const detail = `${lint?.stdout ?? ""}${lint?.stderr ?? ""}`.trim().split("\n").slice(-3).join(" | ").slice(0, 300);
      return { ok: false, reason: "lint failed: " + detail };
    }
  }
  const kill = await deps.mutation.verifyKill({
    repoDir: ctx.worktreeDir,
    file: job.file,
    job,
    testCommand: ctx.testCommand,
    runs: 3,
  });
  if (!kill.ok) {
    return { ok: false, reason: "replay: " + (kill.reason ?? "unknown") };
  }
  return {
    ok: true,
    mutantExitCode: kill.mutantExitCode,
    mutantOutputSha256: kill.mutantOutputSha256,
    baselineRuns: kill.baselineRuns,
  };
}

export async function publishStep(deps, ctx, job, prior) {
  const s = skipped(prior, "publish");
  if (s) return s;
  const sha = await deps.git.commitAll(ctx.worktreeDir, "test: kill mutant " + job.key, `origin/${ctx.baseBranch}`);
  if (sha == null) {
    return { ok: false, reason: "no change" };
  }
  const pushed = await deps.git.push(ctx.worktreeDir, ctx.branch);
  if (!pushed || pushed.code !== 0) {
    return { ok: false, reason: "push failed" };
  }
  let number = null;
  const found = await deps.git.findPullRequest(ctx.branch, ctx.ghRepo);
  // Reuse only a PR that is still open for this branch: a closed or merged one from an earlier attempt cannot be merged again.
  if (found && found.number != null && found.state === "open") {
    number = found.number;
  } else {
    const body = "Automated test to kill mutant `" + job.key + "`.";
    number = await deps.git.openPullRequest({
      branch: ctx.branch,
      title: "test: kill mutant " + job.key,
      body,
      ghRepo: ctx.ghRepo,
    });
    if (number == null) {
      return { ok: false, reason: "pr failed" };
    }
  }
  return { ok: true, sha, number };
}

export async function gateStep(deps, ctx, job, prior) {
  const s = skipped(prior, "gate");
  if (s) return s;
  const { sha, number } = prior.publish;
  const ready = await deps.sonar.waitForCommit(ctx.projectKey, sha, {
    pullRequest: number,
    timeoutMs: ctx.sonarTimeoutMs,
  });
  if (!ready) {
    return { ok: false, verdict: "needs-person", reason: "gate timeout" };
  }
  const gate = await deps.sonar.gate(ctx.projectKey, { pullRequest: number });
  const status = gate?.status;
  if (status !== "OK") {
    return { ok: false, reason: "gate " + status, gateStatus: status };
  }
  return { ok: true, gateStatus: "OK" };
}

export async function decideStep(deps, ctx, job, prior) {
  try {
    return await decideInner(deps, ctx, job, prior);
  } finally {
    try {
      await deps.git.removeWorktree(ctx.worktreeDir);
    } catch {
      // ignored
    }
  }
}

/** PR number from the publish result, else an existing PR on the branch (ignoring errors). */
async function resolvePrNumber(deps, ctx, prior) {
  if (prior.publish?.number != null) return prior.publish.number;
  try {
    const found = await deps.git.findPullRequest(ctx.branch, ctx.ghRepo);
    return found?.state === "open" ? found.number : null;
  } catch {
    return null;
  }
}

async function decideInner(deps, ctx, job, prior) {
  const results = STEP_ORDER.filter((n) => n !== "decide").map((n) => prior[n]);
  const allOk = results.every((r) => r?.ok === true);
  const firstFailure = results.find((r) => !r?.ok);
  const prNumber = await resolvePrNumber(deps, ctx, prior);

  if (allOk) {
    const { sha, number } = prior.publish;
    const res = await deps.git.mergePullRequest({ number, sha, ghRepo: ctx.ghRepo });
    if (!res || res.code !== 0) {
      return { ok: false, verdict: "needs-person", reason: "merge failed" };
    }
    return { ok: true, verdict: "merged" };
  }

  const reason = firstFailure?.reason ?? "unknown";
  if (prNumber != null) {
    await deps.git.closePullRequest({ number: prNumber, comment: reason, ghRepo: ctx.ghRepo });
  }
  const check = prior.check;
  const verdict =
    check?.noTest || (job.equivalentSuspect && check && check.ok === false)
      ? "needs-person"
      : prior.gate?.verdict ?? "rejected";
  return { ok: false, verdict, reason };
}

export const STEPS = {
  prepare: prepareStep,
  fix: fixStep,
  check: checkStep,
  publish: publishStep,
  gate: gateStep,
  decide: decideStep,
};

/**
 * Runs the steps in order sequentially. A thrown error becomes
 * `{ ok: false, reason: "exception: ..." }`. Returns
 * `{ results, verdict, reason }` where verdict/reason come from `decide`.
 */
export async function runJobSteps(deps, ctx, job) {
  const results = {};
  for (const name of STEP_ORDER) {
    try {
      results[name] = await STEPS[name](deps, ctx, job, results);
    } catch (err) {
      results[name] = { ok: false, reason: "exception: " + (err?.message ?? String(err)) };
    }
  }
  const decide = results.decide ?? {};
  return {
    results,
    verdict: decide.verdict ?? (decide.ok === true ? "merged" : "rejected"),
    reason: decide.reason,
  };
}