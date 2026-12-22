import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  slugOf,
  buildMutantPrompt,
  runJobSteps,
  STEPS,
  STEP_ORDER,
} from "../../src/crew/job.mjs";

after(() => console.log("JOB DONE"));

const JOB = { key: "src/x.js:10", file: "src/x.js", line: 10, original: "a", replacement: "b", context: "line 9-11", equivalentSuspect: false };
const CTX = {
  repoDir: ".",
  ghRepo: "o/r",
  projectKey: "proj",
  testCommand: ["npm", "test"],
  baseBranch: "main",
  model: "m",
  jobTimeoutSec: 60,
  sonarTimeoutMs: 1000,
  worktreeDir: ".wt",
  branch: "job-1",
};

function makeDeps(overrides = {}) {
  const calls = { push: [], openPR: [], merge: [], close: [], commitAll: [], removeWorktree: 0 };
  const git = {
    pruneWorktrees: async () => {},
    fetch: async () => {},
    addWorktree: async () => ({ code: 0 }),
    removeWorktree: async () => { calls.removeWorktree++; },
    deleteBranch: async () => {},
    diffStat: async () => ({ files: ["test/x.test.js"], insertions: 10, deletions: 0 }),
    addedText: async () => "added test code",
    commitAll: async (dir, message) => { calls.commitAll.push(message); return "sha123"; },
    push: async (dir, branch) => { calls.push.push(branch); return { code: 0 }; },
    findPullRequest: async () => null,
    openPullRequest: async (opts) => { calls.openPR.push(opts); return 42; },
    mergePullRequest: async (opts) => { calls.merge.push(opts); return { code: 0, stderr: "" }; },
    closePullRequest: async (opts) => { calls.close.push(opts); },
    ...(overrides.git ?? {}),
  };
  const tirion = {
    run: async () => ({ ok: true, status: "done", sessionId: "s1", modelSteps: 2, toolCalls: 3, inputTokens: 1, outputTokens: 2 }),
    ...(overrides.tirion ?? {}),
  };
  const sonar = {
    waitForCommit: async () => true,
    gate: async () => ({ status: "OK", conditions: [] }),
    ...(overrides.sonar ?? {}),
  };
  const mutation = {
    guardTestDiff: ({ files }) =>
      files.some((f) => !f.startsWith("test/"))
        ? { ok: false, reasons: ["touches files outside test/"], }
        : { ok: true, reasons: [] },
    verifyKill: async () => ({ ok: true, mutantExitCode: 1, mutantOutputSha256: "deadbeef", baselineRuns: 3, reason: undefined }),
    ...(overrides.mutation ?? {}),
  };
  return { deps: { git, tirion, sonar, mutation }, calls };
}

test("slugOf normalizes keys", () => {
  assert.equal(slugOf("Src/X__JS:10"), "src-x-js-10");
  assert.equal(slugOf("a".repeat(80)).length, 60);
  assert.equal(slugOf("--weird--"), "weird");
});

test("buildMutantPrompt states mutation and rules", () => {
  const p = buildMutantPrompt(JOB, ["npm", "test"], { testFile: "test/t.js", hint: "assert on toJSON()" });
  assert.match(p, /Line 10 of src\/x\.js/);
  assert.match(p, /end of `test\/t\.js`/);
  assert.match(p, /Do NOT edit src\/x\.js/);
  assert.match(p, /Hint for this project: assert on toJSON\(\)/);
  assert.match(p, /EQUIVALENT:/);
  assert.match(p, /`a` to `b`/);
  assert.match(p, /line 9-11/);
  assert.match(p, /npm test/);
  assert.match(p, /JOB DONE/);
});

test("STEP_ORDER and STEPS cover the pipeline", () => {
  assert.deepEqual(STEP_ORDER, ["prepare", "fix", "check", "publish", "gate", "decide"]);
  for (const name of STEP_ORDER) assert.equal(typeof STEPS[name], "function");
});

test("happy path merges the committed sha", async () => {
  const { deps, calls } = makeDeps();
  const out = await runJobSteps(deps, CTX, JOB);
  assert.equal(out.verdict, "merged");
  assert.equal(out.reason, undefined);
  assert.equal(calls.merge.length, 1);
  assert.equal(calls.merge[0].sha, "sha123");
  assert.equal(calls.merge[0].number, 42);
  assert.equal(calls.commitAll[0], "test: kill mutant src/x.js:10");
  for (const name of STEP_ORDER) assert.equal(out.results[name].ok, true, name);
});

