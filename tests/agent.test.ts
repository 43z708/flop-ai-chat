import { estimateTokenCount } from 'tokenx';
import { describe, expect, it } from 'vitest';
import { NETWORK } from '../src/lib/flop/network';
import { gatewayFetch, runAgent } from '../src/chat/agent';
import { plainText, searchDuckDuckGo, searchWikipedia, wikiLang } from '../src/chat/tools';
import { GatewayError, isGatewayTimeout, isNoAdmittedMiner } from '../src/lib/flop/gateway';
import { json } from './helpers';

const chunk = (delta: object, finish: string | null = null) => ({
  id: 'c',
  object: 'chat.completion.chunk',
  created: 1,
  model: 'qwen/qwen3-8b',
  choices: [{ index: 0, delta, finish_reason: finish }],
});
const usage = (p: number, o: number, cost: number, miner: string) => ({
  id: 'c',
  object: 'chat.completion.chunk',
  created: 1,
  model: 'qwen/qwen3-8b',
  choices: [],
  usage: { prompt_tokens: p, completion_tokens: o, total_tokens: p + o, cost_flop: cost },
  x_flop_receipt: { miner },
});
const sse = (chunks: unknown[]) =>
  new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  });

/** A gateway that calls search_web on the first request and answers on the second. */
function fakeGateway(
  bodies: Array<{ messages: Array<{ role: string; content: unknown }>; tools?: unknown[] }>,
  first?: Response,
) {
  let n = 0;
  return (async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    n++;
    if (n === 1 && first) return first;
    if (bodies.length === 1 || (first && bodies.length === 2))
      return sse([
        chunk({ role: 'assistant', content: '' }),
        chunk({
          tool_calls: [
            {
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'search_web', arguments: '{"query":"FLOP Network"}' },
            },
          ],
        }),
        chunk({}, 'tool_calls'),
        usage(100, 20, 0.5, '5A'),
      ]);
    return sse([
      chunk({ role: 'assistant', content: 'FLOP is ' }),
      chunk({ content: 'an inference market.' }),
      chunk({}, 'stop'),
      usage(300, 10, 1.25, '5B'),
    ]);
  }) as unknown as typeof fetch;
}

const toolFetch = (async (url: string) => {
  if (url.startsWith('https://api.duckduckgo.com/'))
    return json({
      Heading: 'FLOP',
      AbstractText: 'FLOP is a <b>network</b>.',
      AbstractURL: 'https://example.org/flop',
      RelatedTopics: [{ Text: 'Topic - more', FirstURL: 'javascript:alert(1)' }],
    });
  if (url.startsWith('https://en.wikipedia.org/w/api.php'))
    return json({
      query: {
        search: [
          { title: 'FLOP Network', snippet: 'a <span class="searchmatch">decentralized</span> market &amp; chain' },
        ],
      },
    });
  return json({}, { status: 404 });
}) as unknown as typeof fetch;

