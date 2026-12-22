import process from 'node:process';
import { Ledger } from './ledger.mjs';
import { builtinChecks, verifyLedger } from './verify.mjs';
import { nightChecks } from './crew/replay.mjs';
import { writeReport } from './crew/report.mjs';
import { createSonar } from './crew/sonar.mjs';
import { sweep } from './chaos/sweep.mjs';
import { renderMatrix, renderComparison } from './chaos/matrix.mjs';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const USAGE = [
  'usage: node src/cli.mjs verify <ledger.jsonl> [--repo <dir>] [--json]',
  '       node src/cli.mjs verify <night-ledger.jsonl> --repo <target clone> --report <mutation.json> [--test-command "node --test"]',
  '       node src/cli.mjs chaos [scenarioPath] [--out <dir>] [--journal] [--only a,b,c]',
  '       node src/cli.mjs report <runDir> [--sonar-project <key>]   (reads replay.json and score.json in runDir when present)',
  '       node src/cli.mjs compare <off.json> <on.json> [--out <file>]',
].join('\n');

async function main() {
  const [, , command, ...argv] = process.argv;
  if (command === 'report') {
    const [runDir, flag, projectKey] = argv;
    if (!runDir || (flag && flag !== '--sonar-project')) throw new Error(USAGE);
    // Only a known status reaches the report: the value comes from a remote API.
    const known = ['OK', 'WARN', 'ERROR', 'NONE'];
    const remote = projectKey ? (await createSonar().gate(projectKey)).status : null;
    const gate = projectKey ? { status: known.find((status) => status === remote) ?? 'unknown', at: new Date().toISOString() } : null;
    console.log(writeReport({ runDir, gate }));
    return;
  }
  if (command === 'chaos') {
    // Options parse in any order: one positional scenario path plus flags.
    let scenarioPath = null;
    let outDir = '.';
    let journal = false;
    let only = null;
    for (let i = 0; i < argv.length; i += 1) {
      const arg = argv[i];
      if (arg === '--out') {
        outDir = argv[++i];
        if (outDir === undefined) throw new Error('--out requires a directory');
      } else if (arg === '--journal') {
        journal = true;
      } else if (arg === '--only') {
        const value = argv[++i];
        if (value === undefined) throw new Error('--only requires a comma-separated list of kill points');
        only = value.split(',').map((p) => p.trim()).filter(Boolean);
      } else if (arg.startsWith('--')) {
        throw new Error(`unknown option: ${arg}`);
      } else if (scenarioPath === null) {
        scenarioPath = arg;
      } else {
        throw new Error(`unexpected argument: ${arg}`);
      }
    }
    const result = await sweep({
      scenarioPath: resolve(scenarioPath || 'src/chaos/scenarios/orders.mjs'),
      workRoot: outDir,
      only,
      journal,
      onPoint: (entry, index, total) => console.log(`[${index}/${total}] ${entry.point} ${entry.verdict}`),
    });
    mkdirSync(outDir, { recursive: true });
    const suffix = journal ? '-journal' : '';
    writeFileSync(join(outDir, `chaos-result${suffix}.json`), JSON.stringify(result, null, 2));
    writeFileSync(join(outDir, `chaos-matrix${suffix}.md`), renderMatrix(result));
    const { total, exactlyOnce, atLeastOnce, failed, haltedSafe = 0 } = result.summary;
    console.log(`chaos sweep (journal ${journal ? 'on' : 'off'}): ${total} points - ${exactlyOnce} exactly-once, ${atLeastOnce} at-least-once, ${failed} failed, ${haltedSafe} halted-safe`);
    process.exitCode = failed > 0 ? 1 : 0;
    return;
  }
  if (command === 'compare') {
    const files = [];
    let outFile = null;
    for (let i = 0; i < argv.length; i += 1) {
      const arg = argv[i];
      if (arg === '--out') {
        outFile = argv[++i];
        if (outFile === undefined) throw new Error('--out requires a file path');
      } else if (arg.startsWith('--')) {
        throw new Error(`unknown option: ${arg}`);
      } else {
        files.push(arg);
      }
    }
    if (files.length !== 2) throw new Error(USAGE);
    const off = JSON.parse(readFileSync(files[0], 'utf8'));
    const on = JSON.parse(readFileSync(files[1], 'utf8'));
    const md = renderComparison(off, on);
    if (outFile !== null) {
      writeFileSync(outFile, `${md}\n`);
      console.log(`wrote ${outFile}`);
    } else {
      console.log(md);
    }
    return;
  }
  if (command !== 'verify' || !argv[0]) {
    throw new Error(USAGE);
  }
  const [ledgerPath, ...rest] = argv;

  let repoDir = process.cwd();
  let json = false;
  let reportPath = null;
  let testCommand = 'node --test';
  for (let i = 0; i < rest.length; i += 1) {
    if (rest[i] === '--repo') repoDir = rest[++i];
    else if (rest[i] === '--json') json = true;
    else if (rest[i] === '--report') reportPath = rest[++i];
    else if (rest[i] === '--test-command') testCommand = rest[++i];
    else throw new Error(`unknown option: ${rest[i]}`);
  }

  const ledger = new Ledger(ledgerPath);
  const entries = ledger.entries();
  const checks = builtinChecks({ repoDir });
  if (reportPath) Object.assign(checks, nightChecks({ entries, repoDir, reportPath, testCommand: testCommand.split(' ') }));
  const result = await verifyLedger(entries, checks);
  if (json) {
    console.log(JSON.stringify(result));
  } else {
    for (const row of result.results) console.log(`${row.seq}  ${row.status}  ${row.kind}  ${row.detail}`);
    const { verified, failed, unchecked } = result.summary;
    if (!result.chain.ok) console.log(`chain BROKEN at ${result.chain.brokenAt}: ${result.chain.reason}`);
    console.log(`trust ${result.trust.toFixed(3)} (verified ${verified}, failed ${failed}, unchecked ${unchecked})`);
  }
  const failedAny = result.results.some((row) => row.status === 'failed');
  process.exitCode = !failedAny && result.chain.ok ? 0 : 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
