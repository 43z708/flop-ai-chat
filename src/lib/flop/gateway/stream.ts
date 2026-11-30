// Reading the inference response (SSE) and separating <think>. The response body is data the model wrote and is never interpreted as HTML.
import { GatewayError, streamErrorOf } from './errors';

export interface StreamResult {
  text: string;
  finishReason?: string;
  /** SS58 of the miner that the gateway reported as having processed the request */
  miner?: string;
  /** Cost of that turn (FLOP). As reported by the gateway; not independently verified */
  costFlop?: number;
  promptTokens?: number;
  completionTokens?: number;
}

/** Yield the data field of the SSE stream one event at a time */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body
    .pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>)
    .getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += value;
    let idx: number;
    while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx).replace(/^\r?\n\r?\n/, '');
      const data = raw
        .split(/\r?\n/)
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).replace(/^ /, ''))
        .join('\n');
      if (data) yield data;
    }
    if (done) break;
  }
}

export async function readChatStream(
  body: ReadableStream<Uint8Array>,
  onText: (fullText: string) => void,
  /** Called for every event that arrives (the inactivity timer restarts on it) */
  onActivity?: () => void,
): Promise<StreamResult> {
  const out: StreamResult = { text: '' };
  for await (const data of sseData(body)) {
    onActivity?.();
    if (data === '[DONE]') return out;
    let chunk: {
      choices?: Array<{ delta?: { content?: string }; finish_reason?: string | null }>;
      x_flop_receipt?: { miner?: string };
      usage?: { cost_flop?: number; prompt_tokens?: number; completion_tokens?: number };
      error?: string | { code?: string; message?: string };
      message?: string;
      retry_after?: number;
    };
    try {
      chunk = JSON.parse(data) as typeof chunk;
    } catch {
      // Skip data that cannot be read as JSON
      continue;
    }
    const failed = streamErrorOf(chunk);
    if (failed) throw failed;
    const choice = chunk.choices?.[0];
    if (choice?.delta?.content) {
      out.text += choice.delta.content;
      onText(out.text);
    }
    if (choice?.finish_reason) out.finishReason = choice.finish_reason;
    if (chunk.x_flop_receipt?.miner) out.miner = chunk.x_flop_receipt.miner;
    if (typeof chunk.usage?.cost_flop === 'number') out.costFlop = chunk.usage.cost_flop;
    if (typeof chunk.usage?.prompt_tokens === 'number') out.promptTokens = chunk.usage.prompt_tokens;
    if (typeof chunk.usage?.completion_tokens === 'number') out.completionTokens = chunk.usage.completion_tokens;
  }
  throw new GatewayError(0, 'interrupted', 'stream ended without [DONE]');
}

/**
 * Separate <think>…</think> returned by qwen3 and similar from the body. Search-enabled chat produces thinking at every step, so combine however many there are.
 * Treat as thinking only a <think> at the start of the body or right after a step boundary (a blank line) (a mention of the "<think> tag" inside an answer is not swallowed)
 */
export function splitThinking(text: string): { thinking: string; answer: string; thinkingOpen: boolean } {
  const thoughts: string[] = [];
  let open = false;
  let found = false;
  const answer = text.replace(
    /(^|\n\n)[ \t]*<think>([\s\S]*?)(<\/think>|$)/g,
    (_m, before: string, body: string, close: string) => {
      found = true;
      if (body.trim()) thoughts.push(body.trim());
      if (close === '') open = true;
      return before;
    },
  );
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- `found` is set inside the replace callback; TypeScript cannot see it
  if (!found) return { thinking: '', answer: text, thinkingOpen: false };
  return { thinking: thoughts.join('\n\n'), answer: answer.replace(/^\s+/, ''), thinkingOpen: open };
}
