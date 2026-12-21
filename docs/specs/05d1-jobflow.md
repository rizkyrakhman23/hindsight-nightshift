# Spec 05d1: Omega workflow for one job (create src/crew/jobflow.mjs and test/crew/jobflow.test.mjs only)

Do NOT explore. Everything you need is here. Write `src/crew/jobflow.mjs` in your first 3 steps, then the test, then run
`node --test test/crew/jobflow.test.mjs`. ESM, Node 22. Imports available: `import { STEP_ORDER, STEPS } from "./job.mjs"` (each
`STEPS[name]` is `async (deps, ctx, job, prior) => result`, a plain object with `ok`), and from `@future-agi/omega-core`:
`AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, defineWorkflow, inputStep, toolStep, outputStep, tool`.

## Known-good Omega wiring (copied from this repo's working scenario)
```js
const t = tool({ name: "prepare", description: "...", inputSchema: { key: "string" }, execute: async ({ key }) => ({ ... }) });
const tools = new ToolRegistry(); tools.register(t);               // once per tool
const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry() });
const onEvent = (event) => { if (event.kind === "workflow.checkpointed") saveCheckpoint(event); }; // event.workflowRunId, event.checkpoint
const runner = new AgentWorkflowRunner({ runtime, agents: [], onEvent, journal: false });
const workflow = defineWorkflow({ id: "night-job", name: "Night job", steps: [
  inputStep(),
  toolStep("prepare", "prepare", { arguments: { key: "{{input.key}}" } }),   // (nodeId, toolName, options); one per STEP_ORDER entry
  /* ... */
  outputStep("final", { inputFrom: "nodes.decide.content" }),
] }).workflow;
const out = fresh ? await runner.run(workflow, { input }) : await runner.resume(workflow, { input }, { checkpoint });
// out.status is "succeeded" | "failed"; out.steps is an array of { nodeId, status, output, error }
```
A tool's returned value shows up as `step.output.content` (the whole tool call is `{ id, name, ok, content, metadata }`).
If `new ProviderRegistry()` with no provider is rejected at construction or run time, register
`scriptedModel({ id: "none", turns: [] })` from `@future-agi/omega-core/testing` (`new ProviderRegistry().register(model)`).
Tool `inputSchema` values are type strings (`"string"`, `"number"`); give every tool the same one-field schema `{ key: "string" }`.

## `export async function runJobWorkflow({ deps, ctx, job, jobDir })`
1. `mkdirSync(jobDir, {recursive:true})`. `results.json` in `jobDir` is a JSON object `{ [stepName]: result }` (missing file = `{}`);
   write it atomically (write `results.json.tmp`, then `renameSync`).
2. For every name in `STEP_ORDER` create a tool whose `execute` does: reload `results.json`; if it already has `name`, return that stored
   result unchanged (this makes a resume safe: finished steps are never repeated); otherwise run
   `await STEPS[name](deps, ctx, job, stored)` inside try/catch (a throw becomes `{ ok:false, reason: "exception: " + message }`),
   store the result, return it. Tools are plain objects so `JSON`-safe results only.
3. Checkpoint: on every `workflow.checkpointed` event write `<jobDir>/checkpoint.json` atomically as
   `{ workflowRunId: event.workflowRunId, checkpoint: event.checkpoint }`.
4. If `<jobDir>/checkpoint.json` exists, call `runner.resume(workflow, { input }, { checkpoint })` with its stored `checkpoint`; else `runner.run`.
   `input` is `{ key: job.key }`.
5. Return `{ verdict, reason, results }` where `results` is the final `results.json` content and verdict/reason come from `results.decide`
   (`verdict` is `"merged" | "rejected" | "needs-person"`; if `decide` is missing: verdict `"rejected"`, reason `"workflow incomplete"`).

## Tests (fakes; temp dir; fast)
Use fake `STEPS` by passing a different step table: give `runJobWorkflow` an optional `steps = STEPS` parameter and an optional `order = STEP_ORDER`
parameter for tests. Cover: (1) all steps run once in order and verdict comes from decide; (2) a step that throws becomes an `exception:` result and the
workflow still returns a verdict; (3) resume: run once with a step table where step 3 throws a special error that makes the process "die" — simulate this by
making the step 3 function itself call `process`-free code: instead run the workflow, then delete nothing, then call `runJobWorkflow` AGAIN with the same
`jobDir` and a step table whose steps 1-2 would fail the test if called; assert steps 1-2 are not re-executed (their stored results are reused) and a
`results.json` with only steps 1-2 pre-written (write it by hand before the call) leads to steps 3.. running; (4) `results.json` is valid JSON after every run.
Finish by printing `JOB DONE`.
