// Offline crew: the real job workflow (src/crew/jobflow.mjs, real steps from src/crew/job.mjs, Omega checkpoints)
// on one stand-in mutant, with Tirion, GitHub and SonarQube replaced by the stand-ins in ./standins.mjs.
// Usage: node src/offline/crew.mjs --run-dir <dir> [--delay-ms 1500]
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runJobWorkflow } from '../crew/jobflow.mjs';
import { slugOf } from '../crew/job.mjs';
import { createStandIns, OFFLINE_JOB } from './standins.mjs';

export { OFFLINE_JOB };

export async function runOfflineCrew({ runDir, delayMs = 1500 }) {
  mkdirSync(runDir, { recursive: true });
  const log = (line) => appendFileSync(join(runDir, 'night.log'), `[${new Date().toISOString()}] ${line}\n`);
  const deps = createStandIns(runDir, { delayMs });
  const slug = slugOf(OFFLINE_JOB.key);
  const ctx = { baseBranch: 'main', branch: `hindsight/${slug}`, worktreeDir: join(runDir, 'worktree'), testCommand: ['node', '--test'], projectKey: 'offline', ghRepo: 'offline/standin' };
  log(`offline crew start pid=${process.pid} job=${OFFLINE_JOB.key}`);
  const out = await runJobWorkflow({ deps, ctx, job: OFFLINE_JOB, jobDir: join(runDir, 'jobs', slug) });
  log(`job-done key=${OFFLINE_JOB.key} verdict=${out.verdict}`);
  return out;
}

function flag(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runDir = flag('run-dir');
  if (!runDir) { console.error('usage: node src/offline/crew.mjs --run-dir <dir>'); process.exit(2); }
  const out = await runOfflineCrew({ runDir: resolve(runDir), delayMs: Number(flag('delay-ms', 1500)) });
  process.exit(out.verdict === 'merged' ? 0 : 1);
}
