/**
 * Scenario contract for the chaos sweep (spec 02).
 *
 * A scenario module default-exports an object `{ id, nodes, expectedEffects, build(dir, hooks) }`:
 * - `id`: unique scenario name.
 * - `nodes`: ordered list of tool node ids, e.g. `["check_stock","charge_card","book_courier"]`.
 * - `expectedEffects`: `{ <system>: <exact count> }` the effects log must have after a successful run.
 * - `build(dir, hooks)` returns `{ runner, workflow, input }` ready for `runner.run(workflow, { input })`.
 *   `hooks.onCheckpoint(event)` must be called by the scenario's `onEvent` for each
 *   `workflow.checkpointed` event AFTER it has saved the checkpoint to `dir/checkpoint.json`
 *   (atomic tmp+rename). `hooks.beforeTool(nodeId)` and `hooks.afterTool(nodeId)` must be called
 *   around each tool body. Effects are appended as JSON lines to `dir/effects.jsonl` with fields
 *   `{ system, op, nodeId }` by the tool bodies.
 */

export {};
