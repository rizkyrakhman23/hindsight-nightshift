# Morning report

Good morning. Here is what happened while you were asleep:

- 28 surviving mutants worked on in 6.5 h (12:40 UTC to 19:12 UTC), out of 151 in the baseline.
- 15 new tests merged. Replayed this morning: 11 catch a change no test caught before, 4 only repeat a test merged earlier the same night.
- Mutation score on main: 69.02% before, 89.96% after (Stryker 10.2.0, commit 1e82200).
- 16:34 UTC: the model proxy stopped and was restarted automatically.
- SonarQube quality gate on the target's main: OK (checked 00:55 UTC).
- **Needs you:** 10 mutants Tirion wrote no test for (possibly undetectable), 3 rejected.
- Ledger: 30 entries, hash chain intact.

## Merged

| PR | Mutant | Replay |
|---|---|---|
| #5 | `index.js:123:31:ArithmeticOperator:111` | new kill |
| #6 | `index.js:331:26:ArithmeticOperator:273` | new kill |
| #7 | `index.js:371:22:ArithmeticOperator:307` | new kill |
| #8 | `index.js:451:33:ArithmeticOperator:388` | new kill |
| #9 | `index.js:451:34:ArithmeticOperator:389` | already caught by an earlier test |
| #10 | `index.js:452:33:ArithmeticOperator:392` | already caught by an earlier test |
| #11 | `index.js:452:34:ArithmeticOperator:393` | new kill |
| #12 | `index.js:455:12:ArithmeticOperator:396` | new kill |
| #13 | `index.js:456:13:ArithmeticOperator:400` | new kill |
| #14 | `index.js:465:12:ArithmeticOperator:408` | already caught by an earlier test |
| #15 | `index.js:466:24:ArithmeticOperator:412` | already caught by an earlier test |
| #16 | `index.js:64:15:LogicalOperator:58` | new kill |
| #17 | `index.js:66:13:EqualityOperator:61` | new kill |
| #18 | `index.js:67:29:EqualityOperator:65` | new kill |
| #19 | `index.js:213:28:EqualityOperator:178` | new kill |

## Needs you

Tirion wrote no test. Some of these changes may be impossible to detect; a person should decide.

- `index.js:302:69:ArithmeticOperator:253`: no test written (Tirion judged the mutant equivalent or gave up)
- `index.js:370:42:ArithmeticOperator:306`: no test written (Tirion judged the mutant equivalent or gave up)
- `index.js:379:22:ArithmeticOperator:316`: no test written (Tirion judged the mutant equivalent or gave up)
- `index.js:448:41:ArithmeticOperator:384`: no test written (Tirion judged the mutant equivalent or gave up)
- `index.js:449:41:ArithmeticOperator:386`: no test written (Tirion judged the mutant equivalent or gave up)
- `index.js:451:54:ArithmeticOperator:390`: no test written (Tirion judged the mutant equivalent or gave up)
- `index.js:452:54:ArithmeticOperator:394`: no test written (Tirion judged the mutant equivalent or gave up)
- `index.js:455:13:ArithmeticOperator:397`: no test written (Tirion judged the mutant equivalent or gave up)
- `index.js:53:25:LogicalOperator:48`: no test written (Tirion judged the mutant equivalent or gave up)
- `index.js:85:17:EqualityOperator:84`: no test written (Tirion judged the mutant equivalent or gave up)

## Rejected

- `index.js:246:37:ArithmeticOperator:213`: replay: baseline failed
- `index.js:465:24:ArithmeticOperator:410`: replay: baseline failed
- `index.js:219:29:EqualityOperator:187`: tirion failed

## Cost

Tirion used 5,583,505 input and 275,847 output tokens across 28 jobs.

## Check it yourself

```sh
node src/cli.mjs verify runs/night2/ledger.jsonl --repo <clone of the target> --report <baseline mutation.json> --test-command "<target test command>"
```

Run ended because: deadline.
