// A fetch that answers the AI SDK's OpenAI-compatible chat requests with direct-payment turns, so chat with tools
// (agent.ts) runs on a miner paid directly the same way it runs through the gateway. Nothing goes to the network
// from here: every request becomes one turn of the page's direct engine (hooks/useWalletRail.ts), which pays and
// verifies it. Each tool round trip is one more turn.
import type { DirectMessage, DirectToolCall } from '../lib/flop/direct/engine';

export interface DirectTurnRequest {
  messages: DirectMessage[];
  tools?: unknown[];
  maxTokens?: number;
  signal?: AbortSignal;
  /** The answer so far (the whole text each time) */
  onText: (full: string) => void;
}

export interface DirectTurnReply {
  text: string;
  toolCalls?: DirectToolCall[];
  finishReason?: string;
  promptTokens?: number;
  completionTokens?: number;
  /** SS58 address of the miner that answered */
  miner?: string;
}

const textOf = (content: unknown): string | null => {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .map((p: unknown) => (p && typeof p === 'object' && 'text' in p && typeof p.text === 'string' ? p.text : ''))
      .join('');
  return null;
};

const toolCallsOf = (v: unknown): DirectToolCall[] | undefined => {
  if (!Array.isArray(v)) return undefined;
  const out = v.flatMap((c: unknown): DirectToolCall[] => {
    if (!c || typeof c !== 'object') return [];
    const x = c as { id?: unknown; function?: { name?: unknown; arguments?: unknown } };
    if (typeof x.id !== 'string' || typeof x.function?.name !== 'string') return [];
    const args = typeof x.function.arguments === 'string' ? x.function.arguments : '{}';
    return [{ id: x.id, type: 'function', function: { name: x.function.name, arguments: args } }];
  });
  return out.length > 0 ? out : undefined;
};

/** The messages of an OpenAI-compatible request, as a direct turn takes them (unknown fields are dropped). */
export function directMessagesOf(body: unknown): DirectMessage[] {
  const list = body && typeof body === 'object' && 'messages' in body ? body.messages : undefined;
  if (!Array.isArray(list)) throw new Error('no messages');
  return list.map((m: unknown): DirectMessage => {
    const x = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
    const role = x.role === 'developer' ? 'system' : x.role;
    if (role !== 'system' && role !== 'user' && role !== 'assistant' && role !== 'tool')
      throw new Error('unknown message role');
    const calls = role === 'assistant' ? toolCallsOf(x.tool_calls) : undefined;
    return {
      role,
      content: textOf(x.content),
      ...(calls ? { tool_calls: calls } : {}),
      ...(role === 'tool' && typeof x.tool_call_id === 'string' ? { tool_call_id: x.tool_call_id } : {}),
    };
  });
}

const sse = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

/**
 * A fetch for the AI SDK's OpenAI-compatible provider. It does not stream until the turn has started answering, so a
 * failure before the first text (no miner, budget, signature refused) is thrown from fetch itself with its own type,
 * and the rail's fail() can name it.
 */
export function directChatFetch(turn: (r: DirectTurnRequest) => Promise<DirectTurnReply>): typeof fetch {
  return async (_input, init) => {
    const body: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : '{}');
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const messages = directMessagesOf(body);
    const tools = Array.isArray(b.tools) && b.tools.length > 0 ? (b.tools as unknown[]) : undefined;
    const max = typeof b.max_tokens === 'number' ? b.max_tokens : undefined;
    const enc = new TextEncoder();
    const chunk = (delta: Record<string, unknown>, finish: string | null = null, extra: Record<string, unknown> = {}) =>
      enc.encode(
        sse({
          id: 'direct',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta, finish_reason: finish }],
          ...extra,
        }),
      );

    let sent = '';
    let push: ((bytes: Uint8Array) => void) | undefined;
    const early: Uint8Array[] = [];
    const emit = (bytes: Uint8Array) => (push ? push(bytes) : early.push(bytes));
    let started!: () => void;
    const begun = new Promise<void>((r) => (started = r));
    const done = turn({
      messages,
      ...(tools ? { tools } : {}),
      ...(max !== undefined ? { maxTokens: max } : {}),
      ...(init?.signal ? { signal: init.signal } : {}),
      onText: (full) => {
        const d = full.slice(sent.length);
        sent = full;
        if (d) emit(chunk({ content: d }));
        started();
      },
    });
    // Wait for the first text or the end: a failure before any answer is thrown here
    await Promise.race([begun, done]);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const b0 of early) controller.enqueue(b0);
        push = (bytes) => controller.enqueue(bytes);
        done.then(
          (r) => {
            const rest = r.text.slice(sent.length);
            if (rest) controller.enqueue(chunk({ content: rest }));
            r.toolCalls?.forEach((c, index) =>
              controller.enqueue(
                chunk({
                  tool_calls: [
                    {
                      index,
                      id: c.id,
                      type: 'function',
                      function: { name: c.function.name, arguments: c.function.arguments },
                    },
                  ],
                }),
              ),
            );
            const finish = r.toolCalls?.length ? 'tool_calls' : r.finishReason === 'length' ? 'length' : 'stop';
            controller.enqueue(
              chunk({}, finish, {
                ...(r.miner ? { x_flop_receipt: { miner: r.miner } } : {}),
                usage: { prompt_tokens: r.promptTokens ?? 0, completion_tokens: r.completionTokens ?? 0 },
              }),
            );
            controller.enqueue(enc.encode('data: [DONE]\n\n'));
            controller.close();
          },
          (e: unknown) => controller.error(e),
        );
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
}