test("guard reject closes the PR and does not merge", async () => {
  const { deps, calls } = makeDeps({
    git: {
      diffStat: async () => ({ files: ["src/x.js"], insertions: 5, deletions: 0 }),
      addedText: async () => "src change",
      findPullRequest: async () => ({ number: 7, state: "open", headSha: "sha123" }),
    },
  });
  const out = await runJobSteps(deps, CTX, JOB);
  assert.equal(out.results.check.ok, false);
  assert.match(out.results.check.reason, /^guard: /);
  assert.equal(calls.merge.length, 0);
  assert.equal(calls.close.length, 1);
  assert.match(calls.close[0].comment, /guard: /);
  assert.equal(out.verdict, "rejected");
});

test("replay fail rejects", async () => {
  const { deps, calls } = makeDeps({
    mutation: {
      guardTestDiff: () => ({ ok: true, reasons: [] }),
      verifyKill: async () => ({ ok: false, mutantExitCode: 0, mutantOutputSha256: "x", baselineRuns: 3, reason: "mutant survived" }),
    },
  });
  const out = await runJobSteps(deps, CTX, JOB);
  assert.match(out.results.check.reason, /^replay: mutant survived$/);
  assert.equal(calls.merge.length, 0);
  assert.equal(out.verdict, "rejected");
});

test("gate not OK rejects with gate status", async () => {
  const { deps, calls } = makeDeps({
    sonar: { waitForCommit: async () => true, gate: async () => ({ status: "ERROR", conditions: [] }) },
  });
  const out = await runJobSteps(deps, CTX, JOB);
  assert.equal(out.results.gate.ok, false);
  assert.equal(out.results.gate.reason, "gate ERROR");
  assert.equal(out.results.gate.gateStatus, "ERROR");
  assert.equal(calls.merge.length, 0);
  assert.equal(out.verdict, "rejected");
});

test("gate timeout -> needs-person", async () => {
  const { deps } = makeDeps({ sonar: { waitForCommit: async () => false, gate: async () => ({ status: "OK" }) } });
  const out = await runJobSteps(deps, CTX, JOB);
  assert.deepEqual(
    { ok: out.results.gate.ok, verdict: out.results.gate.verdict, reason: out.results.gate.reason },
    { ok: false, verdict: "needs-person", reason: "gate timeout" },
  );
  assert.equal(out.verdict, "needs-person");
});

test("tirion failure stops before push", async () => {
  const { deps, calls } = makeDeps({
    tirion: { run: async () => ({ ok: false, status: "timeout", error: null }) },
  });
  const out = await runJobSteps(deps, CTX, JOB);
  assert.equal(out.results.fix.ok, false);
  assert.equal(out.results.fix.reason, "tirion timeout");
  assert.deepEqual(out.results.fix.tirion, { sessionId: undefined, modelSteps: undefined, toolCalls: undefined, inputTokens: undefined, outputTokens: undefined });
  assert.equal(calls.push.length, 0);
  assert.equal(calls.merge.length, 0);
  assert.equal(out.results.publish.reason, "skipped");
  assert.equal(out.verdict, "rejected");
});

test("existing PR is reused, openPullRequest not called", async () => {
  const { deps, calls } = makeDeps({
    git: { findPullRequest: async () => ({ number: 99, state: "open", headSha: "sha123" }) },
  });
  const out = await runJobSteps(deps, CTX, JOB);
  assert.equal(calls.openPR.length, 0);
  assert.equal(out.results.publish.number, 99);
  assert.equal(calls.merge[0].number, 99);
  assert.equal(out.verdict, "merged");
});

test("equivalent-suspect check failure -> needs-person", async () => {
  const { deps } = makeDeps({
    mutation: {
      guardTestDiff: () => ({ ok: true, reasons: [] }),
      verifyKill: async () => ({ ok: false, mutantExitCode: 0, mutantOutputSha256: "x", baselineRuns: 3, reason: "survived" }),
    },
  });
  const out = await runJobSteps(deps, CTX, { ...JOB, equivalentSuspect: true });
  assert.equal(out.verdict, "needs-person");
  assert.equal(out.results.decide.ok, false);
});

