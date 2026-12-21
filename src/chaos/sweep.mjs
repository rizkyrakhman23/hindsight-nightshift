/**
 * Chaos sweep orchestrator.
 *
 * Runs the scenario once cleanly to learn N checkpoints and baseline effects. For each kill point
 * (every checkpoint:1..N and for each node before/inside/after), spawns a child with that kill, waits
 * for it to die, then spawns a resume child (no kill) until it finishes. Records per-point results and
 * returns a durability matrix.
 *
 * Options: `only` (array of point names) restricts the sweep to those points; `onPoint(result, index, total)` is
 * called after every point so a CLI can print progress; `journal` (boolean, default false) turns on Omega's durable
 * tool journal: every child process (baseline, killed run and resume run) gets `OMEGA_TOOL_JOURNAL_DIR` pointing at
 * `<dir>/tool-journal`, so a resume can replay journaled tool calls instead of repeating them.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const CHILD = resolve(__dirname, 'child.mjs');
const TIMEOUT_MS = 60_000;

function tempDir(prefix) {
  const dir = join(tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function journalEnvFor(dir) {
  const journalDir = join(dir, 'tool-journal');
  mkdirSync(journalDir, { recursive: true });
  return { OMEGA_TOOL_JOURNAL_DIR: journalDir };
}

function readEffects(dir) {
  const f = join(dir, 'effects.jsonl');
  if (!existsSync(f)) return [];
  return readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

function countBySystem(effects) {
  const counts = {};
  for (const e of effects) counts[e.system] = (counts[e.system] || 0) + 1;
  return counts;
}

function countCheckpoints(dir) {
  const f = join(dir, 'checkpoints.jsonl');
  if (!existsSync(f)) return 0;
  return readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).length;
}

async function runChild(scenarioPath, dir, mode, resume = false, env = {}) {
  const args = [CHILD, scenarioPath, dir, mode];
  if (resume) args.push('resume');
  const child = spawn(process.execPath, args, { stdio: 'ignore', env: { ...process.env, ...env } });
  return new Promise((resolveExit) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolveExit({ code: null, signal: 'SIGKILL', timedOut: true });
    }, TIMEOUT_MS);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolveExit({ code, signal, timedOut: false });
    });
  });
}

export async function sweep({ scenarioPath, workRoot, only, onPoint, journal = false }) {
  const scenarioModule = await import(pathToFileURL(resolve(scenarioPath)).href);
  const scenario = scenarioModule.default;
  if (!scenario || !scenario.nodes || !scenario.expectedEffects) {
    throw new Error(`invalid scenario at ${scenarioPath}`);
  }

  // Baseline run to learn N and baseline effects. N is the number of checkpoints the child saved,
  // recorded one line per checkpoint in checkpoints.jsonl.
  const baselineDir = tempDir('chaos-baseline');
  await runChild(scenarioPath, baselineDir, 'run', false, journal ? journalEnvFor(baselineDir) : {});
  const N = countCheckpoints(baselineDir);
  const baselineEffects = countBySystem(readEffects(baselineDir));

  // Build kill point list.
  const points = [];
  for (let i = 1; i <= N; i += 1) points.push(`checkpoint:${i}`);
  for (const nodeId of scenario.nodes) {
    points.push(`before:${nodeId}`, `inside:${nodeId}`, `after:${nodeId}`);
  }

  const limited = Array.isArray(only) ? points.filter((p) => only.includes(p)) : points;
  const results = [];
  let exactlyOnce = 0;
  let atLeastOnce = 0;
  let failed = 0;
  let haltedSafe = 0;

  for (const point of limited) {
    const dir = tempDir('chaos-point');
    const pointEnv = journal ? journalEnvFor(dir) : {};
    // Spawn killed child.
    const killRes = await runChild(scenarioPath, dir, 'run', false, { CHAOS_KILL: point, ...pointEnv });
    const resultFile = join(dir, 'result.json');
    // Killed means the child did not exit cleanly and never wrote a result (Windows reports SIGKILL
    // with signal=null, so the signal cannot be trusted).
    const killed = killRes.code !== 0 && !existsSync(resultFile);

    // Read last checkpoint saved by killed child (before resume overwrites).
    let completedBeforeKill = [];
    const cpFile = join(dir, 'checkpoint.json');
    if (existsSync(cpFile)) {
      try {
        const cp = JSON.parse(readFileSync(cpFile, 'utf8'));
        completedBeforeKill = cp.checkpoint.completedNodeIds || [];
      } catch { /* ignore */ }
    }

    // Remove any stale result.json so the status below comes from the resume child.
    rmSync(resultFile, { force: true });

    // Spawn resume child (no kill); same journal directory as the killed run so it can replay the journal.
    const resumeRes = await runChild(scenarioPath, dir, 'run', true, pointEnv);
    let resumedStatus = 'error';
    let resumedSteps = [];
    let resumedError = null;
    if (existsSync(resultFile)) {
      try {
        const r = JSON.parse(readFileSync(resultFile, 'utf8'));
        resumedStatus = r.status;
        resumedSteps = r.steps || [];
        resumedError = r.error ?? null;
      } catch { /* ignore */ }
    }

    const effects = countBySystem(readEffects(dir));
    const duplicateEffects = {};
    for (const [sys, expected] of Object.entries(scenario.expectedEffects)) {
      const actual = effects[sys] || 0;
      if (actual > expected) duplicateEffects[sys] = actual - expected;
    }

    const reRanCompletedNodes = completedBeforeKill.filter((id) => resumedSteps.includes(id));

    let verdict;
    if (
      resumedStatus === 'failed' &&
      Object.keys(duplicateEffects).length === 0 &&
      typeof resumedError === 'string' &&
      /indeterminate/i.test(resumedError)
    ) {
      verdict = 'haltedSafe';
      haltedSafe += 1;
    } else if (resumedStatus !== 'succeeded') {
      verdict = 'failed';
      failed += 1;
    } else if (Object.keys(duplicateEffects).length === 0 && reRanCompletedNodes.length === 0) {
      verdict = 'exactlyOnce';
      exactlyOnce += 1;
    } else {
      verdict = 'atLeastOnce';
      atLeastOnce += 1;
    }

    const entry = {
      point,
      killed,
      resumedStatus,
      effects,
      duplicateEffects,
      reRanCompletedNodes,
      verdict,
      error: resumedError === null || resumedError === undefined ? null : String(resumedError).slice(0, 200),
    };
    results.push(entry);
    if (onPoint) onPoint(entry, results.length, limited.length);

    // Cleanup temp dir.
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  // Cleanup baseline.
  try { rmSync(baselineDir, { recursive: true, force: true }); } catch { /* ignore */ }

  return {
    scenario: scenario.id,
    generatedAt: new Date().toISOString(),
    journal: Boolean(journal),
    points: results,
    summary: { total: results.length, exactlyOnce, atLeastOnce, failed, haltedSafe },
  };
}
