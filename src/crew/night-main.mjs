// Entry point: wires the real world (git, gh, SonarQube Cloud, Tirion, state, ledger) into runNight.
// Usage: node src/crew/night-main.mjs --repo <clone> --gh-repo <owner/name> --project-key <key> --report <mutation.json>
//        --run-dir <dir> --hours <n> [--max-jobs n] [--model m] [--test-command "node --test test/test.js"]
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Ledger } from '../ledger.mjs';
import { createGitOps } from './gitops.mjs';
import { createSonar } from './sonar.mjs';
import { NightState } from './state.mjs';
import { runTirion } from './tirion.mjs';
import * as mutation from './mutation.mjs';
import { runNight } from './night.mjs';

export function parseFlags(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) continue;
    const next = argv[i + 1];
    out[argv[i].slice(2)] = next === undefined || next.startsWith('--') ? true : (i += 1, next);
  }
  return out;
}

export async function main(argv) {
  const f = parseFlags(argv);
  for (const required of ['repo', 'gh-repo', 'project-key', 'report', 'run-dir']) {
    if (typeof f[required] !== 'string') throw new Error(`missing --${required}`);
  }
  const runDir = f['run-dir'];
  mkdirSync(runDir, { recursive: true });
  const logFile = join(runDir, 'night.log');
  const log = (line) => { console.log(line); appendFileSync(logFile, `${line}\n`); };
  const hours = Number(f.hours ?? 6);
  const model = f.model ?? 'qwen/qwen4-35b-a3b';
  const config = {
    repoDir: f.repo,
    ghRepo: f['gh-repo'],
    projectKey: f['project-key'],
    reportPath: f.report,
    runDir,
    testCommand: typeof f['test-command'] === 'string' ? f['test-command'].split(' ') : ['node', '--test', 'test/test.js'],
    baseBranch: 'main',
    deadlineMs: Date.now() + hours * 3600000,
    maxJobs: f['max-jobs'] ? Number(f['max-jobs']) : Infinity,
    model,
  };
  const deps = {
    tirion: { run: (opts) => runTirion({ ...opts, model: opts.model ?? model }) },
    sonar: createSonar(),
    git: createGitOps({ repoDir: config.repoDir }),
    mutation,
    state: new NightState(join(runDir, 'state.json')),
    ledger: new Ledger(join(runDir, 'ledger.jsonl')),
    now: () => Date.now(),
    log,
  };
  log(`[${new Date().toISOString()}] night-main start hours=${hours} repo=${config.ghRepo}`);
  const result = await runNight(config, deps);
  log(`[${new Date().toISOString()}] night-main end ${JSON.stringify(result)}`);
  return result;
}

if (import.meta.url === `file:///${(process.argv[1] ?? "").replace(/\\/g, '/')}`) {
  main(process.argv.slice(2)).then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
}
