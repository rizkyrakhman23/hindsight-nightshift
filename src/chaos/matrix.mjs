/**
 * Render a chaos sweep result as a Markdown durability matrix.
 */
export function renderMatrix(result) {
  const lines = [];
  lines.push(`# Chaos Sweep Matrix: ${result.scenario}`);
  lines.push('');
  lines.push(`Generated: ${result.generatedAt}`);
  lines.push('');
  lines.push('| point | killed | resumed status | duplicate effects | re-ran completed nodes | verdict |');
  lines.push('|-------|--------|----------------|-------------------|------------------------|---------|');
  for (const p of result.points) {
    const dup = Object.entries(p.duplicateEffects).map(([s, c]) => `${s}:+${c}`).join(', ') || '—';
    const reran = p.reRanCompletedNodes.join(', ') || '—';
    lines.push(`| ${p.point} | ${p.killed ? '✓' : '✗'} | ${p.resumedStatus} | ${dup} | ${reran} | ${p.verdict} |`);
  }
  lines.push('');
  const { total, exactlyOnce, atLeastOnce, failed } = result.summary;
  lines.push(`**Summary**: ${total} points — ${exactlyOnce} exactly-once, ${atLeastOnce} at-least-once, ${failed} failed.`);
  lines.push('');
  lines.push('## How to read this');
  lines.push('');
  lines.push('A point is **exactlyOnce** when no effect repeated and no node that was checkpointed as completed ran again after the kill.');
  lines.push('A point is **atLeastOnce** when only the in-flight node\'s effect repeated (e.g., a tool without an idempotency key re-ran on resume and wrote its effect again).');
  lines.push('A point is **failed** when the resume did not finish with status `succeeded`.');
  lines.push('');
  lines.push('For an in-flight tool without a server-side idempotency key, the workflow is at-least-once: the kill leaves the effect written but the node not checkpointed as completed, so resume re-runs it and the effect repeats. Tools whose effects are idempotent (like the bank charge keyed by orderId) show exactly-once even when re-run.');
  return lines.join('\n');
}
