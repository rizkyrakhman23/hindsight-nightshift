import process from 'node:process';
import { Ledger } from './ledger.mjs';
import { builtinChecks, verifyLedger } from './verify.mjs';
import { sweep } from './chaos/sweep.mjs';
import { renderMatrix } from './chaos/matrix.mjs';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

async function main() {
  const [, , command, arg1, ...rest] = process.argv;
  if (command === 'chaos') {
    const scenarioPath = arg1 || 'src/chaos/scenarios/orders.mjs';
    let outDir = '.';
    for (let i = 0; i < rest.length; i += 1) {
      if (rest[i] === '--out') outDir = rest[++i];
      else throw new Error(`unknown option: ${rest[i]}`);
    }
    const result = await sweep({ scenarioPath: resolve(scenarioPath), workRoot: outDir, maxKills: Infinity });
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, 'chaos-result.json'), JSON.stringify(result, null, 2));
    writeFileSync(join(outDir, 'chaos-matrix.md'), renderMatrix(result));
    const { total, exactlyOnce, atLeastOnce, failed } = result.summary;
    console.log(`chaos sweep: ${total} points — ${exactlyOnce} exactly-once, ${atLeastOnce} at-least-once, ${failed} failed`);
    process.exitCode = failed > 0 ? 1 : 0;
    return;
  }
  if (command !== 'verify' || !arg1) {
    throw new Error('usage: node src/cli.mjs verify <ledger.jsonl> [--repo <dir>] [--json]\n       node src/cli.mjs chaos [scenarioPath] [--out <dir>]');
  }
  const ledgerPath = arg1;

  let repoDir = process.cwd();
  let json = false;
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--repo') repoDir = rest[++i];
    else if (rest[i] === '--json') json = true;
    else throw new Error(`unknown option: ${rest[i]}`);
  }

  const ledger = new Ledger(ledgerPath);
  const result = await verifyLedger(ledger.entries(), builtinChecks({ repoDir }));
  if (json) {
    console.log(JSON.stringify(result));
  } else {
    for (const row of result.results) console.log(`${row.seq}  ${row.status}  ${row.kind}  ${row.detail}`);
    const { verified, failed, unchecked } = result.summary;
    console.log(`trust ${result.trust.toFixed(3)} (verified ${verified}, failed ${failed}, unchecked ${unchecked})`);
  }
  const failedAny = result.results.some((row) => row.status === 'failed');
  process.exitCode = !failedAny && result.chain.ok ? 0 : 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
