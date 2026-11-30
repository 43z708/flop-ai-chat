// Running chat "with tools". With the Vercel AI SDK (streamText), runs the round trips between the gateway (OpenAI-compatible) and the tools.
// Tools run inside the browser (tools/). In one question, sends to the gateway increase by the number of tool steps (devnet allows 2 per minute).
// This file is heavy, so it is dynamically imported only when sending with tools.
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { APICallError, isStepCount, streamText, type ModelMessage } from 'ai';
import { estimateTokenCount, sliceByTokens } from 'tokenx';
import { errorFromBody, GATEWAY_URL, GatewayError, streamErrorOf, type ChatTurn } from '../lib/flop/gateway';
import { abortableSleep } from '../lib/flop/abort';
import { idleWatchdog, INACTIVITY_TIMEOUT_MS } from '../lib/flop/timeout';
import { countTokens, MARGIN, TOOL_DEFS_TOKENS } from './context';
import { createTools, isUnavailable, userUrls, type ToolTrace } from './tools';

/** Maximum number of steps per question (tool, tool, answer). At devnet's 2 per minute, 3 steps take about a minute */
export const MAX_STEPS = 3;
/** On a 429, if Retry-After is within this many seconds, wait and resend only once */
const MAX_WAIT_S = 65;
/** Wait time on a 429 when Retry-After is unreadable (FLOP does not expose it via CORS). The length of the 2-per-minute window */
const DEFAULT_WAIT_S = 60;

export interface AgentResult {
  text: string;
  finishReason?: string;
  promptTokens?: number;
  completionTokens?: number;
  costFlop?: number;
  miner?: string;
  tools: ToolTrace[];
}

/** Normalize an AI SDK failure into a gateway failure (GatewayError in lib/flop/gateway/errors.ts). The choice of UI message is made in fail in hooks/useAllowanceRail.ts */
export function toGatewayError(e: unknown): unknown {
  if (e instanceof GatewayError) return e;
  if (APICallError.isInstance(e))
    return errorFromBody(e.statusCode ?? 0, e.responseBody ?? '', e.responseHeaders?.['retry-after']);
  // When wrapped inside (a retry failure, etc.)
  const cause =
    (e as { lastError?: unknown; cause?: unknown } | null)?.lastError ?? (e as { cause?: unknown } | null)?.cause;
  if (cause && cause !== e) return toGatewayError(cause);
  return e;
}

/**
 * Fetch to the gateway. Awaits beforeRequest before sending (waits until the 2-per-minute slot frees up and counts it).
 * If it is still a 429, wait for Retry-After (60 seconds if unreadable) and resend only once. While waiting, report the seconds via onWait.
 */
export function gatewayFetch(opts: {
  fetchImpl: typeof fetch;
  beforeRequest?: (signal?: AbortSignal) => Promise<void>;
  onWait?: (seconds: number) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}): typeof fetch {
  const sleep = opts.sleep ?? abortableSleep;
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const signal = init?.signal ?? undefined;
    await opts.beforeRequest?.(signal);
    const res = await opts.fetchImpl(input, init);
    if (res.status !== 429) return res;
    const header = res.headers.get('retry-after');
    const ra = header === null ? DEFAULT_WAIT_S : Number(header);
    if (!Number.isFinite(ra) || ra <= 0 || ra > MAX_WAIT_S) return res;
    opts.onWait?.(ra);
    await sleep(ra * 1000, signal);
    opts.onWait?.(0);
    await opts.beforeRequest?.(signal);
    return opts.fetchImpl(input, init);
  };
}

const sizeOf = (m: ModelMessage) => countTokens(typeof m.content === 'string' ? m.content : JSON.stringify(m.content));

/**
 * Just before sending, fit within the input limit (limit tokens). Returns undefined if it already fits (changes nothing).
 * 1. Drop the conversation before the current question, oldest first (the summary stays in system)
 * 2. Only if it still exceeds, cut the longest tool result by the excess amount
 * Tool results are material for the answer, so they are not cut unless the limit is exceeded.
 */