describe('runAgent (with search: round trips between the gateway and tools through the AI SDK)', () => {
  it('calls a tool, passes its result back and receives the answer. Cost is the sum over steps, the miner is the last reported', async () => {
    const bodies: Array<{ messages: Array<{ role: string; content: unknown }>; tools?: unknown[] }> = [];
    const traces: unknown[] = [];
    let requests = 0;
    const r = await runAgent({
      bearer: 'sk',
      model: 'qwen/qwen3-8b',
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'What is FLOP?' },
      ],
      maxTokens: 512,
      locale: 'en',
      fetchImpl: fakeGateway(bodies),
      toolFetch,
      onText: () => {},
      onTools: (t) => traces.push(t),
      takeSlot: async () => void requests++,
    });
    expect(r.text).toBe('FLOP is an inference market.');
    expect(r.costFlop).toBeCloseTo(1.75);
    expect(r.miner).toBe('5B');
    // The UI counts the first request when it sends. Only the second request, after the tool, waits for a slot
    expect(requests).toBe(1);
    expect(r.tools).toEqual([
      {
        id: 'call_1',
        name: 'search_web',
        input: 'FLOP Network',
        status: 'done',
        hits: [
          { title: 'FLOP', url: 'https://example.org/flop' },
          { title: 'FLOP Network', url: 'https://en.wikipedia.org/wiki/FLOP_Network' },
        ],
      },
    ]);
    // The second request carries the tool result as a tool message (a string with the tags removed)
    const toolMsg = bodies[1]!.messages.find((m) => m.role === 'tool')!;
    expect(String(toolMsg.content)).toContain('FLOP is a network.');
    expect(String(toolMsg.content)).not.toContain('javascript:');
    expect(bodies[0]!.messages[0]).toEqual({ role: 'system', content: 'sys' });
    expect((bodies[0]!.tools ?? []).length).toBe(10);
  });

  it('the gateway request shape (URL, method, headers, body fields) does not change when the AI SDK API changes', async () => {
    const requests: Array<{
      url: string;
      method?: string;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    }> = [];
    const spy = fakeGateway([]);
    await runAgent({
      bearer: 'sk-test',
      model: 'qwen/qwen3-8b',
      messages: [
        { role: 'system', content: 'You are FLOP chat.' },
        { role: 'user', content: 'What is FLOP?' },
      ],
      maxTokens: 512,
      promptTokens: 15872,
      locale: 'en',
      fetchImpl: (async (url: string, init: RequestInit) => {
        const headers: Record<string, string> = {};
        new Headers(init.headers).forEach((v, k) => (headers[k] = v));
        requests.push({ url, method: init.method, headers, body: JSON.parse(String(init.body)) });
        return spy(url, init);
      }) as unknown as typeof fetch,
      toolFetch,
      onText: () => {},
      onTools: () => {},
    });
    expect(requests).toHaveLength(2);
    for (const r of requests) {
      expect(r.url).toBe(`${NETWORK.gateway}/v1/chat/completions`);
      expect(r.method).toBe('POST');
      expect(r.headers['authorization']).toBe('Bearer sk-test');
      expect(r.headers['content-type']).toBe('application/json');
      expect(Object.keys(r.body)).toEqual([
        'model',
        'max_tokens',
        'messages',
        'tools',
        'tool_choice',
        'stream',
        'stream_options',
      ]);
      expect(r.body).toMatchObject({
        model: 'qwen/qwen3-8b',
        max_tokens: 512,
        tool_choice: 'auto',
        stream: true,
        stream_options: { include_usage: true },
      });
    }
    // The system text goes first, once, as a system message (not duplicated into the user turn)
    expect((requests[0]!.body['messages'] as Array<{ role: string }>).map((m) => m.role)).toEqual(['system', 'user']);
    expect((requests[1]!.body['messages'] as Array<{ role: string }>).map((m) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'tool',
    ]);
  });

  it('503 no admitted miner becomes a GatewayError that isNoAdmittedMiner recognizes', async () => {
    const fetchImpl = (async () =>
      json(
        { error: "no admitted miner for model 'qwen/qwen3-8b' and budget" },
        { status: 503 },
      )) as unknown as typeof fetch;
    const err = await runAgent({
      bearer: 'sk',
      model: 'qwen/qwen3-8b',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 512,
      locale: 'en',
      fetchImpl,
      onText: () => {},
      onTools: () => {},
    }).catch((e) => e);
    expect(err).toBeInstanceOf(GatewayError);
    expect(err.status).toBe(503);
    expect(isNoAdmittedMiner(err)).toBe(true);
  });
});

