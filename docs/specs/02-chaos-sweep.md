# Spec 02: Chaos Sweep (src/chaos/*.mjs)

Project rules: Node 22+, ESM `.mjs`, `node:test` tests in `test/`, run with `node --test`. Runtime dependency allowed:
`@future-agi/omega-core` (already installed). No TypeScript. Do not edit files outside this spec.
Reference for the Omega API: `examples/cookbook/39-crash-safe-workflow` of github.com/future-agi/omega. A copy of its
index.mjs is in `docs/reference/omega-recipe-39.mjs`. Imports there use `@omega/core`; in this project use
`@future-agi/omega-core` instead. Read that file first and mirror its API usage exactly.

## Purpose
Future AGI says Omega workflows "survive crashes". One kill test proves one point in time. The Chaos Sweep kills a
workflow process at EVERY checkpoint boundary and inside EVERY tool step, resumes each time in a fresh process,
and checks that no side effect ran twice. The result is a durability matrix a team can trust.

## Scenario contract (src/chaos/scenario.mjs documents it in a JSDoc block)
A scenario module default-exports `{ id, nodes, expectedEffects, build(dir, hooks) }`:
- `nodes`: ordered list of tool node ids, e.g. `["check_stock","charge_card","book_courier"]`.
- `expectedEffects`: `{ <system>: <exact count> }` the effects log must have after a successful run.
- `build(dir, hooks)` returns `{ runner, workflow, input }` ready for `runner.run(workflow, { input })`.
  `hooks.onCheckpoint(event)` must be called by the scenario's `onEvent` for each `workflow.checkpointed` event
  AFTER it has saved the checkpoint to `dir/checkpoint.json` (atomic tmp+rename). `hooks.beforeTool(nodeId)` and
  `hooks.afterTool(nodeId)` must be called around each tool body. Effects are appended as JSON lines to
  `dir/effects.jsonl` with fields `{ system, op, nodeId }` by the tool bodies.

## src/chaos/scenarios/orders.mjs
The order-fulfilment scenario from recipe 39 (stock check, card charge, courier booking, scripted confirmation
writer, no live model). Systems: `warehouse` (flaky first call), `bank`, `courier`. Tools run in-process.
`expectedEffects = { warehouse: 2, bank: 1, courier: 1 }` (warehouse's first call always fails then retries).

## src/chaos/child.mjs
`node src/chaos/child.mjs <scenarioPath> <dir> <mode> [resume]`. Loads the scenario, builds it, and either runs it
from scratch or, when `resume` is given, loads `dir/checkpoint.json` and calls `runner.resume(...)` like recipe 39.
Kill modes (from env `CHAOS_KILL`): `checkpoint:<n>` kills the process with `process.kill(process.pid,"SIGKILL")`
right after the n-th checkpoint was saved in this process; `before:<nodeId>` kills just before that tool body runs;
`inside:<nodeId>` kills after the tool wrote its effect line but before it returns; `after:<nodeId>` kills right
after the tool body returned. No env means no kill. On clean finish it writes `dir/result.json`
`{ status, steps: [nodeIds that ran in this process] }` and exits 0.

## src/chaos/sweep.mjs
`export async function sweep({ scenarioPath, workRoot, maxKills = 1 })`:
1. Run the scenario once with no kill in a temp dir to learn the checkpoint count N and the baseline effect counts.
2. For each kill point in the list (every `checkpoint:1..N`, and for each node in `nodes`: `before`, `inside`,
   `after`), create a fresh dir, spawn the child with that kill, wait for it to die by SIGKILL, then spawn the
   child again with `resume` (no kill) until it finishes. Spawn with `child_process.spawn(process.execPath, ...)`.
   Put a 60 second timeout on every child.
3. Per kill point record `{ point, killed: bool, resumedStatus, effects: {system: count}, duplicateEffects:
   {system: extraCount}, reRanCompletedNodes: [nodeIds] }`. `duplicateEffects` compares to `expectedEffects`.
   `reRanCompletedNodes` lists nodes that were checkpointed as completed before the kill and ran again after it.
4. Return `{ scenario, generatedAt, points: [...], summary: { total, exactlyOnce, atLeastOnce, failed } }`.
   A point is `exactlyOnce` when there is no duplicate effect and no re-ran completed node, `atLeastOnce` when only
   the in-flight node's effect repeated, `failed` when the resume did not finish with status `succeeded`.

## src/chaos/matrix.mjs
`renderMatrix(result)` returns Markdown: a table with one row per kill point and columns point, killed,
resumed status, duplicate effects, re-ran completed nodes, verdict; followed by a summary line and a short
"How to read this" paragraph that explains at-least-once for an in-flight tool without an idempotency key.

## CLI
`node src/cli.mjs chaos <scenarioPath> [--out <dir>]` runs the sweep, writes `<out>/chaos-result.json` and
`<out>/chaos-matrix.md`, prints the summary line. Add this subcommand to the existing `src/cli.mjs` without
changing the `verify` subcommand. Default scenario path: `src/chaos/scenarios/orders.mjs`.

## Tests (test/chaos.test.mjs)
Run the sweep on the orders scenario (it must finish in under 120 s). Assert: every point has `killed: true`;
every `resumedStatus` is `succeeded`; the bank is charged exactly once at every point; `renderMatrix` includes
a row per point. Do not assert on the courier count at `inside:book_courier` (it is allowed to be 2).

## Done when
`node --test` passes and `node src/cli.mjs chaos` prints a summary line. Finish by printing `JOB DONE`.
