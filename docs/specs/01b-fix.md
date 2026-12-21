Fix one failing test, nothing else. `node --test` fails in test/verify.test.mjs:
"the commit check passes for a real commit in a temp git repo and fails for a fake sha".
In src/verify.mjs the `commit` builtin check lets `git cat-file -t <sha>` throw when the sha does not exist.
A missing sha must return `{ ok: false, detail: "commit not found" }` instead of throwing (keep `ok: true` for a real commit).
Edit only src/verify.mjs. Run `node --test` and confirm all 10 tests pass. Then print `JOB DONE`.