describe('gatewayFetch (on a 429 from the 2-per-minute limit, waits once and retries if the wait is short)', () => {
  it('waits and retries when Retry-After is within 65 seconds, returns the response as is when longer', async () => {
    const waits: number[] = [];
    const slept: number[] = [];
    let n = 0;
    const f = gatewayFetch({
      fetchImpl: (async () =>
        ++n === 1
          ? new Response('{}', { status: 429, headers: { 'retry-after': '20' } })
          : new Response('ok')) as unknown as typeof fetch,
      onWait: (s) => waits.push(s),
      sleep: async (ms) => void slept.push(ms),
    });
    expect((await f('https://x')).status).toBe(200);
    expect(waits).toEqual([20, 0]);
    expect(slept).toEqual([20_000]);

    const g = gatewayFetch({
      fetchImpl: (async () =>
        new Response('{}', { status: 429, headers: { 'retry-after': '3600' } })) as unknown as typeof fetch,
      sleep: async () => {},
    });
    expect((await g('https://x')).status).toBe(429);

    // FLOP does not expose Retry-After through CORS, so when it cannot be read, wait for the 2-per-minute window (60 seconds)
    const waited: number[] = [];
    let m = 0;
    const h = gatewayFetch({
      fetchImpl: (async () =>
        ++m === 1 ? new Response('{}', { status: 429 }) : new Response('ok')) as unknown as typeof fetch,
      sleep: async (ms) => void waited.push(ms),
    });
    expect((await h('https://x')).status).toBe(200);
    expect(waited).toEqual([60_000]);
  });
});

describe('tools (called directly from the browser, no key)', () => {
  it('stringifies the result and lets only https URLs through', async () => {
    const ddg = await searchDuckDuckGo('FLOP', toolFetch);
    expect(ddg).toEqual([
      { title: 'FLOP', snippet: 'FLOP is a network.', url: 'https://example.org/flop', source: 'duckduckgo' },
    ]);
    const wiki = await searchWikipedia('FLOP', 'en', toolFetch);
    expect(wiki[0]!.snippet).toBe('a decentralized market & chain');
    expect(plainText('<img src=x onerror=alert(1)>hi')).toBe('hi');
  });
  it('uses Japanese Wikipedia when the search term contains Japanese', () => {
    expect(wikiLang('東京タワー', 'en')).toBe('ja');
    expect(wikiLang('Tokyo Tower', 'ja')).toBe('ja');
    expect(wikiLang('Tokyo Tower', 'en')).toBe('en');
  });
});

