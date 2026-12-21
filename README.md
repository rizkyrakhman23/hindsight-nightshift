# Hindsight

[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=rizkyrakhman23_hindsight-nightshift&metric=alert_status)](https://sonarcloud.io/summary/new_code?id=rizkyrakhman23_hindsight-nightshift)
[![Coverage](https://sonarcloud.io/api/project_badges/measure?project=rizkyrakhman23_hindsight-nightshift&metric=coverage)](https://sonarcloud.io/summary/new_code?id=rizkyrakhman23_hindsight-nightshift)

**A night crew that closes the test gaps a green dashboard hides, and leaves evidence you can replay in the morning.**

[rbush](https://github.com/mourner/rbush), a popular spatial index, looks finished. On [our fork](https://github.com/rizkyrakhman23/rbush) SonarQube Cloud reports 0 open issues and 99% coverage.
Mutation testing disagrees. Stryker changed its code in 468 small ways, and **151 of those changes broke no test** (score 67.74%).
Coverage shows that a line ran. It does not show that anything checked the result.

Hindsight works through that list while nobody is watching. An [Omega](https://github.com/future-agi/omega) workflow hands each gap
to [Tirion](https://www.sonarsource.com/), which writes one test. The crew merges it only if the test provably catches the change
and the SonarQube Cloud quality gate passes on that exact commit.

## One job, start to finish

| Step | What happens | What stops it |
|---|---|---|
| prepare | Fresh git worktree from `origin/main` | |
| fix | Tirion writes one test. It may also answer that the change is undetectable. | No test written: goes to a person |
| check | Only `test/` may change, no skips or ignores, the target's own lint passes. Then the replay: the test must pass 3 times on the real code and **fail with the change applied**. | Any failure: rejected |
| publish | Commit, push, pull request | |
| gate | Waits until SonarQube Cloud has analysed this exact commit, then reads the quality gate | Not `OK`: rejected. No answer: goes to a person |
| decide | Merges with `--match-head-commit`, or closes the pull request with the reason | |

Tirion never judges its own work. The replay and the gate do.

## Check it yourself

Every outcome goes into a hash-chained ledger. `verify` does more than read it. For each merged test it checks out the recorded
commit and proves that the change is caught **with** the new test and slips through **without** it.

```sh
git clone https://github.com/rizkyrakhman23/hindsight-nightshift && cd hindsight-nightshift && npm ci
git clone https://github.com/rizkyrakhman23/rbush ../rbush && (cd ../rbush && npm ci)
node src/cli.mjs verify runs/night1/ledger.jsonl --repo ../rbush \
  --report runs/rbush/baseline-mutation.json --test-command "node --test test/test.js"
```

```
1  verified   night-start    baseline report matches, 151 survivors
2  verified   kill-merged    index.js:93:68:BooleanLiteral:90: dies with PR #3, survives without it
3  unchecked  kill-rejected  nothing was merged, nothing to replay
4  verified   kill-merged    index.js:224:66:ArithmeticOperator:195: dies with PR #4, survives without it
5  unchecked  kill-rejected  nothing was merged, nothing to replay
trust 0.600 (verified 3, failed 0, unchecked 2)
```

Rejected jobs count as unchecked, so they lower the trust number instead of disappearing. Editing any entry breaks the chain,
and `verify` exits with an error.

## Pulling the plug

Omega checkpoints the workflow after every step, and each finished step's result is saved. After a kill, the supervisor starts the
crew again and it carries on with the interrupted job: a finished Tirion run is not repeated and an open pull request is reused.
Automated tests cover this with stand-ins for Tirion and GitHub. The live kill test has not been run yet.

We also measured what Omega does when it is killed at awkward moments. `node src/cli.mjs chaos` runs a small order workflow
(check stock, charge card, book courier), kills it at 16 different points, resumes it, and counts the side effects:

| | Exactly once | Effect repeated | Stopped safely | Failed |
|---|---|---|---|---|
| Checkpoints only | 12 | 4 | 0 | 0 |
| With Omega's durable tool journal | 8 | 2 | 6 | 0 |

The journal trades repeated effects for a stop: if a tool was started and its result is unknown, Omega refuses to run it again.
That is right for charging a card and wrong for a crew with nobody awake to answer. So the night crew leaves the journal off and
makes its own steps safe to repeat. Full tables: [`runs/chaos-orders`](runs/chaos-orders).

## Results so far

| Run | Length | Outcome |
|---|---|---|
| Trials 1 and 2 | 1 job each | Nothing merged. They exposed an unwired timeout, a diff against a stale branch, and a SonarQube endpoint that ignores the pull request number |
| Trial 3 | 1 job | First full pass: [rbush #2](https://github.com/rizkyrakhman23/rbush/pull/2) |
| Night 1 | 34 minutes | 2 merged, 2 rejected, then every process stopped at once. **Not a valid 6-hour run** |

Night 1 also threw away a good test: Tirion had committed it itself, and the crew read the clean tree as "no change". That is
fixed. The stop came around the time we switched accounts in the desktop app that had launched the crew. We have not proven that was
the cause, but an overnight crew should not depend on an open app, so it now runs from Windows Task Scheduler. The full-length run will be added here when it is done.

## Run it

You need Node 22.18 or newer, git, an authenticated `gh`, Tirion with a model configured, and a target repository with SonarQube
Cloud analysis on pull requests. Create the mutation report with Stryker's JSON reporter, then:

```sh
node src/crew/supervisor.mjs --hours 6 --run-dir runs/my-night \
  --repo ../target --gh-repo owner/target --project-key owner_target --report mutation.json \
  --test-command "node --test" --lint-command "npx eslint test"
```

`node --test` runs this project's own tests.

## Who built what

**Tirion** wrote most of the code from the specs in [`docs/specs`](docs/specs): the ledger and chain check, the chaos sweep, the
SonarQube, git, state and Tirion adapters, the mutation module, the job steps and the night loop. It also writes every test the
crew merges into rbush.

**Claude Code** wrote the specs, reviewed and corrected Tirion's output, and wrote the parts where Tirion ran out of time or that
came later: `jobflow.mjs`, `night-main.mjs`, `supervisor.mjs`, `report.mjs`, `replay.mjs` and the scripts.

Also used: Omega 1.9 (workflows, checkpoints), SonarQube Cloud (gates on this repository and on rbush), Stryker (mutation report),
and `qwen/qwen4-35b-a3b` on NVIDIA's free tier as Tirion's model.

## Known limits

- Some surviving changes cannot be caught by any test, because they only affect speed. The crew tries the likely ones last. We do
  not know the exact number, so a 100% score is not the goal.
- A saved ledger proves its own entries were not edited. It cannot prove that nobody rebuilt the whole file, which is why `verify`
  replays the claims.
- Cleaning up a Tirion process left behind by a killed crew works on Windows only.
- Built and run on one Windows 10 laptop against one target repository.
