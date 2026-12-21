import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPrompt, runTirion } from '../../src/crew/tirion.mjs';

function fakeSpawn({ stdoutLines = [], exitCode = 0 } = {}) {
  const calls = [];
  const spawn = (command, args, options) => {
    calls.push({ command, args, options });
    const stdoutHandlers = [];
    const handlers = {};
    const child = {
      stdout: {
        on(event, handler) {
          if (event === 'data') stdoutHandlers.push(handler);
          return child;
        },
        setEncoding() {
          return child;
        },
      },
      on(event, handler) {
        handlers[event] = handler;
        return child;
      },
    };
    queueMicrotask(() => {
      for (const line of stdoutLines) for (const handler of stdoutHandlers) handler(Buffer.from(`${line}\n`));
      handlers.close?.(exitCode);
    });
    return child;
  };
  return { spawn, calls };
}

test('runTirion parses the last stdout line as the result json', async () => {
  const { spawn, calls } = fakeSpawn({
    stdoutLines: ['log line one', '{"status":"completed","sessionId":"sess-1","modelSteps":4,"toolCalls":9,"inputTokens":1200,"outputTokens":340}', ''],
    exitCode: 0,
  });
  const result = await runTirion({ prompt: 'do the thing', cwd: 'C:/repo', model: 'qwen/test', spawn });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'completed');
  assert.equal(result.sessionId, 'sess-1');
  assert.equal(result.modelSteps, 4);
  assert.equal(result.toolCalls, 9);
  assert.equal(result.inputTokens, 1200);
  assert.equal(result.outputTokens, 340);
  assert.equal(result.error, null);
  assert.equal(result.exitCode, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'tirion');
  assert.deepEqual(calls[0].args, [
    '--prompt', 'do the thing',
    '--build-provider-profile', 'vllm',
    '--build-base-model', 'qwen/test',
    '--access', 'workspace',
    '--format', 'result-json',
    '--timeout', '900',
  ]);
  assert.equal(calls[0].options.cwd, 'C:/repo');
});

test('runTirion parses the real nested result-json shape', async () => {
  const line = '{"outcome":{"status":"completed"},"session_id":"sess-9","model_steps":25,"tools":{"calls":29},"usage":{"session":{"input_tokens":776500,"output_tokens":25758}},"error":null}';
  const { spawn } = fakeSpawn({ stdoutLines: [line], exitCode: 0 });
  const result = await runTirion({ prompt: 'p', cwd: '.', model: 'm', spawn });
  assert.equal(result.ok, true);
  assert.equal(result.sessionId, 'sess-9');
  assert.equal(result.modelSteps, 25);
  assert.equal(result.toolCalls, 29);
  assert.equal(result.inputTokens, 776500);
  assert.equal(result.outputTokens, 25758);
});

test('runTirion reports a failed status', async () => {
  const { spawn } = fakeSpawn({ stdoutLines: ['{"status":"failed","error":"model exploded"}'], exitCode: 1 });
  const result = await runTirion({ prompt: 'p', cwd: '.', model: 'm', spawn });
  assert.equal(result.ok, false);
  assert.equal(result.status, 'failed');
  assert.equal(result.error, 'model exploded');
  assert.equal(result.exitCode, 1);
});

test('runTirion never throws when stdout has no result json', async () => {
  const { spawn } = fakeSpawn({ stdoutLines: ['plain log output'], exitCode: 2 });
  const result = await runTirion({ prompt: 'p', cwd: '.', model: 'm', spawn });
  assert.deepEqual(result, { ok: false, status: null, sessionId: null, modelSteps: null, toolCalls: null, inputTokens: null, outputTokens: null, error: 'no result json', exitCode: 2 });
});

test('runTirion resolves when spawn itself throws', async () => {
  const result = await runTirion({ prompt: 'p', cwd: '.', model: 'm', spawn: () => { throw new Error('no tirion on PATH'); } });
  assert.equal(result.ok, false);
  assert.match(result.error, /no tirion on PATH/);
});

test('buildPrompt contains the issue key and the fix instruction', () => {
  const prompt = buildPrompt({
    issue: { key: 'K-1', rule: 'javascript:S112', message: 'Refactor this', line: 12 },
    file: 'src/crew/tirion.mjs',
    snippet: 'const x = 1;',
    rules: ['Keep diffs small', 'No new dependencies'],
  });
  assert.ok(prompt.includes('K-1'));
  assert.ok(prompt.includes('javascript:S112'));
  assert.ok(prompt.includes('Refactor this'));
  assert.ok(prompt.includes('src/crew/tirion.mjs:12'));
  assert.ok(prompt.includes('const x = 1;'));
  assert.ok(prompt.includes('smallest possible change'));
  assert.ok(prompt.includes('Print `JOB DONE` when finished.'));
  assert.ok(prompt.includes('- Keep diffs small'));
  assert.ok(prompt.includes('- No new dependencies'));
});