describe('tools other than search', () => {
  it('calculator: converts units, and an expression cannot import functions', async () => {
    const { createTools } = await import('../src/chat/tools');
    const traces: Array<{ status: string }> = [];
    const tools = createTools({ locale: 'en', onTrace: (t) => traces.push(t) });
    const run = (expression: string) =>
      tools.calculate.execute!({ expression }, {
        toolCallId: expression,
        messages: [],
      } as never) as unknown as Promise<{ result?: string; error?: string }>;
    expect((await run('1.08^10 * 5000')).result).toBe('10794.624986364');
    expect((await run('120 km/h to m/s')).result).toBe('33.333333333333 m / s');
    expect((await run('import({x: 1})')).error).toMatch(/^Could not calculate/);
    expect((await run('evaluate("1+1")')).error).toMatch(/^Could not calculate/);
    // Do not allow big matrices (an instruction hidden in a tool result must not freeze the tab)
    expect((await run('ones(2000, 2000)')).error).toMatch(/^Could not calculate/);
    expect((await run('range(1, 3000000)')).error).toMatch(/^Could not calculate/);
    expect((await run('[1,2,3] * 2')).result).toBe('[2, 4, 6]');
  });

  it('date and time: time zones and day arithmetic; unknown time zones are refused', async () => {
    const { dateTime, ToolRefusal } = await import('../src/chat/tools');
    const now = new Date('2026-11-13T00:00:00Z');
    expect(dateTime({ now, timeZone: 'Asia/Tokyo', addDays: 3, locale: 'en' }).date).toBe('Monday, November 16, 2026');
    expect(() => dateTime({ now, timeZone: 'Mars/Base', locale: 'en' })).toThrow(ToolRefusal);
  });

  it('exchange rates: converts with the European Central Bank rates', async () => {
    const { convertCurrency } = await import('../src/chat/tools');
    const f = (async (url: string) => {
      expect(url).toBe('https://api.frankfurter.dev/v1/latest?base=USD&symbols=JPY');
      return json({ date: '2026-11-12', rates: { JPY: 159.7 } });
    }) as unknown as typeof fetch;
    expect(await convertCurrency(100, 'usd', 'jpy', f)).toMatchObject({
      result: 15970,
      rate: 159.7,
      date: '2026-11-12',
    });
  });

  it('read_url: reads only public https URLs the user wrote', async () => {
    const { readUrl, userUrls, ToolRefusal } = await import('../src/chat/tools');
    const allowed = userUrls(['これ要約して https://flop.network/docs。あと http://insecure.example']);
    expect([...allowed]).toEqual(['https://flop.network/docs']);
    const calls: string[] = [];
    const f = (async (url: string) => {
      calls.push(url);
      return new Response(
        'Title: FLOP Docs\n\nURL Source: https://flop.network/docs\n\nMarkdown Content:\nHello <b>world</b>',
      );
    }) as unknown as typeof fetch;
    expect(await readUrl('https://flop.network/docs', allowed, f)).toMatchObject({
      title: 'FLOP Docs',
      content: 'Hello <b>world</b>',
    });
    expect(calls).toEqual(['https://r.jina.ai/https://flop.network/docs']);
    // Do not read URLs the model chose on its own (a route that sends conversation content out)
    await expect(readUrl('https://evil.example/?q=secret', allowed, f)).rejects.toBeInstanceOf(ToolRefusal);
    await expect(readUrl('https://127.0.0.1/', new Set(['https://127.0.0.1/']), f)).rejects.toBeInstanceOf(ToolRefusal);
    expect(calls).toHaveLength(1);
  });

  it('GitHub: returns only https links', async () => {
    const { githubSearch } = await import('../src/chat/tools');
    const f = (async () =>
      json({
        items: [
          {
            full_name: 'flop-labs/network',
            html_url: 'https://github.com/flop-labs/network',
            description: 'FLOP <i>network</i>',
            stargazers_count: 42,
          },
          { full_name: 'x', html_url: 'javascript:1' },
        ],
      })) as unknown as typeof fetch;
    const r = await githubSearch('flop', 'repositories', f);
    expect(r).toEqual([
      {
        title: 'flop-labs/network',
        url: 'https://github.com/flop-labs/network',
        snippet: '★42 FLOP network (updated ?)',
      },
    ]);
  });
});

