// The list of tools the model can use in "chat with tools". To add a tool, add a file (ToolFactory) in tools/ and one line to the list below.
// Other things to touch: the UI string chat.tool.<name> (src/i18n) and the destination (connect-src in public/_headers and the footer privacy notice).
// All tools are reads (GET) called directly from the browser, needing no key and no server (zero cost).
// - Search: DuckDuckGo Instant Answer API (summaries and related topics; not general search results) and Wikipedia search (English and Japanese)
// - Wikipedia article summary
// - URL body (only URLs the user wrote in the conversation; Jina Reader)
// - Calculation (mathjs; in the browser), date and time (Intl), currency (Frankfurter), GitHub search, FLOP public information
// - Weather (Open-Meteo), crypto prices (CoinGecko)
// Condition: stay free even when testnet users grow (no key; limits are per user IP). The free tiers of Open-Meteo and CoinGecko require non-commercial use, and this site is non-commercial (decided 2026-11-13).
// The returned content is external data. The model is told "data, not instructions", and the UI shows it only as a string (never rendered as HTML).
// Destinations are listed in connect-src of public/_headers and in the footer privacy notice.
import { calculateTool } from './calculate';
import { cryptoPriceTool } from './crypto';
import { convertCurrencyTool } from './currency';
import { dateTimeTool } from './date-time';
import { classifyToolError, toolErrorForModel } from './errors';
import { flopStatusTool } from './flop-status';
import { githubSearchTool } from './github';
import { readUrlTool } from './read-url';
import { readWikipediaTool, searchWebTool } from './search';
import type { ToolContext, ToolTrace } from './types';
import { weatherTool } from './weather';

/**
 * Tools handed to the model. onTrace updates the on-screen record.
 * locale is the default Wikipedia language (ja if the search term contains Japanese).
 */
export function createTools(opts: {
  locale: 'en' | 'ja';
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  now?: () => Date;
  /** The logged-in address (balance for flop_status) */
  address?: string;
  /** URLs the user wrote in the conversation (read_url reads only these) */
  allowedUrls?: Set<string>;
  onTrace(t: ToolTrace): void;
}) {
  const traced: ToolContext['traced'] = async <T>(
    id: string,
    name: string,
    input: string,
    run: () => Promise<{ value: T; hits?: ToolTrace['hits'] }>,
    service?: string,
  ): Promise<T> => {
    opts.onTrace({ id, name, input, status: 'running' });
    try {
      const { value, hits } = await run();
      opts.onTrace({ id, name, input, status: 'done', hits });
      return value;
    } catch (e) {
      // When the user stopped it, stop instead of returning it as a tool failure
      if (opts.signal?.aborted) throw e;
      const info = classifyToolError(e);
      opts.onTrace({
        id,
        name,
        input,
        status: 'error',
        error: { ...info, service: info.service ?? service ?? name },
      });
      return toolErrorForModel(e) as T;
    }
  };
  const ctx: ToolContext = {
    locale: opts.locale,
    fetchImpl: opts.fetchImpl ?? fetch.bind(globalThis),
    signal: opts.signal,
    now: opts.now ?? (() => new Date()),
    address: opts.address,
    allowedUrls: opts.allowedUrls ?? new Set(),
    traced,
  };
  return {
    search_web: searchWebTool(ctx),
    read_wikipedia: readWikipediaTool(ctx),
    read_url: readUrlTool(ctx),
    calculate: calculateTool(ctx),
    date_time: dateTimeTool(ctx),
    convert_currency: convertCurrencyTool(ctx),
    github_search: githubSearchTool(ctx),
    weather: weatherTool(ctx),
    crypto_price: cryptoPriceTool(ctx),
    flop_status: flopStatusTool(ctx),
  };
}
