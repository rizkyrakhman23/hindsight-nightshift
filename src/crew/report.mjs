// Morning report: built only from the evidence the run left behind (ledger, savings, logs). It never adds claims
// of its own, and it lists failures and "needs a person" items as prominently as the wins.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ledger, verifyChain } from '../ledger.mjs';

function readLines(file) {
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '') : [];
}

export function buildReport({ runDir, scoreBefore = null, scoreAfter = null }) {
  const ledger = new Ledger(join(runDir, 'ledger.jsonl'));
  const entries = ledger.entries();
  const chain = verifyChain(entries);
  const start = entries.find((e) => e.kind === 'night-start');
  const end = entries.findLast((e) => e.kind === 'night-end');
  const merged = entries.filter((e) => e.kind === 'kill-merged');
  const rejected = entries.filter((e) => e.kind === 'kill-rejected');
  const needs = entries.filter((e) => e.kind === 'kill-needs-person');
  const savings = readLines(join(runDir, 'savings.jsonl')).map((l) => JSON.parse(l));
  const tokensIn = savings.reduce((n, s) => n + (s.inputTokens ?? 0), 0);
  const tokensOut = savings.reduce((n, s) => n + (s.outputTokens ?? 0), 0);
  const supervisor = readLines(join(runDir, 'supervisor.log'));
  const restarts = supervisor.filter((l) => /child exited code=(?!0$)/.test(l));
  const resumes = readLines(join(runDir, 'night.log')).filter((l) => l.includes(' resume '));
  const first = entries[0]?.at ?? null;
  const last = entries.at(-1)?.at ?? null;
  const hours = first && last ? ((Date.parse(last) - Date.parse(first)) / 3600000).toFixed(2) : 'n/a';
  const L = [];
  L.push('# Morning report', '');
  L.push(`Run window in the ledger: ${first ?? 'n/a'} to ${last ?? 'n/a'} (${hours} h). Ledger entries: ${entries.length}. Chain: ${chain.ok ? 'intact' : `BROKEN at seq ${chain.brokenAt} (${chain.reason})`}.`, '');
  L.push('## Outcome', '');
  L.push(`- Mutants killed and merged: ${merged.length}`);
  L.push(`- Rejected (guard, replay, Tirion or gate failure): ${rejected.length}`);
  L.push(`- Needs a person (likely equivalent mutants, gate timeouts, exhausted attempts): ${needs.length}`);
  if (scoreBefore !== null && scoreAfter !== null) L.push(`- Mutation score: ${scoreBefore}% before, ${scoreAfter}% after (measured by a Stryker run, not by this report)`);
  else L.push('- Mutation score: not measured in this report; run Stryker on main to get the after-number.');
  L.push('', '## Cost', '', `- Tirion tokens across ${savings.length} jobs: ${tokensIn} in, ${tokensOut} out.`, '');
  L.push('## Resilience', '', `- Process deaths the supervisor recovered from: ${restarts.length}`);
  for (const r of restarts) L.push(`  - ${r.trim()}`);
  L.push(`- Jobs resumed after a restart: ${resumes.length}`, '');
  const section = (title, list) => {
    L.push(`## ${title}`, '');
    if (list.length === 0) L.push('None.');
    for (const e of list) L.push(`- ${e.evidence?.key ?? e.seq}: ${e.claim}${e.evidence?.prNumber ? ` (PR #${e.evidence.prNumber})` : ''}`);
    L.push('');
  };
  section('Merged', merged);
  section('Rejected, with reasons', rejected);
  section('Needs a person', needs);
  L.push('## How to check this', '', '`node src/cli.mjs verify <runDir>/ledger.jsonl --repo <target clone>` replays the recorded evidence.', '');
  if (start) L.push(`Started with ${start.evidence?.survivors ?? '?'} surviving mutants.`, '');
  if (end) L.push(`Run ended with: ${JSON.stringify(end.evidence)}`, '');
  return L.join('\n');
}

export function writeReport(opts) {
  const text = buildReport(opts);
  writeFileSync(join(opts.runDir, 'morning-report.md'), text);
  return text;
}
