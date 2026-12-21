import process from 'node:process';
import { Ledger } from './ledger.mjs';
import { builtinChecks, verifyLedger } from './verify.mjs';

async function main() {
  const [, , command, ledgerPath, ...rest] = process.argv;
  if (command !== 'verify' || !ledgerPath) {
    throw new Error('usage: node src/cli.mjs verify <ledger.jsonl> [--repo <dir>] [--json]');
  }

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
