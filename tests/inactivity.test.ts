// The silence limit on a chat answer (150 s between events): fake timers, fake streams, no real network.
// A user's "stop" must stay distinct from the limit (AbortError vs TimeoutError).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runAgent } from '../src/chat/agent';
import { createGateway } from '../src/lib/flop/gateway';
import { idleWatchdog, INACTIVITY_TIMEOUT_MS, isTimeoutError } from '../src/lib/flop/timeout';

const enc = new TextEncoder();
const sseLine = (o: unknown) => enc.encode(`data: ${JSON.stringify(o)}\n\n`);
const textChunk = (content: string) => ({
  id: 'c',
  object: 'chat.completion.chunk',
  created: 1,
  model: 'm',
  choices: [{ index: 0, delta: { content }, finish_reason: null }],
});

/** A gateway whose stream sends `first` and then goes silent until the request is aborted. */
function silentAfterFirst(first = 'Hello') {
  const controllers: Array<ReadableStreamDefaultController<Uint8Array>> = [];
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        controllers.push(c);
        c.enqueue(sseLine(textChunk(first)));
        init?.signal?.addEventListener('abort', () => c.error(init.signal?.reason), { once: true });
      },
    });
    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  }) as unknown as typeof fetch;
  return { fetchImpl, controllers };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('idleWatchdog', () => {
  it('is 150 s, aborts only after that much silence, and each touch restarts the count', async () => {
    expect(INACTIVITY_TIMEOUT_MS).toBe(150_000);
    const w = idleWatchdog(1000);
    await vi.advanceTimersByTimeAsync(900);
    w.touch();
    await vi.advanceTimersByTimeAsync(900);
    expect(w.signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(w.signal.aborted).toBe(true);
    expect(w.timedOut).toBe(true);
    expect(isTimeoutError(w.signal.reason)).toBe(true);
  });

  it('a stop from the caller is not a timeout, and stop() leaves no timer', async () => {
    const user = new AbortController();
    const w = idleWatchdog(1000, user.signal);
    user.abort();
    await vi.advanceTimersByTimeAsync(2000);
    expect(w.signal.aborted).toBe(true);
    expect(w.timedOut).toBe(false);
    const w2 = idleWatchdog(1000);
    w2.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('streamChat silence limit', () => {
  const run = (fetchImpl: typeof fetch, signal?: AbortSignal, onText = (_t: string) => {}) =>
    createGateway(fetchImpl).streamChat({
      bearer: 'sk',
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 10,
      signal,
      onText,
    });

  it('a stream that goes silent fails with TimeoutError after 150 s, keeping the text received so far on screen', async () => {
    const { fetchImpl } = silentAfterFirst();
    const seen: string[] = [];
    const p = run(fetchImpl, undefined, (t) => seen.push(t)).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(149_000);
    expect(seen).toEqual(['Hello']);
    let settled = false;
    void p.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_500);
    const err = await p;
    expect(isTimeoutError(err)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a chunk every 100 s keeps it alive past 150 s in total', async () => {
    const { fetchImpl, controllers } = silentAfterFirst();
    const seen: string[] = [];
    const p = run(fetchImpl, undefined, (t) => seen.push(t));
    await vi.advanceTimersByTimeAsync(100_000);
    controllers[0]?.enqueue(sseLine(textChunk(' there')));
    await vi.advanceTimersByTimeAsync(100_000);
    controllers[0]?.enqueue(enc.encode('data: [DONE]\n\n'));
    controllers[0]?.close();
    await expect(p).resolves.toMatchObject({ text: 'Hello there' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a stop by the user stays an abort, not a timeout', async () => {
    const { fetchImpl } = silentAfterFirst();
    const user = new AbortController();
    const p = run(fetchImpl, user.signal).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1000);
    user.abort();
    const err = await p;
    expect(isTimeoutError(err)).toBe(false);
    expect(user.signal.aborted).toBe(true);
  });
});

describe('runAgent silence limit', () => {
  const agent = (fetchImpl: typeof fetch, signal?: AbortSignal, inactivityMs?: number) =>
    runAgent({
      bearer: 'sk',
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 10,
      locale: 'en',
      fetchImpl,
      signal,
      inactivityMs,
      onText: () => {},
      onTools: () => {},
    });

  it('fails with TimeoutError (not a gateway error) after the silence limit', async () => {
    const { fetchImpl } = silentAfterFirst();
    const p = agent(fetchImpl).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(INACTIVITY_TIMEOUT_MS - 1000);
    let settled = false;
    void p.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    const err = await p;
    expect(isTimeoutError(err)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a stop by the user keeps the caller’s reason and is not reported as a timeout', async () => {
    const { fetchImpl } = silentAfterFirst();
    const user = new AbortController();
    const p = agent(fetchImpl, user.signal).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1000);
    user.abort();
    const err = await p;
    expect(isTimeoutError(err)).toBe(false);
    expect(err).toBeInstanceOf(DOMException);
    expect((err as DOMException).name).toBe('AbortError');
  });
});

describe('runAgent keeps going while a tool runs or a rate-limit wait is on (touch paths)', () => {
  const sseBody = (chunks: unknown[]) =>
    new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
  const base = { id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm' };

  it('a 100 s tool run, then a gateway that answers 429 after 100 s and a 65 s wait, is not cut: no gap passes 150 s', async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      if (calls === 1)
        return sseBody([
          {
            ...base,
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_1',
                      type: 'function',
                      function: { name: 'search_web', arguments: '{"query":"FLOP"}' },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
        ]);
      // The second request is limited once; the gateway says to wait 65 s
      if (calls === 2) {
        // slow to answer, then limited: the wait starts 100 s after the tool result, and the 429 itself is a sign of life
        await new Promise((r) => setTimeout(r, 100_000));
        return new Response('{}', { status: 429, headers: { 'retry-after': '65' } });
      }
      return sseBody([
        { ...base, choices: [{ index: 0, delta: { content: 'done' }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]);
    }) as unknown as typeof fetch;
    // The search tool answers after 100 s
    const toolFetch = (async () => {
      await new Promise((r) => setTimeout(r, 100_000));
      return new Response(JSON.stringify({ Heading: 'FLOP', AbstractText: 'x', AbstractURL: 'https://example.org' }), {
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    const waits: number[] = [];
    const p = runAgent({
      bearer: 'sk',
      model: 'm',
      messages: [{ role: 'user', content: 'FLOP?' }],
      maxTokens: 10,
      locale: 'en',
      fetchImpl,
      toolFetch,
      onWait: (s) => waits.push(s),
      onText: () => {},
      onTools: () => {},
    }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(400_000);
    const r = await p;
    expect(isTimeoutError(r)).toBe(false);
    expect(r).toMatchObject({ text: expect.stringContaining('done') as string });
    expect(waits).toEqual([65, 0]);
    expect(calls).toBe(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the same silence with no tool and no wait events is cut (the control for the test above)', async () => {
    const { fetchImpl } = silentAfterFirst();
    const p = runAgent({
      bearer: 'sk',
      model: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      maxTokens: 10,
      locale: 'en',
      fetchImpl,
      onText: () => {},
      onTools: () => {},
    }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(165_000);
    expect(isTimeoutError(await p)).toBe(true);
  });
});
