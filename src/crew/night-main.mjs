// Entry point: wires the real world (git, gh, SonarQube Cloud, Tirion, state, ledger) into runNight.
// Usage: node src/crew/night-main.mjs --repo <clone> --gh-repo <owner/name> --project-key <key> --report <mutation.json>
//        --run-dir <dir> --hours <n> [--max-jobs n] [--model m] [--test-command "node --test test/test.js"]
import { appendFileSync, existsSync, mkdirSync, rmdirSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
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

// A fresh worktree has no node_modules; link the clone's one in (junction on Windows) so the tests can run there.
// The link is removed before the worktree is, so removing the worktree can never touch the real node_modules.
function withNodeModules(git, repoDir) {
  const source = join(repoDir, 'node_modules');
  return {
    ...git,
    addWorktree(branch, dir, base) {
      const result = git.addWorktree(branch, dir, base);
      if (result.code === 0 && existsSync(source) && !existsSync(join(dir, 'node_modules'))) symlinkSync(source, join(dir, 'node_modules'), 'junction');
      return result;
    },
    removeWorktree(dir) {
      try { rmdirSync(join(dir, 'node_modules')); } catch { /* no link */ }
      return git.removeWorktree(dir);
    },
  };
}

// If the model endpoint is down every job would fail in seconds and the whole backlog would be burnt: wait for it.
async function waitForModel(deadlineMs, log, url = process.env.MODEL_HEALTH_URL ?? 'http://127.0.0.1:8000/v1/models') {
  for (let waited = false; Date.now() < deadlineMs; waited = true) {
    const up = await fetch(url, { signal: AbortSignal.timeout(10000) }).then((r) => r.ok, () => false);
    if (up) return;
    if (!waited) log(`[${new Date().toISOString()}] model endpoint down, waiting`);
    await new Promise((r) => setTimeout(r, 15000));
  }
}

export async function main(argv) {
  const f = parseFlags(argv);
  for (const required of ['repo', 'gh-repo', 'project-key', 'report', 'run-dir']) {
    if (typeof f[required] !== 'string') throw new Error(`missing --${required}`);
  }
  const runDir = resolve(f['run-dir']);
  mkdirSync(runDir, { recursive: true });
  const logFile = join(runDir, 'night.log');
  const log = (line) => { console.log(line); appendFileSync(logFile, `${line}\n`); };
  const hours = Number(f.hours ?? 6);
  const model = f.model ?? 'qwen/qwen4-35b-a3b';
  const config = {
    repoDir: resolve(f.repo),
    ghRepo: f['gh-repo'],
    projectKey: f['project-key'],
    reportPath: resolve(f.report),
    runDir,
    testCommand: typeof f['test-command'] === 'string' ? f['test-command'].split(' ') : ['node', '--test', 'test/test.js'],
    baseBranch: 'main',
    deadlineMs: Date.now() + hours * 3600000,
    maxJobs: f['max-jobs'] ? Number(f['max-jobs']) : Infinity,
    jobTimeoutSec: Number(f['job-timeout'] ?? 1200),
    sonarTimeoutMs: Number(f['sonar-timeout-min'] ?? 15) * 60000,
    lintCommand: typeof f['lint-command'] === 'string' ? f['lint-command'].split(' ') : null,
    testFile: typeof f['test-file'] === 'string' ? f['test-file'] : 'test/test.js',
    hint: typeof f.hint === 'string' ? f.hint : '',
    model,
  };
  const deps = {
    tirion: {
      run: async (opts) => {
        await waitForModel(config.deadlineMs, log);
        return runTirion({ ...opts, model: opts.model ?? model });
      },
    },
    sonar: createSonar(),
    git: withNodeModules(createGitOps({ repoDir: config.repoDir }), config.repoDir),
    mutation,
    state: new NightState(join(runDir, 'state.json')),
    ledger: new Ledger(join(runDir, 'ledger.jsonl')),
    exec: (cmd, args, { cwd }) => {
      const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', shell: process.platform === 'win32', timeout: 300000 });
      return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? String(r.error ?? '') };
    },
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
