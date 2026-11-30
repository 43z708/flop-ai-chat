// crypto_price (CoinGecko public API; no key; per-IP rate limit; attribution is required).
import { tool } from 'ai';
import { z } from './schema';
import { ToolRefusal } from './errors';
import { getJSON } from './http';
import type { ToolContext } from './types';
import { NETWORK } from '../../lib/flop/network';

export async function cryptoPrice(coins: string[], currency: string, fetchImpl: typeof fetch, signal?: AbortSignal) {
  const vs = currency.toLowerCase();
  // Turn a name or symbol (e.g. BTC) into a CoinGecko ID. Use the first search result (ordered by market cap)
  const ids: Array<{ query: string; id?: string; name?: string; symbol?: string }> = [];
  for (const c of coins.slice(0, 3)) {
    const s = await getJSON<{ coins?: Array<{ id?: string; name?: string; symbol?: string }> }>(
      `https://api.coingecko.com/api/v3/search?${new URLSearchParams({ query: c })}`,
      fetchImpl,
      signal,
    );
    const hit = s.coins?.find((x) => typeof x.id === 'string');
    ids.push({ query: c, id: hit?.id, name: hit?.name, symbol: hit?.symbol });
  }
  const found = ids.filter((x): x is { query: string; id: string; name?: string; symbol?: string } =>
    Boolean(x.id && /^[a-z0-9-]{1,100}$/.test(x.id)),
  );
  if (found.length === 0) throw new ToolRefusal(`No coin found for ${coins.join(', ')}.`, 'not_found');
  const q = new URLSearchParams({
    ids: found.map((x) => x.id).join(','),
    vs_currencies: vs,
    include_24hr_change: 'true',
    include_last_updated_at: 'true',
  });
  const p = await getJSON<Record<string, Record<string, number>>>(
    `https://api.coingecko.com/api/v3/simple/price?${q}`,
    fetchImpl,
    signal,
  );
  return {
    prices: found.map((x) => {
      const row = p[x.id];
      const change = row?.[`${vs}_24h_change`];
      const updated = row?.last_updated_at;
      return {
        coin: x.name,
        symbol: x.symbol,
        price: row?.[vs],
        currency: vs.toUpperCase(),
        change24hPercent: change !== undefined ? Math.round(change * 100) / 100 : undefined,
        updatedAt: updated ? new Date(updated * 1000).toISOString() : undefined,
        url: `https://www.coingecko.com/en/coins/${x.id}`,
      };
    }),
    notFound: ids.filter((x) => !x.id).map((x) => x.query),
    source: 'Data provided by CoinGecko',
    note: `Market prices, not FLOP. There is no $FLOP token on markets yet; ${NETWORK.id} $FLOP has no value.`,
  };
}

export const cryptoPriceTool = (ctx: ToolContext) =>
  tool({
    description:
      'Get current market prices and 24-hour change of crypto assets such as BTC, ETH or SOL (up to 3 at once).',
    inputSchema: z.object({
      coins: z
        .array(z.string().min(1).max(40))
        .min(1)
        .max(3)
        .describe('Names or symbols, for example ["bitcoin", "ETH"]'),
      currency: z.string().min(3).max(4).optional().describe('Fiat currency code, default usd'),
    }),
    execute: async ({ coins, currency }, { toolCallId }) =>
      ctx.traced(toolCallId, 'crypto_price', coins.join(', '), async () => {
        const r = await cryptoPrice(
          coins,
          currency ?? (ctx.locale === 'ja' ? 'jpy' : 'usd'),
          ctx.fetchImpl,
          ctx.signal,
        );
        return { value: r, hits: r.prices.map((x) => ({ title: `${x.coin ?? x.symbol} (CoinGecko)`, url: x.url })) };
      }),
  });