describe('weather and crypto (non-commercial free tier)', () => {
  it('weather: geocodes a place name and returns current conditions and a forecast; asks for an English place name when not found', async () => {
    const { weather, ToolRefusal } = await import('../src/chat/tools');
    const urls: string[] = [];
    const f = (async (url: string) => {
      urls.push(url);
      if (url.startsWith('https://geocoding-api.open-meteo.com/'))
        return json(
          url.includes('name=Tokyo')
            ? { results: [{ name: '東京都', country: '日本', latitude: 35.69, longitude: 139.69 }] }
            : {},
        );
      return json({
        timezone: 'Asia/Tokyo',
        current: { time: '2026-11-13T19:15', temperature_2m: 14.9, weather_code: 0 },
        daily: {
          time: ['2026-11-13'],
          temperature_2m_max: [18],
          temperature_2m_min: [9],
          precipitation_probability_max: [10],
          weather_code: [61],
        },
      });
    }) as unknown as typeof fetch;
    const w = await weather('Tokyo', 1, 'ja', f);
    expect(w).toMatchObject({
      place: '東京都, 日本',
      current: { temperatureC: 14.9, condition: 'clear sky' },
      daily: [{ maxC: 18, condition: 'light rain' }],
    });
    expect(w.source).toContain('Open-Meteo');
    expect(urls[1]).toContain('forecast_days=1');
    await expect(weather('東京', 1, 'ja', f)).rejects.toBeInstanceOf(ToolRefusal);
  });

  it('crypto: resolves a name or symbol to an ID and returns the price and 24-hour change with the source', async () => {
    const { cryptoPrice } = await import('../src/chat/tools');
    const f = (async (url: string) => {
      if (url.includes('/search?'))
        return json({ coins: url.includes('query=BTC') ? [{ id: 'bitcoin', name: 'Bitcoin', symbol: 'BTC' }] : [] });
      expect(url).toContain('ids=bitcoin');
      return json({ bitcoin: { jpy: 11078793, jpy_24h_change: -5.4818, last_updated_at: 1794564000 } });
    }) as unknown as typeof fetch;
    const r = await cryptoPrice(['BTC', 'nosuchcoin'], 'JPY', f);
    expect(r.prices).toEqual([
      {
        coin: 'Bitcoin',
        symbol: 'BTC',
        price: 11078793,
        currency: 'JPY',
        change24hPercent: -5.48,
        updatedAt: '2026-11-13T10:00:00.000Z',
        url: 'https://www.coingecko.com/en/coins/bitcoin',
      },
    ]);
    expect(r.notFound).toEqual(['nosuchcoin']);
    expect(r.source).toBe('Data provided by CoinGecko');
  });
});

