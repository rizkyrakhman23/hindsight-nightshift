// Runs the model proxy and the supervised night crew as one unit, started by Windows Task Scheduler so that the
// run does not depend on the desktop app or terminal it was set up from (the first night died with its parent app).
//   node scripts/night-task.mjs <config.json> [--preflight]
// config: { "runDir": "...", "hours": 6, "crewArgs": ["--repo", "...", ...] }
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(root);
const config = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const runDir = resolve(config.runDir);
mkdirSync(runDir, { recursive: true });
const log = (line) => appendFileSync(join(runDir, 'task.log'), `[${new Date().toISOString()}] ${line}\n`);

// Tirion and gh were set up from a packaged app, whose AppData writes land in a private folder. Point both tools at it.
const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
const env = { ...process.env };
for (const name of readdirSync(join(local, 'Packages')).filter((n) => n.startsWith('Claude_'))) {
  const cache = join(local, 'Packages', name, 'LocalCache');
  if (!env.TIRION_HOME && existsSync(join(cache, 'Local', 'Tirion', 'config', 'user-settings.toml'))) env.TIRION_HOME = join(cache, 'Local', 'Tirion');
  if (!env.GH_CONFIG_DIR && existsSync(join(cache, 'Roaming', 'GitHub CLI', 'hosts.yml'))) env.GH_CONFIG_DIR = join(cache, 'Roaming', 'GitHub CLI');
}
env.Path = [env.Path ?? env.PATH, join(local, 'Programs', 'tirion'), 'C:\\Program Files\\GitHub CLI'].join(';');

const modelUp = () => fetch('http://127.0.0.1:8000/v1/models', { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false);

let stopping = false;
let proxy = null;
function startProxy() {
  // The key is read at start and only ever passed through the child's environment.
  const key = JSON.parse(readFileSync(join(homedir(), '.local', 'share', 'opencode', 'auth.json'), 'utf8')).nvidia?.key;
  proxy = spawn(process.execPath, ['scripts/nim-proxy.mjs'], { env: { ...env, NIM_API_KEY: key }, stdio: 'ignore' });
  log(`proxy pid=${proxy.pid}`);
  proxy.on('exit', (code) => {
    if (stopping) return;
    log(`proxy exited code=${code}, restarting`);
    setTimeout(startProxy, 5000);
  });
}

if (!(await modelUp())) startProxy();
for (let i = 0; i < 20 && !(await modelUp()); i += 1) await new Promise((r) => setTimeout(r, 1000));

let code = 0;
if (process.argv.includes('--preflight')) {
  const check = (cmd, args) => {
    const r = spawnSync(cmd, args, { env, encoding: 'utf8', timeout: 120000 });
    return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ?? ''}`.trim().slice(-400) };
  };
  const result = {
    parentPid: process.ppid,
    tirionHome: env.TIRION_HOME ?? null,
    ghConfig: env.GH_CONFIG_DIR ?? null,
    model: await modelUp(),
    gh: check('gh', ['api', 'user', '--jq', '.login']),
    gitPush: check('git', ['-C', config.targetRepo, 'push', '--dry-run', 'origin', 'main']),
    tirion: check('tirion', ['--prompt', 'Reply with the single word READY.', '--build-provider-profile', 'vllm', '--build-base-model', 'qwen/qwen4-35b-a3b', '--access', 'workspace', '--format', 'result-json', '--timeout', '100']),
  };
  writeFileSync(join(runDir, 'preflight.json'), JSON.stringify(result, null, 2));
} else {
  log(`crew start hours=${config.hours}`);
  const crew = spawn(process.execPath, ['src/crew/supervisor.mjs', '--hours', String(config.hours), '--run-dir', runDir, ...config.crewArgs], { env, stdio: 'ignore' });
  code = await new Promise((done) => { crew.on('exit', (c) => done(c ?? 1)); crew.on('error', () => done(1)); });
  log(`crew exited code=${code}`);
}
stopping = true;
proxy?.kill();
process.exit(code);
