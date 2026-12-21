/**
 * Order-fulfilment scenario for chaos sweeps (recipe 39 adapted).
 *
 * Systems: warehouse (flaky first call), bank (idempotent charge keyed by orderId), courier (not deduped).
 * Expected effects after a successful run: `{ warehouse: 2, bank: 1, courier: 1 }` because warehouse's
 * first call always fails then retries (maxAttempts 3). Tools run in-process; the confirmation writer
 * is scripted (no live model).
 *
 * Kill semantics (from spec):
 * - `before:<nodeId>` kills before the tool body runs → no effect from that node.
 * - `inside:<nodeId>` kills after the effect line is written but before return → effect exists; resume re-runs the node.
 * - `after:<nodeId>` kills right after the tool body returned → same observable state as inside for this linear workflow.
 *
 * The bank charge is idempotent (checks existing effect for orderId) to satisfy "bank exactly once at every point".
 * The courier booking is not deduped here → at-least-once case for the matrix explainer.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { AgentWorkflowRunner, FileOmegaDurableTaskJournalStore, OmegaRuntime, ProviderRegistry, ToolRegistry, agentStep, defineWorkflow, inputStep, outputStep, tool, toolStep } from '@future-agi/omega-core';
import { scriptedModel } from '@future-agi/omega-core/testing';

const ORDER = { orderId: '7001', customer: 'Ada', sku: 'espresso-machine', quantity: 1, amountUsd: 249, address: '12 Harbour Road' };

function existsFile(p) { try { readFileSync(p); return true; } catch { return false; } }
function readEffects(dir) {
  const f = join(dir, 'effects.jsonl');
  if (!existsFile(f)) return [];
  return readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}
function appendEffect(dir, entry) {
  appendFileSync(join(dir, 'effects.jsonl'), JSON.stringify(entry) + '\n');
}
function saveCheckpoint(dir, event) {
  const tmp = join(dir, 'checkpoint.json.tmp');
  const dest = join(dir, 'checkpoint.json');
  writeFileSync(tmp, JSON.stringify({ workflowRunId: event.workflowRunId, checkpoint: event.checkpoint }));
  renameSync(tmp, dest);
}

const WRITER_TURNS = [
  (request) => {
    const facts = request.messages.findLast((m) => m.role === 'user').content;
    const [, customer, orderId, amount, chargeId, trackingId] =
      /for (\w+): order (\S+), charged \$(\S+) \((\S+)\), courier tracking (\S+)\./.exec(facts);
    return { content: `Hi ${customer}, order ${orderId} is confirmed. We charged $${amount} (${chargeId}) and your courier tracking number is ${trackingId}.` };
  },
];

export default {
  id: 'orders',
  nodes: ['check_stock', 'charge_card', 'book_courier'],
  expectedEffects: { warehouse: 2, bank: 1, courier: 1 },
  build(dir, hooks) {
    const model = scriptedModel({ id: 'scripted-confirmation-writer', turns: WRITER_TURNS });
    const writerSpec = {
      id: 'confirmation-writer',
      name: 'Confirmation writer',
      instructions: 'Write a two-sentence order confirmation for the customer from the facts you are given. Use every number exactly.',
      model: model.id,
      tools: [],
    };

    const checkStock = tool({
      name: 'check_stock',
      description: 'Ask the warehouse whether an item is in stock.',
      inputSchema: { sku: 'string', quantity: 'number' },
      execute: ({ sku, quantity }) => {
        hooks.beforeTool('check_stock');
        const earlier = readEffects(dir).filter((e) => e.system === 'warehouse').length;
        appendEffect(dir, { system: 'warehouse', op: 'check', nodeId: 'check_stock', attempt: earlier + 1 });
        if (earlier === 0) throw new Error('warehouse API returned 503');
        hooks.afterTool('check_stock');
        return { sku, quantity, inStock: true };
      },
    });

    const chargeCard = tool({
      name: 'charge_card',
      description: "Charge the customer's card.",
      inputSchema: { orderId: 'string', amountUsd: 'number' },
      execute: ({ orderId, amountUsd }) => {
        hooks.beforeTool('charge_card');
        const already = readEffects(dir).some((e) => e.system === 'bank' && e.orderId === orderId);
        if (!already) appendEffect(dir, { system: 'bank', op: 'charge', nodeId: 'charge_card', orderId, amountUsd });
        hooks.afterTool('charge_card');
        return { chargeId: `ch_${orderId}`, amountUsd };
      },
    });

    const bookCourier = tool({
      name: 'book_courier',
      description: 'Book a courier for the order.',
      inputSchema: { orderId: 'string', address: 'string' },
      execute: async ({ orderId, address }) => {
        hooks.beforeTool('book_courier');
        appendEffect(dir, { system: 'courier', op: 'book', nodeId: 'book_courier', orderId, idempotencyKey: `book-${orderId}` });
        hooks.afterTool('book_courier');
        return { trackingId: `trk_${orderId}`, address };
      },
    });

    const onEvent = (event) => {
      if (event.kind !== 'workflow.checkpointed') return;
      saveCheckpoint(dir, event);
      hooks.onCheckpoint(event);
    };

    const tools = new ToolRegistry();
    for (const def of [checkStock, chargeCard, bookCourier]) tools.register(def);
    const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry().register(model) });

    // Opt into Omega's durable tool journal when OMEGA_TOOL_JOURNAL_DIR names a directory, so a killed
    // run's journaled tool calls can be replayed by the resume instead of being repeated. The fixed runId
    // is the same in the killed and the resume run so the resume finds the journal entries.
    const journalDir = process.env.OMEGA_TOOL_JOURNAL_DIR;
    let journal = false;
    if (typeof journalDir === 'string' && journalDir !== '') {
      mkdirSync(journalDir, { recursive: true });
      journal = { store: new FileOmegaDurableTaskJournalStore(join(journalDir, 'journal.json')), runId: 'chaos-orders' };
    }

    const runner = new AgentWorkflowRunner({ runtime, agents: [writerSpec], onEvent, journal });

    const workflow = defineWorkflow({
      id: 'order-fulfilment',
      name: 'Order fulfilment',
      steps: [
        inputStep(),
        toolStep('check_stock', 'check_stock', { arguments: { sku: '{{input.sku}}', quantity: '{{input.quantity}}' }, retry: { maxAttempts: 3, backoffMs: 20 } }),
        toolStep('charge_card', 'charge_card', { arguments: { orderId: '{{input.orderId}}', amountUsd: '{{input.amountUsd}}' } }),
        toolStep('book_courier', 'book_courier', { arguments: { orderId: '{{input.orderId}}', address: '{{input.address}}' } }),
        agentStep('confirm', writerSpec, {
          input:
            'Write the confirmation for {{input.customer}}: order {{input.orderId}}, charged ${{nodes.charge_card.content.amountUsd}} ' +
            '({{nodes.charge_card.content.chargeId}}), courier tracking {{nodes.book_courier.content.trackingId}}.',
        }),
        outputStep('final', { inputFrom: 'nodes.confirm.content' }),
      ],
    }).workflow;

    return { runner, workflow, input: ORDER };
  },
};
