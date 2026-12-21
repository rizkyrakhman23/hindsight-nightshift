// Supervisor: runs the night crew as a child process and starts it again whenever it dies
// (crash, SIGKILL, power loss followed by relaunch), until the run's wall-clock deadline passes.
// Every restart is logged with its exit code, so the run log shows the pull-the-plug recoveries.
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') || argv[i + 1] === undefined ? true : argv[++i];
  }
  return out;
}

export function supervise({ args, hours, runDir, entry, spawnFn = spawn, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), restartDelayMs = 5000, log }) {
  mkdirSync(runDir, { recursive: true });
  const write = log ?? ((line) => { const text = `[${new Date(now()).toISOString()}] ${line}`; console.log(text); appendFileSync(join(runDir, 'supervisor.log'), `${text}\n`); });
  const deadline = now() + hours * 3600000;
  return (async () => {
    let restarts = 0;
    for (;;) {
      const remainingHours = (deadline - now()) / 3600000;
      if (remainingHours <= 0.01) { write(`deadline reached restarts=${restarts}`); return { restarts, reason: 'deadline' }; }
      const childArgs = [entry, ...args, '--hours', String(remainingHours)];
      write(`start child restarts=${restarts} remainingHours=${remainingHours.toFixed(3)}`);
      const code = await new Promise((resolve) => {
        const child = spawnFn(process.execPath, childArgs, { stdio: 'inherit' });
        write(`child pid=${child.pid}`);
        child.on('exit', (c, s) => resolve(c ?? `signal:${s}`));
        child.on('error', () => resolve('spawn-error'));
      });
      write(`child exited code=${code}`);
      if (code === 0) { write('child finished normally'); return { restarts, reason: 'finished' }; }
      restarts += 1;
      await sleep(restartDelayMs);
    }
  })();
}

if (import.meta.url === `file:///${(process.argv[1] ?? "").replace(/\\/g, '/')}`) {
  const flags = parseArgs(process.argv.slice(2));
  const hours = Number(flags.hours ?? 6);
  const runDir = flags['run-dir'];
  const passthrough = [];
  for (const [k, v] of Object.entries(flags)) if (k !== 'hours') passthrough.push(`--${k}`, ...(v === true ? [] : [String(v)]));
  const entry = new URL('./night-main.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
  await supervise({ args: passthrough, hours, runDir, entry });
}