describe('tool failures (rate limits and so on)', () => {
  it('reads the rate limit and wait time from Retry-After and GitHub x-ratelimit-*', async () => {
    const { httpError } = await import('../src/chat/tools');
    expect(httpError(new Response('', { status: 429, headers: { 'retry-after': '30' } }), 'r.jina.ai').info).toEqual({
      kind: 'rate_limited',
      service: 'r.jina.ai',
      status: 429,
      retryAfter: 30,
    });
    const now = 1_794_564_000_000;
    const gh = new Response('', {
      status: 403,
      headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(now / 1000 + 42) },
    });
    expect(httpError(gh, 'api.github.com', now).info).toMatchObject({ kind: 'rate_limited', retryAfter: 42 });
    expect(httpError(new Response('', { status: 503 }), 'api.coingecko.com').info).toEqual({
      kind: 'upstream',
      service: 'api.coingecko.com',
      status: 503,
    });
  });

  it('records the reason for the screen and tells the model not to call it for this question and to tell the user', async () => {
    const { createTools } = await import('../src/chat/tools');
    const traces: Array<{ status: string; error?: unknown }> = [];
    const limited = (async () =>
      new Response('{}', { status: 429, headers: { 'retry-after': '20' } })) as unknown as typeof fetch;
    const tools = createTools({ locale: 'en', fetchImpl: limited, onTrace: (t) => traces.push(t) });
    const out = (await tools.search_web.execute!({ query: 'x' }, {
      toolCallId: 'a',
      messages: [],
    } as never)) as unknown as { error: string };
    expect(traces.at(-1)).toMatchObject({
      status: 'error',
      error: { kind: 'rate_limited', service: 'api.duckduckgo.com', retryAfter: 20 },
    });
    expect(out.error).toContain('rate limit');
    expect(out.error).toContain('Do not call this tool again');
    expect(out.error).toContain('about 20 seconds');

    // A connection failure (CORS rejection, offline) is network
    const down = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const t2 = createTools({ locale: 'en', fetchImpl: down, onTrace: (t) => traces.push(t) });
    await t2.weather.execute!({ place: 'Tokyo', days: 1 }, { toolCallId: 'b', messages: [] } as never);
    expect(traces.at(-1)).toMatchObject({
      status: 'error',
      error: { kind: 'network', service: 'geocoding-api.open-meteo.com' },
    });
  });

  it('stops without returning a failure when the user aborts', async () => {
    const { createTools } = await import('../src/chat/tools');
    const ac = new AbortController();
    const f = (async () => {
      ac.abort();
      throw new DOMException('aborted', 'AbortError');
    }) as unknown as typeof fetch;
    const tools = createTools({ locale: 'en', fetchImpl: f, signal: ac.signal, onTrace: () => {} });
    await expect(
      tools.weather.execute!({ place: 'Tokyo', days: 1 }, { toolCallId: 'c', messages: [] } as never),
    ).rejects.toThrow();
  });

  it('cuts nothing under the limit; over it, drops old turns first, and only if still over trims the long result by the excess', async () => {
    const { fitStep } = await import('../src/chat/agent');
    const result = (value: unknown) => ({
      role: 'tool' as const,
      content: [
        {
          type: 'tool-result' as const,
          toolCallId: 'c1',
          toolName: 'read_url',
          output: { type: 'json' as const, value: value as never },
        },
      ],
    });
    const call = {
      role: 'assistant' as const,
      content: [{ type: 'tool-call' as const, toolCallId: 'c1', toolName: 'read_url', input: {} }],
    };
    const page = { content: 'word '.repeat(3_000) };
    const msgs = [
      { role: 'user' as const, content: 'old '.repeat(500) },
      { role: 'assistant' as const, content: 'old answer '.repeat(300) },
      { role: 'user' as const, content: 'summarize the page' },
      call,
      result(page),
    ];
    expect(fitStep(msgs, 100_000)).toBeUndefined();
    // Dropping old turns is enough, so the result is not trimmed
    const a = fitStep(msgs, 3_400)!;
    expect(a[0]).toEqual({ role: 'user', content: 'summarize the page' });
    expect(a.at(-1)).toBe(msgs.at(-1));
    // Still over: trim only the result (keep the current question)
    const b = fitStep(msgs, 1_500)!;
    expect(b[0]).toEqual({ role: 'user', content: 'summarize the page' });
    const out = (b.at(-1) as { content: Array<{ output: { type: string; value: string } }> }).content[0]!.output;
    expect(out.type).toBe('text');
    expect(out.value.endsWith("[truncated to fit the model's input limit]")).toBe(true);
    expect(estimateTokenCount(JSON.stringify(b))).toBeLessThan(1_700);
  });

  it('does not pass a failed tool to the next step, and makes the last step answer without tools', async () => {
    const bodies: Array<{ tools?: Array<{ function: { name: string } }> }> = [];
    let n = 0;
    const call = (name: string, args: string) =>
      sse([
        chunk({ tool_calls: [{ index: 0, id: `call_${n}`, type: 'function', function: { name, arguments: args } }] }),
        chunk({}, 'tool_calls'),
        usage(10, 5, 0.1, '5A'),
      ]);
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      n++;
      if (n === 1) return call('search_web', '{"query":"x"}');
      if (n === 2) return call('github_search', '{"query":"x"}');
      return sse([chunk({ content: 'Could not look it up right now.' }), chunk({}, 'stop'), usage(10, 5, 0.1, '5A')]);
    }) as unknown as typeof fetch;
    const limited = (async () => new Response('{}', { status: 429 })) as unknown as typeof fetch;
    const traces: Array<Array<{ name: string; status: string }>> = [];
    const r = await runAgent({
      bearer: 'sk',
      model: 'qwen/qwen3-8b',
      messages: [{ role: 'user', content: 'q' }],
      maxTokens: 512,
      locale: 'en',
      fetchImpl,
      toolFetch: limited,
      onText: () => {},
      onTools: (t) => traces.push(t),
    });
    const names = (i: number) => (bodies[i]!.tools ?? []).map((t) => t.function.name);
    expect(names(0)).toHaveLength(10);
    expect(names(1)).toHaveLength(9);
    expect(names(1)).not.toContain('search_web');
    expect(bodies[2]!.tools).toBeUndefined();
    expect(r.text).toBe('Could not look it up right now.');
    expect(r.tools.map((t) => [t.name, t.status, t.error?.kind])).toEqual([
      ['search_web', 'error', 'rate_limited'],
      ['github_search', 'error', 'rate_limited'],
    ]);
  });
});