test("thrown error in tirion.run becomes exception reason", async () => {
  const { deps, calls } = makeDeps({
    tirion: { run: async () => { throw new Error("boom"); } },
  });
  const out = await runJobSteps(deps, CTX, JOB);
  assert.equal(out.results.fix.ok, false);
  assert.match(out.results.fix.reason, /^exception: /);
  assert.equal(calls.push.length, 0);
});

test("a timed-out Tirion run still goes to the replay, diffed against origin/main", async () => {
  const bases = [];
  const { deps, calls } = makeDeps({
    tirion: { run: async () => ({ ok: false, status: "cancelled", sessionId: "s2" }) },
    git: { diffStat: async (dir, base) => { bases.push(base); return { files: ["test/x.test.js"], insertions: 8, deletions: 0 }; } },
  });
  const out = await runJobSteps(deps, CTX, JOB);
  assert.equal(out.verdict, "merged");
  assert.equal(out.results.fix.tirionStatus, "cancelled");
  assert.deepEqual(bases, [`origin/${CTX.baseBranch}`]);
  assert.equal(calls.merge.length, 1);
});

test("no test written means needs-person, not rejected, and nothing is pushed", async () => {
  const { deps, calls } = makeDeps({ git: { diffStat: async () => ({ files: [], insertions: 0, deletions: 0 }) } });
  const out = await runJobSteps(deps, CTX, JOB);
  assert.equal(out.verdict, "needs-person");
  assert.match(out.reason, /no test written/);
  assert.equal(calls.push.length, 0);
});

test("a closed PR from an earlier attempt is not reused; a new one is opened", async () => {
  const { deps, calls } = makeDeps({ git: { findPullRequest: async () => ({ number: 1, state: "closed", headSha: "x" }) } });
  const out = await runJobSteps(deps, CTX, JOB);
  assert.equal(out.verdict, "merged");
  assert.equal(calls.openPR.length, 1);
  assert.notEqual(calls.merge[0].number, 1);
});

test("a lint failure rejects the job before the replay and before any push", async () => {
  const { deps, calls } = makeDeps();
  let replayed = false;
  deps.exec = async () => ({ code: 1, stdout: "test/test.js\n  3:1  error  Strings must use singlequote  quotes", stderr: "" });
  const verify = deps.mutation.verifyKill;
  deps.mutation = { ...deps.mutation, verifyKill: async (o) => { replayed = true; return verify(o); } };
  const out = await runJobSteps(deps, { ...CTX, lintCommand: ["npx", "eslint", "test/test.js"] }, JOB);
  assert.equal(out.verdict, "rejected");
  assert.match(out.reason, /lint failed: .*singlequote/);
  assert.equal(replayed, false);
  assert.equal(calls.push.length, 0);
});

test("a passing lint lets the job continue to merge", async () => {
  const { deps, calls } = makeDeps();
  deps.exec = async () => ({ code: 0, stdout: "", stderr: "" });
  const out = await runJobSteps(deps, { ...CTX, lintCommand: ["npx", "eslint", "test/test.js"] }, JOB);
  assert.equal(out.verdict, "merged");
  assert.equal(calls.merge.length, 1);
});

test("a mutant the current tests already catch is rejected before Tirion runs", async () => {
  let tirionRuns = 0;
  const { deps, calls } = makeDeps({ tirion: { run: async () => { tirionRuns++; return { ok: true }; } }, mutation: { alreadyKilled: async ({ repoDir }) => repoDir === ".wt" } });
  const out = await runJobSteps(deps, CTX, JOB);
  assert.equal(out.verdict, "rejected");
  assert.equal(out.reason, "already killed on main");
  assert.equal(tirionRuns, 0);
  assert.equal(calls.push.length, 0);
});

test("a mutant that still survives goes on to Tirion", async () => {
  const { deps, calls } = makeDeps({ mutation: { alreadyKilled: async () => false } });
  const out = await runJobSteps(deps, CTX, JOB);
  assert.equal(out.verdict, "merged");
  assert.equal(calls.merge.length, 1);
});
