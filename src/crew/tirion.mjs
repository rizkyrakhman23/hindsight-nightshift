import { spawn } from 'node:child_process';

const FIX_INSTRUCTION =
  "Fix only this issue with the smallest possible change. Do not touch other files. Do not edit tests unless the issue is in a test file. Run the project's tests. Print `JOB DONE` when finished.";

const EMPTY_RESULT = {
  ok: false,
  status: null,
  sessionId: null,
  modelSteps: null,
  toolCalls: null,
  inputTokens: null,
  outputTokens: null,
  error: null,
  exitCode: null,
};

function errorMessage(error) {
  return String(error?.message ?? error);
}

function parseResult(stdout, exitCode) {
  const lines = stdout.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
  const last = lines[lines.length - 1];
  let parsed = null;
  if (last !== undefined) {
    try {
      const candidate = JSON.parse(last);
      if (candidate !== null && typeof candidate === 'object' && !Array.isArray(candidate)) parsed = candidate;
    } catch {
      parsed = null;
    }
  }
  if (!parsed) return { ...EMPTY_RESULT, error: 'no result json', exitCode };
  // Real `tirion --format result-json` shape: outcome.status, session_id, model_steps, tools.calls, usage.session.*.
  // A flat shape (status, sessionId, ...) is accepted too.
  const status = parsed.outcome?.status ?? parsed.status ?? null;
  const pick = (...values) => values.find((value) => value !== undefined) ?? null;
  return {
    ok: status === 'completed',
    status,
    sessionId: pick(parsed.session_id, parsed.sessionId),
    modelSteps: pick(parsed.model_steps, parsed.modelSteps),
    toolCalls: pick(parsed.tools?.calls, parsed.toolCalls),
    inputTokens: pick(parsed.usage?.session?.input_tokens, parsed.inputTokens),
    outputTokens: pick(parsed.usage?.session?.output_tokens, parsed.outputTokens),
    error: parsed.error ?? null,
    exitCode,
  };
}

export function runTirion({ prompt, cwd, model, provider = 'vllm', timeoutSec = 900, spawn: spawnFn = spawn } = {}) {
  const args = [
    '--prompt',
    prompt,
    '--build-provider-profile',
    provider,
    '--build-base-model',
    model,
    '--access',
    'workspace',
    '--format',
    'result-json',
    '--timeout',
    String(timeoutSec),
  ];
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnFn('tirion', args, { cwd });
    } catch (error) {
      resolve({ ...EMPTY_RESULT, error: errorMessage(error) });
      return;
    }
    let stdout = '';
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    if (child.stdout && typeof child.stdout.on === 'function') {
      if (typeof child.stdout.setEncoding === 'function') child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stdout.on('error', () => {});
    }
    if (typeof child.on === 'function') {
      child.on('error', (error) => finish({ ...EMPTY_RESULT, error: errorMessage(error) }));
      child.on('close', (code) => finish(parseResult(stdout, code)));
    } else {
      finish({ ...EMPTY_RESULT, error: 'no result json' });
    }
  });
}

export function buildPrompt({ issue, file, snippet, rules = [] }) {
  const filePath = typeof file === 'string' ? file : file?.path ?? '';
  const fileLine = (typeof file === 'object' && file !== null ? file.line : undefined) ?? issue?.line ?? null;
  const location = fileLine === null || fileLine === undefined ? filePath : `${filePath}:${fileLine}`;
  const lines = [
    `Issue: ${issue.key}`,
    `Rule: ${issue.rule}`,
    `Message: ${issue.message}`,
    `File: ${location}`,
    '',
    'Snippet:',
    snippet ?? '',
    '',
    FIX_INSTRUCTION,
  ];
  if (rules.length > 0) lines.push('', 'Rules:', ...rules.map((rule) => `- ${rule}`));
  return lines.join('\n');
}