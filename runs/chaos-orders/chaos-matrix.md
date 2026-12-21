# Chaos Sweep Matrix: orders

Generated: 2026-12-21T07:10:05.410Z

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
| before:charge_card | ✓ | succeeded | — | — | exactlyOnce |
| inside:charge_card | ✓ | succeeded | — | — | exactlyOnce |
| after:charge_card | ✓ | succeeded | — | — | exactlyOnce |
| before:book_courier | ✓ | succeeded | — | — | exactlyOnce |
| inside:book_courier | ✓ | succeeded | courier:+1 | — | atLeastOnce |
| after:book_courier | ✓ | succeeded | courier:+1 | — | atLeastOnce |

**Summary**: 16 points — 12 exactly-once, 4 at-least-once, 0 failed.

## How to read this

A point is **exactlyOnce** when no effect repeated and no node that was checkpointed as completed ran again after the kill.
A point is **atLeastOnce** when only the in-flight node's effect repeated (e.g., a tool without an idempotency key re-ran on resume and wrote its effect again).
A point is **failed** when the resume did not finish with status `succeeded`.

For an in-flight tool without a server-side idempotency key, the workflow is at-least-once: the kill leaves the effect written but the node not checkpointed as completed, so resume re-runs it and the effect repeats. Tools whose effects are idempotent (like the bank charge keyed by orderId) show exactly-once even when re-run.