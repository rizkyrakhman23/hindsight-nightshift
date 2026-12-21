# Spec 02b: fix three defects in the Chaos Sweep (edit only src/chaos/sweep.mjs, src/chaos/child.mjs, test/chaos.test.mjs)

Context: `node src/chaos/child.mjs src/chaos/scenarios/orders.mjs <dir> run` works (about 11 s, writes
`<dir>/result.json`, `<dir>/checkpoint.json`, `<dir>/effects.jsonl`). The three defects below were found by review.
Do NOT run the full sweep or the full test suite while editing (each child takes about 11 s, a full sweep takes
about 6 minutes). Verify with small targeted checks only.

1. `sweep()` parameter `maxKills` is misread as "limit the number of kill points". Remove `maxKills` completely and
   test ALL kill points by default. Add an optional `only` parameter (array of point names such as
   `["checkpoint:2","inside:book_courier"]`) that restricts the sweep when given, and an optional `onPoint(result)`
   callback called after every point so a CLI can print progress.
2. The checkpoint count N is derived by a fragile heuristic with rambling comments. Instead make the child append one
   line per saved checkpoint to `<dir>/checkpoints.jsonl` (`{ n, phase, superstep }`) inside `hooks.onCheckpoint`
   handling in child.mjs (before the kill check), and let sweep read N as the number of lines of the baseline's
   `checkpoints.jsonl`. Delete the old heuristic and its comments.
3. On Windows `process.kill(process.pid, "SIGKILL")` ends the process with an exit code but `signal` is null, so
   `killed` is wrongly false. Define `killed` as: the process did not exit with code 0 AND `<dir>/result.json` does
   not exist after the first child ended. Apply this in sweep.mjs. Also make child.mjs write result.json only on a
   clean finish (it already does) and remove any stale `result.json` before the resume child starts.

Update `test/chaos.test.mjs` so the test sweeps only `["checkpoint:2","inside:book_courier"]` via the new `only`
parameter (fast), asserting `killed` is true for both, `resumedStatus` is `succeeded`, and the bank was charged
exactly once. Keep the test under 90 seconds.

Check your work only by running: `node --test test/chaos.test.mjs`. Finish by printing `JOB DONE`.
