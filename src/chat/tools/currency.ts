// convert_currency (Frankfurter; European Central Bank reference rates; no key; CORS *).
import { tool } from 'ai';
import { z } from './schema';
import { ToolRefusal } from './errors';
import { getJSON } from './http';
import type { ToolContext } from './types';

export async function convertCurrency(
  amount: number,
  from: string,
  to: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
) {
  const q = new URLSearchParams({ base: from.toUpperCase(), symbols: to.toUpperCase() });
  const b = await getJSON<{ date?: string; rates?: Record<string, number> }>(
    `https://api.frankfurter.dev/v1/latest?${q}`,
    fetchImpl,
    signal,
  );
  const rate = b.rates?.[to.toUpperCase()];
  if (typeof rate !== 'number')
    throw new ToolRefusal(
      `No rate for ${from} to ${to}. Supported: major currencies such as USD, EUR, JPY, GBP, CNY (no crypto).`,
      'not_found',
    );
  return {
    amount,
    from: from.toUpperCase(),
    to: to.toUpperCase(),
    rate,
    result: Math.round(amount * rate * 1e4) / 1e4,
    date: b.date,
    source: 'European Central Bank reference rates (Frankfurter)',
  };
}

export const convertCurrencyTool = (ctx: ToolContext) =>
  tool({
    description:
      'Convert money between currencies with the latest European Central Bank reference rates (updated once a working day). Major fiat currencies only, no crypto.',
    inputSchema: z.object({ amount: z.number(), from: z.string().length(3), to: z.string().length(3) }),
    execute: async ({ amount, from, to }, { toolCallId }) =>
      ctx.traced(toolCallId, 'convert_currency', `${amount} ${from.toUpperCase()} → ${to.toUpperCase()}`, async () => ({
        value: await convertCurrency(amount, from, to, ctx.fetchImpl, ctx.signal),
      })),
  });