export function fitStep(messages: ModelMessage[], limit: number): ModelMessage[] | undefined {
  let total = messages.reduce((a, m) => a + sizeOf(m), 0);
  if (total <= limit) return undefined;
  const out = [...messages];
  let current = out.findLastIndex((m) => m.role === 'user');
  while (total > limit && current > 0) {
    const dropped = out.shift();
    if (!dropped) break;
    total -= sizeOf(dropped);
    current--;
  }
  // Do not make a truncated result a candidate again (even cut to the floor, it does not shrink beyond the trailing note, so the same truncation does not repeat)
  const done = new Set<string>();
  while (total > limit) {
    // The longest tool result
    let best: { mi: number; pi: number; size: number; text: string } | undefined;
    out.forEach((m, mi) => {
      if (m.role !== 'tool') return;
      m.content.forEach((p, pi) => {
        if (p.type !== 'tool-result' || !('value' in p.output) || done.has(`${mi}:${pi}`)) return;
        const text = typeof p.output.value === 'string' ? p.output.value : JSON.stringify(p.output.value);
        const size = estimateTokenCount(text);
        if (!best || size > best.size) best = { mi, pi, size, text };
      });
    });
    if (!best || best.size <= 200) break;
    const b: { mi: number; pi: number; size: number; text: string } = best;
    done.add(`${b.mi}:${b.pi}`);
    const keep = Math.max(200, b.size - (total - limit) - 20);
    const msg = out[b.mi] as Extract<ModelMessage, { role: 'tool' }>;
    const content = [...msg.content];
    const part = content[b.pi] as Extract<(typeof content)[number], { type: 'tool-result' }>;
    content[b.pi] = {
      ...part,
      output: { type: 'text', value: `${sliceByTokens(b.text, 0, keep)} … [truncated to fit the model's input limit]` },
    };
    out[b.mi] = { ...msg, content };
    total = out.reduce((a, m) => a + sizeOf(m), 0);
  }
  return out;
}

const silence = (ms: number) => new DOMException(`no activity for ${ms} ms`, 'TimeoutError');

