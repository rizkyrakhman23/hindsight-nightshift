// Pull-the-plug test you can run yourself: no keys, no Tirion, no GitHub, no SonarQube, any OS with Node 20+.
// The real supervisor (src/crew/supervisor.mjs) runs the offline crew (./crew.mjs) as a child process. As soon as the
// fix step is on disk, this script hard-kills the crew (SIGKILL, no warning) while it is in the middle of the check step.
// The supervisor starts it again, and the script then checks from the files alone that:
//   - the fix step was reused (stand-in Tirion ran exactly once),
//   - exactly one pull request was opened and merged,
//   - the job ended merged.
// Usage: node src/offline/plug.mjs [--run-dir <dir>]      (default: a new folder in the OS temp directory)
// Exit code 0 = PASS, 1 = FAIL. Writes <runDir>/plug-result.json.
// For the live test with the real Tirion, GitHub and SonarQube Cloud, see runs/plug1/.
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { supervise } from '../crew/supervisor.mjs';
import { slugOf } from '../crew/job.mjs';
import { countCalls, OFFLINE_JOB, readWorld } from './standins.mjs';

const CREW = fileURLToPath(new URL('./crew.mjs', import.meta.url));

function readResults(runDir) {
  try {
    return JSON.parse(readFileSync(join(runDir, 'jobs', slugOf(OFFLINE_JOB.key), 'results.json'), 'utf8'));
  } catch {
    return {};
  }
}

export function judge({ killed, results, events }) {
  const tirionRuns = countCalls(events, 'tirion', 'start');
  const prsOpened = countCalls(events, 'github', 'openPullRequest');
  const merges = countCalls(events, 'github', 'mergePullRequest');
  const fixStepReused = Boolean(killed) && JSON.stringify(results.fix) === killed.fixBefore;
  const verdict = results.decide?.verdict ?? null;
  const pass = Boolean(killed) && fixStepReused && tirionRuns === 1 && prsOpened === 1 && merges === 1 && verdict === 'merged';
  return { pass, tirionRuns, prsOpened, merges, fixStepReused, verdict };
}

export async function plugOffline({ runDir, delayMs = 1500, say = console.log, kill = (pid) => process.kill(pid, 'SIGKILL'), pollMs = 100 }) {
  mkdirSync(runDir, { recursive: true });
  let crewPid = null;
  let killed = null;
  const log = (line) => {
    const text = `[${new Date().toISOString()}] ${line}`;
    appendFileSync(join(runDir, 'supervisor.log'), `${text}\n`);
    say(`[supervisor] ${line}`);
    const m = line.match(/child pid=(\d+)/);
    if (m) crewPid = Number(m[1]);
  };

  const watch = setInterval(() => {
    if (killed || !crewPid) return;
    const results = readResults(runDir);
    if (!results.fix?.ok || results.check) return;
    killed = { at: new Date().toISOString(), pid: crewPid, stepsDone: Object.keys(results), fixBefore: JSON.stringify(results.fix) };
    say(`[plug]       PULLING THE PLUG: SIGKILL pid=${crewPid} while the check step is running (done: ${killed.stepsDone.join(', ')})`);
    kill(crewPid);
  }, pollMs);

  try {
    await supervise({ args: ['--run-dir', runDir, '--delay-ms', String(delayMs)], hours: 0.25, runDir, entry: CREW, restartDelayMs: 1000, log });
  } finally {
    clearInterval(watch);
  }

  const results = readResults(runDir);
  const events = readWorld(runDir);
  const verdict = judge({ killed, results, events });
  const report = {
    mode: 'offline stand-ins (Tirion, GitHub and SonarQube replaced; crew, Omega workflow and supervisor are the real code)',
    killedAt: killed?.at ?? null,
    killedPid: killed?.pid ?? null,
    job: OFFLINE_JOB.key,
    stepsDoneBeforeKill: killed?.stepsDone ?? [],
    ...verdict,
  };
  writeFileSync(join(runDir, 'plug-result.json'), `${JSON.stringify(report, null, 2)}\n`);
  return report;
}

function flag(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runDir = resolve(flag('run-dir') ?? mkdtempSync(join(tmpdir(), 'hindsight-plug-')));
  if (existsSync(join(runDir, 'jobs'))) { console.error(`${runDir} already holds a run; give a new --run-dir`); process.exit(2); }
  console.log('Hindsight pull-the-plug test, OFFLINE STAND-IN MODE');
  console.log('Tirion, GitHub and SonarQube are replaced by local stand-ins. The crew steps, the Omega workflow,');
  console.log('the checkpoint files and the supervisor are the real code. Live run with the real services: runs/plug1/.');
  console.log(`run folder: ${runDir}\n`);
  const r = await plugOffline({ runDir });
  console.log('\nResult');
  console.log(`  steps done before the kill : ${r.stepsDoneBeforeKill.join(', ') || '(no kill happened)'}`);
  console.log(`  fix step after restart     : ${r.fixStepReused ? 'reused from disk' : 'NOT reused'}`);
  console.log(`  stand-in Tirion runs       : ${r.tirionRuns} (must be 1)`);
  console.log(`  pull requests opened/merged: ${r.prsOpened}/${r.merges} (must be 1/1)`);
  console.log(`  job verdict                : ${r.verdict}`);
  console.log(`\n  ${r.pass ? 'PASS: resumed after the kill without redoing finished work' : 'FAIL'}\n`);
  process.exit(r.pass ? 0 : 1);
}
