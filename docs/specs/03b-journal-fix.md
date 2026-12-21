# Spec 03b: make the tool journal actually switch on (edit only src/chaos/scenarios/orders.mjs, plus test/chaos.test.mjs)

Bug found by review: `src/chaos/scenarios/orders.mjs` builds its runner with `journal: false`, which explicitly opts out
of Omega's tool journal, so `OMEGA_TOOL_JOURNAL_DIR` is ignored and the "journal on" sweep measured nothing
(`toolJournalSource(runner)` from `@future-agi/omega-core` returns "none").

Fix: in `build(dir, hooks)`, read `process.env.OMEGA_TOOL_JOURNAL_DIR`. When it is a non-empty string, construct the runner
with `journal: { store: new FileOmegaDurableTaskJournalStore(join(journalDir, "journal.json")), runId: "chaos-orders" }`
instead of `journal: false`. `FileOmegaDurableTaskJournalStore` is exported from `@future-agi/omega-core` (see
`node_modules/@future-agi/omega-core/dist/durable-task-journal-store.d.ts` for its constructor; create the directory
first with `mkdirSync(journalDir, { recursive: true })`). When the variable is empty or unset keep `journal: false`.
Use the same fixed `runId` in the killed run and in the resume run so the resume finds the journal entries.

Add one test to `test/chaos.test.mjs` that sets `process.env.OMEGA_TOOL_JOURNAL_DIR` to a temp dir, builds the orders
scenario with no-op hooks and asserts `toolJournalSource(runner) !== "none"` (import it from
`@future-agi/omega-core`), then deletes the variable. It must not spawn processes.

Verify with `node --test test/chaos.test.mjs` only (do not run a sweep). Finish by printing `JOB DONE`.
