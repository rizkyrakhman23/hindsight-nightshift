# Spec 01: Trust Ledger (src/ledger.mjs) and verifier (src/verify.mjs)

Project rules (apply to every spec): Node 22+, ESM (`.mjs`), zero runtime dependencies for this module,
tests with the built-in `node:test` runner in `test/`, run with `node --test`. No TypeScript. No comments that
restate code. Keep functions small. Do not edit files outside the ones named in this spec.

## Purpose
An append-only, hash-chained evidence ledger. Every claim an overnight agent crew makes ("fixed issue S1481",
"merged PR 12", "quality gate OK") is stored as an entry that carries machine-checkable evidence. A separate
verifier re-checks the entries so that a human can trust the morning report.

## src/ledger.mjs exports
- `canonicalJson(value)`: JSON with object keys sorted recursively, no whitespace. Arrays keep order.
- `sha256(text)`: lowercase hex.
- `class Ledger`:
  - `constructor(filePath)`: JSONL file. Creates parent directories. Loads existing entries if the file exists.
  - `append({ kind, claim, evidence, at })`: `kind` is a non-empty string, `claim` is a string, `evidence` is a
    plain object, `at` is an ISO timestamp (default `new Date().toISOString()`). Builds
    `{ seq, at, kind, claim, evidence, prev, hash }` where `seq` starts at 1, `prev` is the previous entry's
    `hash` (or 64 zeros for the first), and `hash = sha256(canonicalJson({seq, at, kind, claim, evidence, prev}))`.
    Writes the line with `appendFileSync` and returns the entry. Throws `TypeError` on invalid input.
  - `entries()`: array copy of all entries.
  - `head()`: hash of the last entry, or 64 zeros.
- `verifyChain(entries)`: returns `{ ok: true, length }` or `{ ok: false, brokenAt: seq, reason }`. Checks seq
  continuity (1,2,3...), `prev` linkage, and that every `hash` matches its recomputed value.
- A torn last line (process killed mid-write, invalid JSON) must be ignored on load and reported through
  `ledger.tornTail` (the raw text), never thrown. The next `append` must start on a fresh line.

## src/verify.mjs exports
- `async function verifyLedger(entries, checks)`: runs the chain check first, then one evidence check per entry.
  `checks` is an object of async functions keyed by entry `kind`: `(entry) => ({ ok: boolean, detail: string })`.
  Entries whose kind has no check are reported as `unchecked`. Returns
  `{ chain, results: [{seq, kind, status: 'verified'|'failed'|'unchecked', detail}], summary: {verified, failed, unchecked, total}, trust }`
  where `trust` is `verified / (verified + failed + unchecked)` rounded to 3 decimals (0 when total is 0), and is
  forced to 0 when the chain is broken. A check that throws counts as `failed` with the error message as detail.
- `builtinChecks({ repoDir, run })`: returns checks for these kinds. `run(cmd, args, opts)` is injected
  (default: `child_process.execFileSync` returning stdout text) so tests need no network.
  - `commit`: evidence `{ sha }`. Verified when `git cat-file -t <sha>` in `repoDir` prints `commit`.
  - `file-hash`: evidence `{ path, sha256 }`. Verified when the file at `repoDir/path` hashes to that value.
  - `command`: evidence `{ command, args, exitCode, stdoutSha256 }` is a recorded run. It is only marked
    `unchecked` with detail `recorded, not replayed` (replay is out of scope here).

## src/cli.mjs
`node src/cli.mjs verify <ledger.jsonl> [--repo <dir>]` prints a short human table (one line per entry:
`seq  status  kind  detail`) then a final line `trust 0.xxx (verified N, failed N, unchecked N)`.
Exit code 0 when no entry failed and the chain is ok, otherwise 1. `--json` prints the raw result object.

## Tests (test/ledger.test.mjs, test/verify.test.mjs)
Cover: first entry prev is zeros; hashes chain; tampering with one claim breaks the chain at that seq; reordering
entries breaks it; a torn tail line is ignored and the next append is valid; canonicalJson is key-order
independent; verifyLedger trust math (2 verified, 1 failed, 1 unchecked => 0.5); a throwing check is `failed`;
the `commit` check passes for a real commit in a temp git repo and fails for a fake sha; `file-hash` passes and
fails correctly. Use `os.tmpdir()` temp dirs. All tests must pass with `node --test`.

## Done when
`node --test` passes and `node src/cli.mjs verify <a ledger created by the tests>` prints the table.
Finish by printing the line `JOB DONE`.
