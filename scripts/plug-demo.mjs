// Pull-the-plug demo: watches a running crew, hard-kills it right after Tirion has finished a job's fix step, and then
// shows from the run's own files whether the restarted crew picked the job up without running Tirion again.
// Usage: node scripts/plug-demo.mjs <runDir>        (start the crew first, for example with scripts/night-task.mjs)
// Windows only (taskkill, tasklist). Writes <runDir>/plug-result.json.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const runDir = resolve(process.argv[2] ?? '');
if (!process.argv[2] || !existsSync(runDir)) {
  console.error('usage: node scripts/plug-demo.mjs <runDir>');
  process.exit(1);
}

const RED = '\x1b[41m\x1b[97m', GREEN = '\x1b[32m', YELLOW = '\x1b[33m', DIM = '\x1b[2m', BOLD = '\x1b[1m', RESET = '\x1b[0m';
const now = () => new Date().toISOString().slice(11, 19);
const say = (text, color = '', at = now()) => console.log(`${DIM}${at}${RESET} ${color}${text}${RESET}`);
// Log lines keep the time they were written, not the time this monitor read them.
const logged = (line) => line.match(/^\[\d{4}-\d\d-\d\dT(\d\d:\d\d:\d\d)/)?.[1] ?? now();
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const offsets = {};
function newLines(name) {
  const file = join(runDir, name);
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const lines = text.slice(offsets[name] ?? 0).split('\n').filter((l) => l.trim() !== '');
  offsets[name] = text.length;
  return lines;
}

function readResults(slug) {
  try {
    return JSON.parse(readFileSync(join(runDir, 'jobs', slug, 'results.json'), 'utf8'));
  } catch {
    return {};
  }
}

function newestJob() {
  const dir = join(runDir, 'jobs');
  if (!existsSync(dir)) return null;
  const jobs = readdirSync(dir).map((slug) => ({ slug, at: statSync(join(dir, slug)).mtimeMs }));
  return jobs.sort((a, b) => b.at - a.at)[0]?.slug ?? null;
}

function tirionPids() {
  const r = spawnSync('tasklist', ['/FI', 'IMAGENAME eq tirion.exe', '/FO', 'CSV', '/NH'], { encoding: 'utf8' });
  return new Set([...String(r.stdout).matchAll(/"tirion\.exe","(\d+)"/g)].map((m) => m[1]));
}

const describe = (name, result) => {
  if (result.reason === 'skipped') return 'skipped';
  if (name === 'fix') return `Tirion ${result.tirionStatus ?? ''} session=${result.tirion?.sessionId ?? '?'} steps=${result.tirion?.modelSteps ?? '?'}`;
  if (name === 'check') return result.ok ? 'replay: test passes on real code, fails with the mutant' : `rejected: ${result.reason}`;
  if (name === 'publish') return result.ok ? `pull request #${result.number}, commit ${String(result.sha).slice(0, 7)}` : result.reason;
  if (name === 'gate') return `SonarQube quality gate ${result.gateStatus ?? result.reason}`;
  if (name === 'decide') return result.verdict ?? result.reason ?? '';
  return result.ok ? 'ok' : result.reason ?? '';
};

process.title = 'Hindsight pull-the-plug';
console.log(`${BOLD}Hindsight: pull-the-plug test${RESET}  run=${runDir}`);
console.log('Plan: wait until Tirion has written a test, kill the whole crew process tree, let the supervisor restart it,');
console.log('and check that the job continues from the step after the fix, without a new Tirion run.\n');

const seenSteps = {};
const tirionSeen = new Map();
let crewPid = null;
let killed = null;
let fixBefore = null;
let target = null;

while (true) {
  for (const line of newLines('task.log')) say(`[launcher]   ${line.replace(/^\[[^\]]+\] /, '')}`, DIM, logged(line));
  for (const line of newLines('supervisor.log')) {
    const m = line.match(/child pid=(\d+)/);
    if (m) crewPid = m[1];
    say(`[supervisor] ${line.replace(/^\[[^\]]+\] /, '')}`, /exited code=(?!0$)|orphan/.test(line) ? YELLOW : '', logged(line));
  }
  for (const line of newLines('night.log')) say(`[crew]       ${line.replace(/^\[[^\]]+\] /, '')}`, line.includes('resume') ? GREEN + BOLD : '', logged(line));

  for (const pid of tirionPids()) {
    if (!tirionSeen.has(pid)) {
      tirionSeen.set(pid, Date.now());
      say(`[tirion]     agent process started pid=${pid}`, YELLOW);
    }
  }

  const slug = newestJob();
  if (slug) {
    const results = readResults(slug);
    for (const [name, result] of Object.entries(results)) {
      const id = `${slug}/${name}`;
      if (seenSteps[id]) continue;
      seenSteps[id] = true;
      say(`[step]       ${slug}  ${name.padEnd(7)} ${describe(name, result)}`, result.ok === false ? YELLOW : GREEN);
    }

    if (!killed && crewPid && results.fix?.ok && !results.decide) {
      target = slug;
      fixBefore = JSON.stringify(results.fix);
      await sleep(4000);
      console.log(`\n${RED}  PULLING THE PLUG: taskkill /F /T /PID ${crewPid}  (crew and every child process, no warning)  ${RESET}\n`);
      const r = spawnSync('taskkill', ['/F', '/T', '/PID', crewPid], { encoding: 'utf8' });
      killed = { at: new Date().toISOString(), pid: crewPid, job: slug, stepsDone: Object.keys(readResults(slug)), output: r.stdout.trim() };
      say(`[demo]       killed: ${killed.output.split('\n').length} process(es); steps already done: ${killed.stepsDone.join(', ')}`, YELLOW);
    }

    if (killed && target && readResults(target).decide) {
      const after = readResults(target);
      const killedAt = Date.parse(killed.at);
      const newTirion = [...tirionSeen.entries()].filter(([, at]) => at > killedAt).map(([pid]) => pid);
      const sameFix = JSON.stringify(after.fix) === fixBefore;
      const result = {
        killedAt: killed.at,
        killedPid: killed.pid,
        job: target,
        stepsDoneBeforeKill: killed.stepsDone,
        fixStepReused: sameFix,
        tirionProcessesStartedAfterKill: newTirion.length,
        verdict: after.decide.verdict ?? null,
        pullRequest: after.publish?.number ?? null,
      };
      writeFileSync(join(runDir, 'plug-result.json'), JSON.stringify(result, null, 2) + '\n');
      const pass = sameFix && newTirion.length === 0;
      console.log(`\n${BOLD}Result${RESET}`);
      console.log(`  steps done before the kill : ${killed.stepsDone.join(', ')}`);
      console.log(`  fix step after restart     : ${sameFix ? 'reused from disk, same Tirion session' : 'CHANGED'}`);
      console.log(`  Tirion runs after restart  : ${newTirion.length}`);
      console.log(`  job verdict                : ${result.verdict}${result.pullRequest ? ` (PR #${result.pullRequest})` : ''}`);
      console.log(`\n${pass ? GREEN + BOLD + '  PASS: resumed without redoing finished work' : RED + '  FAIL'}${RESET}\n`);
      break;
    }
  }
  await sleep(2000);
}
