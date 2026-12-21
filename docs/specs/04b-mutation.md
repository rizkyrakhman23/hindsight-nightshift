# Spec 04b: mutation jobs (src/crew/mutation.mjs)

Project rules: Node 22+, ESM `.mjs`, zero new dependencies, `node:test` tests in `test/crew/mutation.test.mjs`, run with
`node --test test/crew/mutation.test.mjs`. Dependencies (process runner, filesystem) are injectable. Do not edit other files.

## Why
The night crew's chore is closing mutation-testing gaps. A target repo has 99% line coverage and zero SonarQube issues, yet
Stryker shows 151 of 468 mutants survive: behaviour that no test checks. One surviving mutant = one job: add a test that
fails when the mutation is applied and passes on the original code. That claim is machine-checkable, so the crew replays it.

## Stryker report format (mutation-testing-elements schema 1.0), as produced by Stryker JS
`{ schemaVersion, files: { "<path>": { language, source, mutants: [ { id, mutatorName, replacement, status,
location: { start: { line, column }, end: { line, column } } } ] } } }` with `status` one of
`Killed | Survived | Timeout | NoCoverage | CompileError | RuntimeError | Ignored`. `line` and `column` are 1-based;
`end` is exclusive. `source` is the full original file text.

## Exports
- `parseSurvivors(report, { statuses = ["Survived"] } = {})`: returns jobs sorted by file, line, column:
  `{ key, file, id, mutator, line, column, endLine, endColumn, original, replacement, context }` where
  `key = "<file>:<line>:<column>:<mutator>:<id>"`, `original` is the exact source text between start and end
  (computed from `report.files[file].source`), and `context` is the source lines from 3 lines before to 3 lines after
  the mutant, each prefixed with its 1-based line number and `| `, the mutated line marked with `>`.
- `offsetOf(source, line, column)`: character offset of a 1-based line and column in `source` (works with `\n` and `\r\n`).
- `applyMutant(source, job)`: returns the mutated source text (the span replaced by `job.replacement`). Throws when the text
  at the span does not equal `job.original`.
- `classifyEquivalentSuspect(job)`: returns a reason string or `null`. Return a reason for mutants that are very likely
  equivalent: mutator `ConditionalExpression` or `EqualityOperator` or `BlockStatement` whose original text is inside a
  line containing the words `quickselect`, `sort`, `partition`, `compare`, `heap`, `stack.push`, `splice`; or a mutant whose
  `replacement` is the empty string and original is a single `continue;`/`break;`/`return;`. These stay jobs but the
  crew tries each at most once (they carry `equivalentSuspect: reason`). Add the field in `parseSurvivors`.
- `async verifyKill({ repoDir, file, job, testCommand, runs = 3, run, readFile, writeFile })`: replay of the claim.
  1. Run `testCommand` (array: command then args) `runs` times on the unmodified repo; every run must exit 0.
  2. Write the mutated source of `file` (read the original first), run `testCommand` once, ALWAYS restore the original
     text in a `finally` (verify the restore by reading it back).
  3. Return `{ ok, baselinePassed: bool, mutantFailed: bool, baselineRuns, mutantExitCode, mutantOutputSha256, reason }`.
     `ok` is true only when all baseline runs pass and the mutant run fails (non-zero exit). `reason` explains a false `ok`
     (`baseline failed`, `mutant survived`, `mutant run timed out`).
  `run(cmd, args, { cwd, timeoutMs })` is injectable and returns `{ code, stdout, stderr, timedOut }`; the default uses
  `spawnSync` with a 120 s timeout and never throws.
- `async runStryker({ repoDir, configFile = "stryker.conf.json", run })`: runs `npx stryker run` (via `run`, with a
  1 800 000 ms timeout) and returns `{ ok, reportPath }` where `reportPath` is `<repoDir>/mutation.json` if present.
- `mutationScore(report)`: `{ total, killed, timeout, survived, noCoverage, score }` where `score` is
  `(killed + timeout) / (killed + timeout + survived + noCoverage)` as a percentage rounded to 2 decimals.
- `guardTestDiff({ files, insertions, deletions, addedText }, { testPrefixes = ["test/"], maxFiles = 2, maxLines = 60 })`:
  `{ ok, reasons }`. Reject when a changed file is outside `testPrefixes`, when more than `maxFiles` files changed, when more
  than `maxLines` lines were added or removed, or when `addedText` matches any of: `.skip(`, `.only(`, `describe.skip`,
  `it.skip`, `test.skip`, `todo`, `// eslint-disable`, `istanbul ignore`, `c8 ignore`, `process.exit`.

## Tests
Use a temporary project: `lib.js` containing `export function isAdult(age) { return age >= 18; }` and a test that checks
only ages 30 and 5. Build a report by hand with one `Survived` mutant (`>=` replaced by `>`, location computed with
`indexOf`) and one `Killed` mutant. Cover: parseSurvivors returns only the survivor with the right `original` and
`context`; offsetOf with `\r\n`; applyMutant and the mismatch throw; mutationScore math; the equivalence classifier (one
true, one false case); guardTestDiff accept and every reject reason; verifyKill with an injected fake `run` that returns
exit 0 for the baseline and 1 when the file content contains `age > 18` (check it returns ok true, and that the original
text is restored even when the fake `run` throws). One real end-to-end test: add a second test file to the temp project
that checks age 18, then use the real default runner with `node --test` to see that `verifyKill` returns `ok: true`, and
for a project whose tests do not check 18 it returns `ok: false, reason: "mutant survived"`.

## Done when
`node --test test/crew/mutation.test.mjs` passes. Finish by printing `JOB DONE`.
