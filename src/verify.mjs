import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { sha256, verifyChain } from './ledger.mjs';

function defaultRun(cmd, args, opts) {
  return execFileSync(cmd, args, { encoding: 'utf8', ...opts });
}

export async function verifyLedger(entries, checks) {
  const chain = verifyChain(entries);
  const results = [];
  let verified = 0;
  let failed = 0;
  let unchecked = 0;

  for (const entry of entries) {
    const check = checks[entry.kind];
    if (check === undefined) {
      unchecked += 1;
      results.push({ seq: entry.seq, kind: entry.kind, status: 'unchecked', detail: 'no check for this kind' });
      continue;
    }

    try {
      const outcome = await check(entry);
      if (outcome.unchecked) {
        unchecked += 1;
        results.push({ seq: entry.seq, kind: entry.kind, status: 'unchecked', detail: outcome.detail });
        continue;
      }
      if (outcome.ok) {
        verified += 1;
        results.push({ seq: entry.seq, kind: entry.kind, status: 'verified', detail: outcome.detail });
      } else {
        failed += 1;
        results.push({ seq: entry.seq, kind: entry.kind, status: 'failed', detail: outcome.detail });
      }
    } catch (error) {
      failed += 1;
      results.push({ seq: entry.seq, kind: entry.kind, status: 'failed', detail: error.message });
    }
  }

  const total = results.length;
  let trust = 0;
  if (chain.ok && total > 0) trust = Math.round((verified / total) * 1000) / 1000;

  return {
    chain,
    results,
    summary: { verified, failed, unchecked, total },
    trust,
  };
}

export function builtinChecks({ repoDir, run = defaultRun }) {
  return {
    commit: (entry) => {
      let type;
      try {
        type = run('git', ['cat-file', '-t', entry.evidence.sha], { cwd: repoDir }).trim();
      } catch {
        return { ok: false, detail: 'commit not found' };
      }
      return { ok: type === 'commit', detail: entry.evidence.sha };
    },
    'file-hash': (entry) => {
      const filePath = path.join(repoDir, entry.evidence.path);
      const hash = sha256(readFileSync(filePath));
      return { ok: hash === entry.evidence.sha256, detail: entry.evidence.path };
    },
    command: () => ({ ok: false, detail: 'recorded, not replayed', unchecked: true }),
  };
}
