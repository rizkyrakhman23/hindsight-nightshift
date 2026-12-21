# Spec 03c: classify "halted safely" in the Chaos Sweep (edit only src/chaos/child.mjs, src/chaos/sweep.mjs, src/chaos/matrix.mjs, test/chaos.test.mjs)

Finding (verified by hand): with Omega's durable tool journal ON, a resume after a kill does NOT fail randomly. Omega
refuses to run a tool step again whose journal record is "started" and returns a failed workflow with the step error
"Durable tool step <id> is started; its external effect is indeterminate, so Omega will not execute it again."
That is at-most-once with a safe stop that needs an operator, the opposite of at-least-once duplicates. The sweep currently
shows it as plain `failed` and the comparison labels it `worse`, which misreports it.

1. `child.mjs`: when the final output has status other than `succeeded`, write into `result.json` also `error`: the first
   failed step's `error` string (from `out.steps`), else a string form of `out.error`, else `null`. Keep everything else.
2. `sweep.mjs`: add a verdict `haltedSafe` used when the resume status is `failed`, `duplicateEffects` is empty and the
   result `error` matches `/indeterminate/i`. Each point result gets the `error` text (shortened to 200 characters). The summary
   gets a count `haltedSafe` next to the others (default 0). `failed` is now only for other failures.
3. `matrix.mjs`: show `haltedSafe` in the verdict column and the summary line (`N halted-safe`), and extend the
   "How to read this" text with one paragraph: halted-safe means the journal guaranteed at-most-once by stopping the run
   until an operator resolves the indeterminate step. In `renderComparison` a point that was `atLeastOnce` without the journal
   and `haltedSafe` with it is `traded` (duplicate risk traded for a safe stop); a point that was `exactlyOnce` without the
   journal and `haltedSafe` with it is `halts` (the journal adds a stop where there was no duplicate); `fixed` is still only
   `atLeastOnce` or `failed` becoming `exactlyOnce`; `worse` stays for any move to `failed`. The summary line reports counts of
   fixed, traded and halts, for example `journal: 0 fixed, 2 traded for a safe halt, 4 new halts`.
4. CLI summary line (src/cli.mjs, edit only the summary print) must include the `haltedSafe` count.
5. Tests: add fast tests with hand-made result objects (no processes) for the new verdict labels in `renderComparison` and the
   summary text. Do not run a sweep.

Verify with `node --test test/chaos.test.mjs` only... but note that the file contains one slow process test (about 50 s), which is fine to run.
Finish by printing `JOB DONE`.