describe('links in the answer (with search)', () => {
  it('makes only URLs the user wrote and URLs from tool results clickable', async () => {
    const { trustedLinks, normalizeUrl } = await import('../src/chat/links');
    const ok = trustedLinks(['これ読んで https://flop.network/docs。'], ['https://ja.wikipedia.org/wiki/FLOP']);
    expect(ok.has(normalizeUrl('https://flop.network/docs')!)).toBe(true);
    expect(ok.has(normalizeUrl('https://ja.wikipedia.org/wiki/FLOP')!)).toBe(true);
    // A link that puts conversation content in the query (could be made by an instruction hidden in a tool result) is not clickable
    expect(ok.has(normalizeUrl('https://flop.network/docs?d=secret')!)).toBe(false);
    expect(ok.has(normalizeUrl('https://evil.example/')!)).toBe(false);
  });
});

describe('code review findings (regression tests)', () => {
  it('fitStep: stops even when trimming cannot make it fit (no infinite loop)', async () => {
    const { fitStep } = await import('../src/chat/agent');
    const res = (id: string) => ({
      role: 'tool' as const,
      content: [
        {
          type: 'tool-result' as const,
          toolCallId: id,
          toolName: 'read_url',
          output: { type: 'json' as const, value: { c: 'word '.repeat(2000) } as never },
        },
      ],
    });
    const msgs = [{ role: 'user' as const, content: 'q' }, res('a'), res('b'), res('c')];
    const t0 = Date.now();
    const out = fitStep(msgs, 700)!;
    expect(Date.now() - t0).toBeLessThan(2_000);
    expect(out).toHaveLength(4);
  });

  it('runAgent: a stop is thrown as an abort (a partial answer is not treated as complete)', async () => {
    const ac = new AbortController();
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      const enc = new TextEncoder();
      const body = new ReadableStream({
        start(c) {
          c.enqueue(enc.encode(`data: ${JSON.stringify(chunk({ role: 'assistant', content: 'partial ' }))}\n\n`));
          setTimeout(() => ac.abort(), 20);
          init.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    }) as unknown as typeof fetch;
    const err = await runAgent({
      bearer: 'sk',
      model: 'qwen/qwen3-8b',
      messages: [{ role: 'user', content: 'q' }],
      maxTokens: 512,
      locale: 'en',
      signal: ac.signal,
      fetchImpl,
      onText: () => {},
      onTools: () => {},
    }).catch((e) => e);
    expect(err).toBeDefined();
    expect(ac.signal.aborted).toBe(true);
    expect(err?.text).toBeUndefined();
  });

  it('404 means not found and the tool is not removed (the input can be fixed and the tool called again)', async () => {
    const { httpError, isUnavailable, toolErrorForModel } = await import('../src/chat/tools');
    const e = httpError(new Response('', { status: 404 }), 'en.wikipedia.org');
    expect(e.info.kind).toBe('not_found');
    expect(isUnavailable(e.info)).toBe(false);
    expect(toolErrorForModel(e).error).toContain('retry once');
    expect(httpError(new Response('', { status: 422 }), 'api.github.com').info.kind).toBe('bad_input');
    expect(isUnavailable(httpError(new Response('', { status: 503 }), 'x').info)).toBe(true);
  });

  it('read_url: treats URLs with parentheses, and ones differing in a trailing / or case, as the same URL', async () => {
    const { readUrl, userUrls } = await import('../src/chat/tools');
    const allowed = userUrls([
      '(see https://en.wikipedia.org/wiki/Python_(programming_language)) and https://Example.com',
    ]);
    expect([...allowed]).toEqual([
      'https://en.wikipedia.org/wiki/Python_(programming_language)',
      'https://example.com/',
    ]);
    const f = (async () => new Response('Title: X\n\nMarkdown Content:\nok')) as unknown as typeof fetch;
    await expect(readUrl('https://example.com/', allowed, f)).resolves.toMatchObject({ content: 'ok' });
    await expect(
      readUrl('https://en.wikipedia.org/wiki/Python_(programming_language)', allowed, f),
    ).resolves.toMatchObject({ content: 'ok' });
  });

  it('flop_status: when the faucet does not respond, fails with the service name instead of hanging', async () => {
    const { createTools } = await import('../src/chat/tools');
    const traces: Array<{ status: string; error?: { kind: string; service?: string } }> = [];
    const down = (async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    const tools = createTools({ locale: 'en', fetchImpl: down, onTrace: (t) => traces.push(t) });
    await tools.flop_status.execute!({ topic: 'faucet' }, { toolCallId: 'f', messages: [] } as never);
    expect(traces.at(-1)).toMatchObject({
      status: 'error',
      error: { kind: 'network', service: new URL(NETWORK.faucet).host },
    });
  });
});

describe('parsing gateway failures (shared with gateway/errors.ts)', () => {
  it('turns failures wrapped by the AI SDK and mid-stream failures into the same GatewayError shape', async () => {
    const { APICallError } = await import('ai');
    const { toGatewayError } = await import('../src/chat/agent');
    const { streamErrorOf } = await import('../src/lib/flop/gateway');
    const wrapped = new APICallError({
      message: 'x',
      url: 'u',
      requestBodyValues: {},
      statusCode: 403,
      responseBody: JSON.stringify({ error: 'forbidden', reason: 'devnet_enrollment_expired', message: 'expired' }),
      responseHeaders: { 'retry-after': '30' },
    });
    expect(toGatewayError(wrapped)).toMatchObject({
      status: 403,
      code: 'devnet_enrollment_expired',
      message: 'expired',
      retryAfterSeconds: 30,
    });
    // A body with only a reason
    const reasonOnly = new APICallError({
      message: 'x',
      url: 'u',
      requestBodyValues: {},
      statusCode: 503,
      responseBody: JSON.stringify({ reason: 'overloaded' }),
    });
    expect(toGatewayError(reasonOnly)).toMatchObject({ status: 503, code: 'overloaded' });
    expect(streamErrorOf({ error: { code: 'broker_failed', message: 'm' }, retry_after: 5 })).toMatchObject({
      status: 200,
      code: 'broker_failed',
      retryAfterSeconds: 5,
    });
    expect(streamErrorOf({ choices: [] } as never)).toBeUndefined();
  });
});

describe('gateway timeout (524 after about 125 seconds when no miner can respond; issue #397)', () => {
  it('524 is a timeout regardless of the wait. 502 and 504 are not included (no basis; some fail fast)', () => {
    expect(isGatewayTimeout(new GatewayError(524, 'http_524', ''), 1_000)).toBe(true);
    for (const s of [502, 504]) expect(isGatewayTimeout(new GatewayError(s, `http_${s}`, ''), 1_000)).toBe(false);
  });
  it('a 524 from an upstream proxy has no CORS headers and looks like a network failure, so a network failure after waiting 100+ seconds is also a timeout', () => {
    expect(isGatewayTimeout(new TypeError('Failed to fetch'), 125_000)).toBe(true);
    expect(isGatewayTimeout(new GatewayError(0, 'http_0', ''), 125_000)).toBe(true);
    expect(isGatewayTimeout(new TypeError('Failed to fetch'), 5_000)).toBe(false);
  });
  it('a failure the gateway answered clearly is not a timeout, however long the wait', () => {
    expect(
      isGatewayTimeout(new GatewayError(503, 'provider_error', 'no valid miner-signed standing offer'), 113_000),
    ).toBe(false);
    expect(isGatewayTimeout(new GatewayError(401, 'api_key_expired', ''), 125_000)).toBe(false);
  });
});
