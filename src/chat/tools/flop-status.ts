// flop_status (FLOP public information; only destinations this site already uses; read-only).
import { tool } from 'ai';
import { z } from './schema';
import { createChain, FAUCET_URL } from '../../lib/flop/chain';
import { NETWORK } from '../../lib/flop/network';
import { GATEWAY_URL } from '../../lib/flop/gateway/client';
import { planckToFlop } from '../payment';
import { ToolRefusal } from './errors';
import { fetchTool, getJSON } from './http';
import type { ToolContext } from './types';

export async function flopStatus(
  topic: 'my_balance' | 'faucet' | 'models',
  opts: { address?: string; fetchImpl: typeof fetch; signal?: AbortSignal },
) {
  // Like the other tools, the balance (RPC) is also aborted after 8 seconds, stopped on abort, and its failures split by kind
  const guarded = ((input: RequestInfo | URL, init?: RequestInit) =>
    fetchTool(input instanceof Request ? input.url : String(input), opts.fetchImpl, opts.signal, {
      init,
    })) as typeof fetch;
  if (topic === 'my_balance') {
    if (!opts.address) throw new ToolRefusal('Not logged in.');
    const planck = await createChain(guarded).freeBalance(opts.address);
    return {
      address: opts.address,
      balanceFlop: planckToFlop(planck),
      note: `Test $FLOP on ${NETWORK.id}. Chat credits are separate.`,
    };
  }
  if (topic === 'faucet') {
    const b = await getJSON<Record<string, unknown>>(`${FAUCET_URL}/limits`, opts.fetchImpl, opts.signal);
    return { limits: b };
  }
  if (!NETWORK.credits) throw new ToolRefusal(`FLOP’s gateway can’t be used here on ${NETWORK.id} right now.`);
  const b = await getJSON<{
    data?: Array<{
      id?: string;
      per_request_limits?: unknown;
      supported_parameters?: string[];
      'x-flop'?: { capacity_tpm?: number; price_sources?: unknown[] };
    }>;
  }>(`${GATEWAY_URL}/v1/models`, opts.fetchImpl, opts.signal);
  return {
    models: (b.data ?? []).map((m) => ({
      id: m.id,
      limits: m.per_request_limits,
      tools: m.supported_parameters?.includes('tools') ?? false,
      capacityTokensPerMinute: m['x-flop']?.capacity_tpm,
      pricedMiners: m['x-flop']?.price_sources?.length,
    })),
    note: 'Catalog only. A model listed here may still fail to answer.',
  };
}

export const flopStatusTool = (ctx: ToolContext) =>
  tool({
    description: `Read live public FLOP Network ${NETWORK.id} information: my_balance (the user’s $FLOP balance), faucet (faucet limits)${NETWORK.credits ? ', models (models on FLOP’s gateway and their limits)' : ''}.`,
    inputSchema: z.object({
      topic: NETWORK.credits ? z.enum(['my_balance', 'faucet', 'models']) : z.enum(['my_balance', 'faucet']),
    }),
    execute: async ({ topic }, { toolCallId }) =>
      ctx.traced(
        toolCallId,
        'flop_status',
        topic,
        async () => ({
          value: await flopStatus(topic, { address: ctx.address, fetchImpl: ctx.fetchImpl, signal: ctx.signal }),
        }),
        'FLOP',
      ),
  });
