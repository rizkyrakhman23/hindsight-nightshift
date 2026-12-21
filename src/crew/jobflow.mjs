// One mutant job as an Omega workflow. Each pipeline step is a tool node; its result is stored in
// <jobDir>/results.json, so a resumed run never repeats a finished step (the Omega journal is deliberately off:
// the Chaos Sweep showed it halts a run on an indeterminate step instead of resuming it).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentWorkflowRunner, OmegaRuntime, ProviderRegistry, ToolRegistry, defineWorkflow, inputStep, outputStep, tool, toolStep } from '@future-agi/omega-core';
import { scriptedModel } from '@future-agi/omega-core/testing';
import { STEP_ORDER, STEPS } from './job.mjs';

function writeAtomic(file, text) {
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

function loadResults(file) {
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

export async function runJobWorkflow({ deps, ctx, job, jobDir, steps = STEPS, order = STEP_ORDER }) {
  mkdirSync(jobDir, { recursive: true });
  const resultsFile = join(jobDir, 'results.json');
  const checkpointFile = join(jobDir, 'checkpoint.json');

  const tools = new ToolRegistry();
  for (const name of order) {
    tools.register(tool({
      name,
      description: `Night job step ${name}`,
      inputSchema: { key: 'string' },
      execute: async () => {
        const stored = loadResults(resultsFile);
        if (stored[name] !== undefined) return stored[name];
        let result;
        try {
          result = await steps[name](deps, ctx, job, stored);
        } catch (error) {
          result = { ok: false, reason: `exception: ${error?.message ?? error}` };
        }
        const fresh = loadResults(resultsFile);
        fresh[name] = JSON.parse(JSON.stringify(result ?? { ok: false, reason: 'no result' }));
        writeAtomic(resultsFile, JSON.stringify(fresh));
        return fresh[name];
      },
    }));
  }

  const model = scriptedModel({ id: 'none', turns: [() => ({ content: 'unused' })] });
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model) });
  const onEvent = (event) => {
    if (event.kind === 'workflow.checkpointed') {
      writeAtomic(checkpointFile, JSON.stringify({ workflowRunId: event.workflowRunId, checkpoint: event.checkpoint }));
    }
  };
  const runner = new AgentWorkflowRunner({ runtime, agents: [], onEvent, journal: false });
  const workflow = defineWorkflow({
    id: 'night-job',
    name: 'Night job',
    steps: [
      inputStep(),
      ...order.map((name) => toolStep(name, name, { arguments: { key: '{{input.key}}' } })),
      outputStep('final', { inputFrom: `nodes.${order[order.length - 1]}.content` }),
    ],
  }).workflow;

  const input = { key: job.key };
  if (existsSync(checkpointFile)) {
    const { checkpoint } = JSON.parse(readFileSync(checkpointFile, 'utf8'));
    await runner.resume(workflow, { input }, { checkpoint });
  } else {
    await runner.run(workflow, { input });
  }

  const results = loadResults(resultsFile);
  const decide = results[order[order.length - 1]];
  if (!decide || decide.verdict === undefined) return { verdict: 'rejected', reason: 'workflow incomplete', results };
  return { verdict: decide.verdict, reason: decide.reason ?? null, results };
}
