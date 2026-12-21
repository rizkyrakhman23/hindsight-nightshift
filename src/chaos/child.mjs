#!/usr/bin/env node
/**
 * Child process runner for chaos sweeps.
 *
 * Usage: node src/chaos/child.mjs <scenarioPath> <dir> <mode> [resume]
 * - <scenarioPath>: path to scenario module (default export has build(dir, hooks)).
 * - <dir>: working directory for effects.jsonl, checkpoint.json, result.json.
 * - <mode>: informational label; "run" for fresh run, "resume" if resume arg given.
 * - [resume]: optional; if present, loads dir/checkpoint.json and calls runner.resume(...).
 *
 * Kill modes come from env CHAOS_KILL:
 * - checkpoint:<n> kills after the n-th checkpoint was saved in this process.
 * - before:<nodeId> kills before that tool body runs (via registry wrap).
 * - inside:<nodeId> kills after the effect line written but before return (via hooks.afterTool).
 * - after:<nodeId> kills right after the tool body returned (via registry wrap).
 * No CHAOS_KILL means no kill.
 *
 * On clean finish writes dir/result.json { status, steps: [nodeIds that ran in this process] } and exits 0.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , scenarioPathArg, dirArg, modeArg, resumeArg] = process.argv;
if (!scenarioPathArg || !dirArg || !modeArg) {
  console.error('usage: node src/chaos/child.mjs <scenarioPath> <dir> <mode> [resume]');
  process.exit(1);
}
const scenarioPath = resolve(scenarioPathArg);
// The sweep only ever hands out scratch directories, so only the folder name is taken from the command line.
function scratchDir(arg) {
  const name = basename(arg);
  if (!/^[\w-]+$/.test(name)) throw new Error(`invalid work directory name: ${name}`);
  return join(tmpdir(), name);
}
const dir = scratchDir(dirArg);
const isResume = resumeArg === 'resume' || modeArg === 'resume';
const killMode = process.env.CHAOS_KILL || null;

function killSelf() {
  process.kill(process.pid, 'SIGKILL');
}

async function main() {
  const scenarioModule = await import(pathToFileURL(scenarioPath).href);
  const scenario = scenarioModule.default;
  if (!scenario || typeof scenario.build !== 'function') {
    throw new Error(`scenario at ${scenarioPath} must default-export { id, nodes, expectedEffects, build(dir, hooks) }`);
  }

  let checkpointCount = 0;
  const hooks = {
    onCheckpoint(event) {
      checkpointCount += 1;
      appendFileSync(
        join(dir, 'checkpoints.jsonl'),
        JSON.stringify({
          n: checkpointCount,
          phase: event.checkpoint.phase,
          superstep: event.checkpoint.superstep,
        }) + '\n',
      );
      if (killMode === `checkpoint:${checkpointCount}`) killSelf();
    },
    beforeTool(nodeId) {
      if (killMode === `before:${nodeId}`) killSelf();
    },
    afterTool(nodeId) {
      if (killMode === `inside:${nodeId}`) killSelf();
    },
  };

  const { runner, workflow, input } = scenario.build(dir, hooks);

  // Registry wraps for before: and after: kills.
  if (killMode) {
    const tools = runner.runtime.tools;
    if (killMode.startsWith('before:')) {
      const nodeId = killMode.slice('before:'.length);
      const def = tools.get(nodeId);
      if (!def) throw new Error(`tool ${nodeId} not found in registry for before: kill`);
      const original = def.execute;
      def.execute = (inp, ctx) => {
        killSelf();
        return original(inp, ctx);
      };
    } else if (killMode.startsWith('after:')) {
      const nodeId = killMode.slice('after:'.length);
      const def = tools.get(nodeId);
      if (!def) throw new Error(`tool ${nodeId} not found in registry for after: kill`);
      const original = def.execute;
      def.execute = async (inp, ctx) => {
        const result = await original(inp, ctx);
        killSelf();
        return result;
      };
    }
  }

  let out;
  let carried = new Set();
  if (isResume) {
    const cpFile = join(dir, 'checkpoint.json');
    if (!existsSync(cpFile)) throw new Error(`resume requested but ${cpFile} does not exist`);
    const { checkpoint } = JSON.parse(readFileSync(cpFile, 'utf8'));
    carried = new Set(checkpoint.completedNodeIds);
    out = await runner.resume(workflow, { input: checkpoint.state.input }, { checkpoint });
  } else {
    out = await runner.run(workflow, { input });
  }

  const ranHere = out.steps.filter((s) => !carried.has(s.nodeId)).map((s) => s.nodeId);
  const result = { status: out.status, steps: ranHere };
  if (out.status !== 'succeeded') {
    const failedStep = out.steps.find((s) => s.status === 'failed');
    if (failedStep && typeof failedStep.error === 'string' && failedStep.error) {
      result.error = failedStep.error;
    } else if (out.error !== undefined && out.error !== null) {
      result.error = String(out.error);
    } else {
      result.error = null;
    }
  }
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result));
}

main().catch((err) => {
  console.error(err.message || String(err));
  process.exit(1);
});
