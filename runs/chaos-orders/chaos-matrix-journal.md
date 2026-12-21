# Chaos Sweep Matrix: orders

Tool journal: on

Generated: 2026-12-21T08:20:01.912Z

| point | killed | resumed status | duplicate effects | re-ran completed nodes | verdict |
|-------|--------|----------------|-------------------|------------------------|---------|
| checkpoint:1 | ✓ | succeeded | — | — | exactlyOnce |
| checkpoint:2 | ✓ | succeeded | — | — | exactlyOnce |
| checkpoint:3 | ✓ | succeeded | — | — | exactlyOnce |
| checkpoint:4 | ✓ | succeeded | — | — | exactlyOnce |
| checkpoint:5 | ✓ | succeeded | — | — | exactlyOnce |
| checkpoint:6 | ✓ | succeeded | — | — | exactlyOnce |
| checkpoint:7 | ✓ | succeeded | — | — | exactlyOnce |
| before:check_stock | ✓ | succeeded | — | — | exactlyOnce |
| inside:check_stock | ✓ | succeeded | warehouse:+1 | — | atLeastOnce |
| after:check_stock | ✓ | succeeded | warehouse:+1 | — | atLeastOnce |
| before:charge_card | ✓ | failed | — | — | haltedSafe |
| inside:charge_card | ✓ | failed | — | — | haltedSafe |
| after:charge_card | ✓ | failed | — | — | haltedSafe |
| before:book_courier | ✓ | failed | — | — | haltedSafe |
| inside:book_courier | ✓ | failed | — | — | haltedSafe |
| after:book_courier | ✓ | failed | — | — | haltedSafe |

**Summary**: 16 points — 8 exactly-once, 2 at-least-once, 0 failed, 6 halted-safe.

## How to read this

A point is **exactlyOnce** when no effect repeated and no node that was checkpointed as completed ran again after the kill.
A point is **atLeastOnce** when only the in-flight node's effect repeated (e.g., a tool without an idempotency key re-ran on resume and wrote its effect again).
A point is **failed** when the resume did not finish with status `succeeded` and is not a halted-safe stop.
A point is **haltedSafe** when the journal guaranteed at-most-once by stopping the run until an operator resolves the indeterminate step: the resume refused to execute a journaled tool step again because its external effect is indeterminate.

For an in-flight tool without a server-side idempotency key, the workflow is at-least-once: the kill leaves the effect written but the node not checkpointed as completed, so resume re-runs it and the effect repeats. Tools whose effects are idempotent (like the bank charge keyed by orderId) show exactly-once even when re-run.