# Tool Journal Comparison: orders

| point | without journal | with journal | journal effect |
|-------|----------------|--------------|----------------|
| checkpoint:1 | exactlyOnce | exactlyOnce | same |
| checkpoint:2 | exactlyOnce | exactlyOnce | same |
| checkpoint:3 | exactlyOnce | exactlyOnce | same |
| checkpoint:4 | exactlyOnce | exactlyOnce | same |
| checkpoint:5 | exactlyOnce | exactlyOnce | same |
| checkpoint:6 | exactlyOnce | exactlyOnce | same |
| checkpoint:7 | exactlyOnce | exactlyOnce | same |
| before:check_stock | exactlyOnce | exactlyOnce | same |
| inside:check_stock | atLeastOnce | atLeastOnce | same |
| after:check_stock | atLeastOnce | atLeastOnce | same |
| before:charge_card | exactlyOnce | haltedSafe | halts |
| inside:charge_card | exactlyOnce | haltedSafe | halts |
| after:charge_card | exactlyOnce | haltedSafe | halts |
| before:book_courier | exactlyOnce | haltedSafe | halts |
| inside:book_courier | atLeastOnce | haltedSafe | traded |
| after:book_courier | atLeastOnce | haltedSafe | traded |

journal: 0 fixed, 2 traded for a safe halt, 4 new halts