export async function runAgent(opts: {
  /** The gateway's bearer (credits). Unused with `transport` */
  bearer?: string;
  /**
   * Answers the model's requests instead of the gateway (direct payment: direct-fetch.ts). The gateway's
   * per-minute slots and 429 handling do not apply then
   */
  transport?: typeof fetch;
  model: string;
  messages: ChatTurn[];
  maxTokens: number;
  /** Input limit (tokens; per_request_limits.prompt_tokens in /v1/models) */
  promptTokens?: number;
  locale: 'en' | 'ja';
  /** The logged-in address (balance for flop_status) */
  address?: string;
  signal?: AbortSignal;
  /** Silence limit (default INACTIVITY_TIMEOUT_MS); a parameter so tests need no 150 s */
  inactivityMs?: number;
  fetchImpl?: typeof fetch;
  toolFetch?: typeof fetch;
  onText(full: string): void;
  onTools(tools: ToolTrace[]): void;
  /** Each time a step starts (from 1; the UI's "what is happening") */
  onStep?: (step: number) => void;
  /** Wait before the second and later sends (the 2-per-minute slot; the UI counts the first one at send time) */
  takeSlot?: (signal?: AbortSignal) => Promise<void>;
  onWait?: (seconds: number) => void;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}): Promise<AgentResult> {
  const traces: ToolTrace[] = [];
  // A silence of INACTIVITY_TIMEOUT_MS ends the run with a TimeoutError (see its comment). Every sign of life restarts the count:
  // a stream part, a tool starting or finishing, a step, a rate-limit wait.
  const idle = idleWatchdog(opts.inactivityMs ?? INACTIVITY_TIMEOUT_MS, opts.signal);
  const onTrace = (t: ToolTrace) => {
    idle.touch();
    const i = traces.findIndex((x) => x.id === t.id);
    if (i >= 0) traces[i] = t;
    else traces.push(t);
    opts.onTools([...traces]);
  };
  let first = true;
  const provider = createOpenAICompatible({
    name: 'flop',
    baseURL: `${GATEWAY_URL}/v1`,
    apiKey: opts.bearer ?? 'direct',
    includeUsage: true,
    fetch:
      opts.transport ??
      gatewayFetch({
        fetchImpl: opts.fetchImpl ?? fetch.bind(globalThis),
        // The UI counts the first send at send time. For the second and later (after a tool, after a 429), wait until the slot frees up
        beforeRequest: async (signal) => {
          if (first) {
            first = false;
            return;
          }
          idle.touch();
          await opts.takeSlot?.(signal);
          idle.touch();
        },
        onWait: (s) => {
          idle.touch();
          opts.onWait?.(s);
        },
        sleep: opts.sleep,
      }),
  });
  const [system, ...rest] = opts.messages;
  const tools = createTools({
    locale: opts.locale,
    fetchImpl: opts.toolFetch,
    signal: idle.signal,
    address: opts.address,
    // read_url reads only URLs the user wrote (do not let the model pick a URL and send conversation content to it)
    allowedUrls: userUrls(opts.messages.filter((m) => m.role === 'user').map((m) => m.content)),
    onTrace,
  });
  const names = Object.keys(tools) as Array<keyof typeof tools>;
  const result = streamText({
    model: provider.chatModel(opts.model),
    instructions: system?.role === 'system' ? system.content : undefined,
    messages: (system?.role === 'system' ? rest : opts.messages).map((m): ModelMessage => ({
      role: m.role,
      content: m.content,
    })),
    tools,
    stopWhen: isStepCount(MAX_STEPS),
    // Decide the usable tools per step (AI SDK prepareStep)
    // - Do not pass tools on the last step: prevents ending on a tool call with an empty answer, and also reduces input tokens
    // - Tools that hit a rate limit or connection failure are not passed again in this question (so the model does not repeat the same failure)
    // - Check the input limit just before sending, and reduce only if exceeded (fitStep)
    prepareStep: ({ stepNumber, messages }) => {
      const last = stepNumber >= MAX_STEPS - 1;
      const blocked = new Set(traces.filter((t) => isUnavailable(t.error)).map((t) => t.name));
      const active = last ? [] : names.filter((n) => !blocked.has(n));
      const limit =
        Math.floor((opts.promptTokens ?? Infinity) * (1 - MARGIN)) -
        (system?.role === 'system' ? countTokens(system.content) : 0) -
        (active.length > 0 ? TOOL_DEFS_TOKENS : 0);
      const fitted = fitStep(messages, limit);
      return {
        ...(last || blocked.size > 0 ? { activeTools: active } : {}),
        ...(fitted ? { messages: fitted } : {}),
      };
    },
    maxRetries: 0,
    maxOutputTokens: opts.maxTokens,
    abortSignal: idle.signal,
    // The gateway's own fields (miner, cost, mid-stream errors) are read from the raw chunks below
    include: { rawChunks: true },
  });

  const out: AgentResult = { text: '', tools: traces };
  let cost = 0;
  let costSeen = false;
  try {
    let step = 1;
    opts.onStep?.(step);
    for await (const part of result.stream) {
      idle.touch();
      if (part.type === 'text-delta') {
        out.text += part.text;
        opts.onText(out.text);
      } else if (part.type === 'raw') {
        // Gateway-specific fields (the miner that processed it, the cost) are read from the raw chunk
        const raw = part.rawValue as
          | {
              x_flop_receipt?: { miner?: unknown };
              usage?: { cost_flop?: unknown };
              error?: unknown;
              message?: unknown;
            }
          | undefined;
        if (typeof raw?.x_flop_receipt?.miner === 'string') out.miner = raw.x_flop_receipt.miner;
        if (typeof raw?.usage?.cost_flop === 'number') {
          cost += raw.usage.cost_flop;
          costSeen = true;
        }
        // A failure mid-stream (OpenAPI ChatCompletionStreamError)
        const failed = streamErrorOf(raw);
        if (failed) throw failed;
      } else if (part.type === 'finish-step') {
        out.finishReason = part.rawFinishReason ?? part.finishReason;
        // After a step that ended by calling tools, send the next step that hands over the tool results (AI SDK's start-step comes after the response arrives, so report here)
        if (part.finishReason === 'tool-calls' && step < MAX_STEPS) {
          step++;
          // Separate the text between steps so it does not run together (when it wrote "let me look it up" before a tool)
          if (out.text && !out.text.endsWith('\n')) out.text += '\n\n';
          opts.onStep?.(step);
        }
      } else if (part.type === 'finish') {
        out.promptTokens = part.totalUsage.inputTokens;
        out.completionTokens = part.totalUsage.outputTokens;
      } else if (part.type === 'tool-error' && !traces.some((t) => t.id === part.toolCallId)) {
        // A failure before running a tool (arguments do not match the type, or an unknown tool). The AI SDK returns the reason to the model, so only record it on screen
        onTrace({ id: part.toolCallId, name: part.toolName, input: '', status: 'error', error: { kind: 'bad_input' } });
      } else if (part.type === 'error') {
        throw part.error;
      } else if (part.type === 'abort') {
        // The AI SDK only closes fullStream on abort, so throw it here as an abort (the UI treats it as "stopped")
        break;
      }
    }
  } catch (e) {
    if (opts.signal?.aborted) throw opts.signal.reason ?? new DOMException('aborted', 'AbortError');
    if (idle.timedOut) throw silence(opts.inactivityMs ?? INACTIVITY_TIMEOUT_MS);
    throw toGatewayError(e);
  } finally {
    idle.stop();
  }
  if (opts.signal?.aborted) throw opts.signal.reason ?? new DOMException('aborted', 'AbortError');
  if (idle.timedOut) throw silence(opts.inactivityMs ?? INACTIVITY_TIMEOUT_MS);
  if (costSeen) out.costFlop = cost;
  return out;
}
