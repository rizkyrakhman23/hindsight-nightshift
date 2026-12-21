# Spec 03: Chaos Sweep with and without Omega's durable tool journal (edit only src/cli.mjs, src/chaos/sweep.mjs, src/chaos/matrix.mjs, test/chaos.test.mjs)

Context: the first full sweep of the `orders` scenario (see `runs/chaos-orders/chaos-matrix.md`) found 4 of 16 kill
points are at-least-once: a tool that was in flight when the process died runs again on resume. Omega has an opt-in
durable tool journal for exactly this: setting the environment variable `OMEGA_TOOL_JOURNAL_DIR=<dir>` makes a
workflow runner use a file-backed tool journal in that directory (see the type docs in
`node_modules/@future-agi/omega-core/dist/tool-journal-default.d.ts`). We want to MEASURE whether the journal
removes the duplicates. Do not change child.mjs or the scenario.

Do NOT run a full sweep while editing (a full sweep takes about 8 minutes). Verify with `--only` runs of at most two
points.

1. `sweep()` gets an option `journal` (boolean, default false). When true, every child process (killed run and
   resume run) of a kill point gets the environment variable `OMEGA_TOOL_JOURNAL_DIR` set to `<pointDir>/tool-journal`
   (create the directory). The baseline run uses it too. The returned result gets a field `journal: true|false`.
2. CLI `chaos` subcommand rewrite so options are parsed properly regardless of order: positional scenario path
   (default `src/chaos/scenarios/orders.mjs`), `--out <dir>` (default `.`), `--journal`, and `--only a,b,c` (comma
   separated kill points). Unknown options throw. Print one progress line per finished kill point using the new
   `onPoint` callback, e.g. `[3/16] checkpoint:3 exactlyOnce`. Output file names: `chaos-result.json` and
   `chaos-matrix.md` normally, `chaos-result-journal.json` and `chaos-matrix-journal.md` with `--journal`.
   The summary line must use a plain hyphen, not an em dash: `chaos sweep (journal on): 16 points - 12 exactly-once,
   4 at-least-once, 0 failed`.
3. `renderMatrix(result)` shows `Tool journal: on|off` under the title. Add `renderComparison(off, on)` that returns
   Markdown with one row per kill point (same order) and columns: point, without journal, with journal, and
   an arrow cell showing whether the journal fixed it (`fixed`, `same`, `worse`), followed by a one-line summary
   such as `journal fixed 4 of 4 at-least-once points`. Add the `compare <off.json> <on.json> [--out file]`
   subcommand to the CLI that prints it or writes it.
4. Tests: extend `test/chaos.test.mjs` with one fast test that calls `renderComparison` on two small hand-made
   result objects (no processes spawned) and checks the `fixed`, `same` and `worse` cells and the summary line.

Check your work with `node --test test/chaos.test.mjs` only. Finish by printing `JOB DONE`.
