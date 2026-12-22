// Morning report: built only from the evidence the run left behind (ledger, savings, logs) plus, when present, the
// replay result of `verify` and a Stryker score measured after the run. It never adds claims of its own, and it puts
// failures and "needs you" items next to the wins.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ledger, verifyChain } from '../ledger.mjs';

function readLines(file) {
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter((l) => l.trim() !== '') : [];
}

function readJson(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

const clock = (iso) => (iso ? iso.slice(11, 16) + ' UTC' : '?');
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

// Replay verdict for one merged entry: "new" (caught nothing before), "duplicate" (an earlier test already caught it),
// "failed" (any other replay failure) or null (not replayed).
function replayVerdict(row) {
  if (!row) return null;
  if (row.status === 'verified') return 'new';
  if (/already died before/.test(row.detail ?? '')) return 'duplicate';
  return 'failed';
}

export function buildReport({ runDir, gate = null }) {
  const entries = new Ledger(join(runDir, 'ledger.jsonl')).entries();
  const chain = verifyChain(entries);
  const replay = readJson(join(runDir, 'replay.json'));
  const score = readJson(join(runDir, 'score.json'));
  const bySeq = new Map((replay?.results ?? []).map((row) => [row.seq, row]));
  const start = entries.find((e) => e.kind === 'night-start');
  const end = entries.findLast((e) => e.kind === 'night-end');
  const merged = entries.filter((e) => e.kind === 'kill-merged');
  const rejected = entries.filter((e) => e.kind === 'kill-rejected');
  const needs = entries.filter((e) => e.kind === 'kill-needs-person');
  const savings = readLines(join(runDir, 'savings.jsonl')).map((l) => JSON.parse(l));
  const tokensIn = savings.reduce((n, s) => n + (s.inputTokens ?? 0), 0);
  const tokensOut = savings.reduce((n, s) => n + (s.outputTokens ?? 0), 0);
  const crewDeaths = readLines(join(runDir, 'supervisor.log')).filter((l) => /child exited code=(?!0$)/.test(l));
  const proxyDeaths = readLines(join(runDir, 'task.log')).filter((l) => l.includes('proxy exited'));
  const resumes = readLines(join(runDir, 'night.log')).filter((l) => l.includes(' resume '));
  const first = entries[0]?.at ?? null;
  const last = entries.at(-1)?.at ?? null;
  const hours = first && last ? ((Date.parse(last) - Date.parse(first)) / 3600000).toFixed(1) : 'n/a';
  const verdicts = merged.map((e) => replayVerdict(bySeq.get(e.seq)));
  const count = (v) => verdicts.filter((x) => x === v).length;

  const L = ['# Morning report', '', 'Good morning. Here is what happened while you were asleep:', ''];
  L.push(`- ${plural(entries.length - 2, 'surviving mutant')} worked on in ${hours} h (${clock(first)} to ${clock(last)}), out of ${start?.evidence?.survivors ?? '?'} in the baseline.`);
  if (replay) L.push(`- ${plural(merged.length, 'new test')} merged. Replayed this morning: ${count('new')} catch a change no test caught before, ${count('duplicate')} only repeat a test merged earlier the same night${count('failed') ? `, ${count('failed')} failed the replay` : ''}.`);
  else L.push(`- ${plural(merged.length, 'new test')} merged. Not replayed yet: run \`verify\` (below) before trusting them.`);
  if (score) L.push(`- Mutation score on main: ${score.before}% before, ${score.after}% after (Stryker ${score.stryker}, commit ${score.commit.slice(0, 7)}).`);
  if (crewDeaths.length === 0 && proxyDeaths.length === 0) L.push('- Nothing crashed.');
  for (const line of crewDeaths) L.push(`- The crew died (${line.slice(1, 25)}); the supervisor restarted it and ${plural(resumes.length, 'job')} resumed.`);
  for (const line of proxyDeaths) L.push(`- ${clock(line.slice(1, 25))}: the model proxy stopped and was restarted automatically.`);
  if (gate) L.push(`- SonarQube quality gate on the target's main: ${gate.status} (checked ${clock(gate.at)}).`);
  L.push(`- **Needs you:** ${plural(needs.length, 'mutant')} Tirion wrote no test for (possibly undetectable), ${rejected.length} rejected.`);
  L.push(`- Ledger: ${plural(entries.length, 'entry', 'entries')}, hash chain ${chain.ok ? 'intact' : `BROKEN at entry ${chain.brokenAt}`}.`, '');

  L.push('## Merged', '', '| PR | Mutant | Replay |', '|---|---|---|');
  const label = { new: 'new kill', duplicate: 'already caught by an earlier test', failed: 'replay failed', null: 'not replayed' };
  merged.forEach((e, i) => L.push(`| #${e.evidence.prNumber} | \`${e.evidence.key}\` | ${label[verdicts[i]]} |`));
  L.push('');
  const list = (title, rows, note) => {
    L.push(`## ${title}`, '');
    if (note) L.push(note, '');
    if (rows.length === 0) L.push('None.');
    for (const e of rows) L.push(`- \`${e.evidence?.key ?? e.seq}\`: ${e.claim}`);
    L.push('');
  };
  list('Needs you', needs, 'Tirion wrote no test. Some of these changes may be impossible to detect; a person should decide.');
  list('Rejected', rejected);
  L.push('## Cost', '', `Tirion used ${tokensIn.toLocaleString('en-US')} input and ${tokensOut.toLocaleString('en-US')} output tokens across ${plural(savings.length, 'job')}.`, '');
  L.push('## Check it yourself', '', '```sh', `node src/cli.mjs verify ${runDir.replaceAll('\\', '/')}/ledger.jsonl --repo <clone of the target> --report <baseline mutation.json> --test-command "<target test command>"`, '```', '');
  if (end) L.push(`Run ended because: ${end.evidence?.stoppedBecause ?? 'unknown'}.`, '');
  return L.join('\n');
}

export function writeReport(opts) {
  const text = buildReport(opts);
  writeFileSync(join(opts.runDir, 'morning-report.md'), text);
  return text;
}
