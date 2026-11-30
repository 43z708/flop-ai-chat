// Client for the inference gateway (OpenAI-compatible). Spec: docs/flop/endpoints.md and https://api.flop.network/openapi.json (confirmed 2026-11-12).
// - The bearer is received only in the enroll response. When stored, it is encrypted with the history key and kept after logout (it can be received only once per address; src/chat/store.ts).
// - Network access takes fetchImpl (default is the fetch bound here; tests replace it).
import type { Signer } from '../identity';
import { NETWORK } from '../network';
import { idleWatchdog, INACTIVITY_TIMEOUT_MS, isTimeoutError, READ_TIMEOUT_MS, timeoutSignal } from '../timeout';
import { isSafeChallenge } from './challenge';
import { EnrollUncertainError, errorFrom, GatewayError } from './errors';
import { readChatStream, type StreamResult } from './stream';

// The active network must have a gateway (network.ts missingFor; tests/network.test.ts)
const gateway = NETWORK.gateway;
if (!gateway) throw new Error(`FLOP ${NETWORK.id} has no gateway yet (docs/flop/testnet.md)`);
export const GATEWAY_URL: string = gateway;
/**
 * The enroll purpose. When given, the allowance is for a tool-capable model that is alive at the time of receipt
 * (2026-11-12: qwen/qwen3-8b; 2026-11-16: 503 because there were 0 capable models. docs/flop/endpoints.md).
 * Without it, the model is "the first registered model". The allowance can be received once per address and cannot be changed later.
 */
export const ENROLL_PURPOSE: string | undefined = 'hermes-tools-v1';

/**
 * Whether credits for search-enabled chat (with purpose) can probably be received now (GET /v1/enroll/wallet/offer. Not a reservation).
 * - available: a tool-capable model is alive at the time of receipt (the model at receipt time may differ)
 * - refused: the gateway clearly refused (503: no capable model or an outage. 404: unsupported server)
 * - unknown: timeout, network failure, rate limit, or a response of a different shape. Do not assume it is down
 */
export type OfferResult =
  | { kind: 'available'; model: string; at: number }
  | { kind: 'refused'; code: string; status: number; at: number }
  | { kind: 'unknown'; at: number };

export interface Enrollment {
  key: string;
  model: string;
  remainingQuota: number;
  expiresAt: number;
}

const toHex = (b: Uint8Array) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/**
 * Time limit for the enroll POST (90 s). The gateway's reads have taken 19 to 28 s (docs/flop/endpoints.md), and an enroll does more
 * work than a read, so 20 s cut off requests that might have succeeded. It stays under the roughly 2 minutes (about 125 s)
 * after which the gateway's front proxy ends a request (inference time-out, issue #397), so we never wait on a dead connection.
 * The screen shows a "taking longer than usual" note after ENROLL_SLOW_HINT_MS (chat/allowance.ts).
 */
export const ENROLL_POST_TIMEOUT_MS = 90_000;

/** The page's fetch, or a refusal that sends nothing while the network's credits are off (network.ts `credits`) */
const pageFetch: typeof fetch = NETWORK.credits
  ? fetch.bind(globalThis)
  : () => Promise.reject(new Error('the gateway is off on this network'));

export function createGateway(fetchImpl: typeof fetch = pageFetch, base = GATEWAY_URL) {
  /**
   * Sign and receive credits (allowance). With purpose: ENROLL_PURPOSE, a tool-capable model (search-enabled chat);
   * with undefined, a purpose-less v1 (the model FLOP registered first. One question, one answer).
   */
  async function enroll(signer: Signer, purpose: string | undefined, signal?: AbortSignal): Promise<Enrollment> {
    const q = new URLSearchParams({ address: signer.address });
    if (purpose) q.set('purpose', purpose);
    const ch = await fetchImpl(`${base}/v1/enroll/wallet/challenge?${q}`, {
      cache: 'no-store',
      signal: timeoutSignal(READ_TIMEOUT_MS * 2, signal),
    });
    if (!ch.ok) throw await errorFrom(ch);
    const { message, nonce } = (await ch.json()) as { message: string; nonce: string };
    if (!isSafeChallenge(message, { address: signer.address, purpose, nonce }))
      throw new GatewayError(0, 'unexpected_challenge', 'unexpected challenge');
    const signature = toHex(await signer.sign(new TextEncoder().encode(message)));
    // From here on the gateway may apply the request without us seeing the answer: a failure with no HTTP answer is
    // EnrollUncertainError, and the caller keeps the chat type of this attempt for the next one.
    let res: Response;
    try {
      res = await fetchImpl(`${base}/v1/enroll/wallet`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address: signer.address, message, signature }),
        cache: 'no-store',
        signal: timeoutSignal(ENROLL_POST_TIMEOUT_MS, signal),
      });
    } catch (e) {
      // The screen went away (the caller's signal): nobody is waiting for the answer, so it is not reported as uncertain
      if (signal?.aborted && !isTimeoutError(e)) throw e;
      throw new EnrollUncertainError(isTimeoutError(e), e);
    }
    if (!res.ok) throw await errorFrom(res);
    let b: { key: string; model: string; remaining_quota: number; expires_at: number };
    try {
      b = (await res.json()) as typeof b;
    } catch (e) {
      throw new EnrollUncertainError(isTimeoutError(e), e);
    }
    return { key: b.key, model: b.model, remainingQuota: b.remaining_quota, expiresAt: b.expires_at };
  }

  async function keyInfo(
    bearer: string,
    signal?: AbortSignal,
  ): Promise<{ remainingQuota: number; expiresAt: number | null }> {
    const res = await fetchImpl(`${base}/v1/keys/me`, {
      headers: { authorization: `Bearer ${bearer}` },
      cache: 'no-store',
      signal: timeoutSignal(READ_TIMEOUT_MS, signal),
    });
    if (!res.ok) throw await errorFrom(res);
    const b = (await res.json()) as { remaining_quota: number; expires_at: number | null };
    return { remainingQuota: b.remaining_quota, expiresAt: b.expires_at };
  }

  /**
   * The model's limit and whether it is listed. The number of miners behind it is not read: it is a count of price quotes that
   * swings from minute to minute (39, 43, 10) and is not a number of machines ready to answer.
   * /v1/models lists only "models with a live session now" (docs/flop/endpoints.md, "Two layers of models").
   * Absence from the list does not mean approval was revoked; it means no miner is running it now
   */
  async function modelInfo(model: string, signal?: AbortSignal): Promise<ModelInfo> {
    const m = (await listModels(signal)).find((x) => x.id === model);
    return {
      completionTokens: m?.completionTokens ?? 512,
      promptTokens: m?.promptTokens ?? 8192,
      listed: m !== undefined,
      tools: m?.tools,
    };
  }

  /**
   * The models some miner is serving now (GET /v1/models: "derived only from fresh admitted compute sessions"). Anonymous.
   * Entries with an id that does not look like a model slug are dropped (the list is external data and its ids are shown on screen).
   * Limits are left undefined when the entry does not give them
   */
  async function listModels(signal?: AbortSignal): Promise<LiveModel[]> {
    const res = await fetchImpl(`${base}/v1/models`, { signal: timeoutSignal(READ_TIMEOUT_MS, signal) });
    if (!res.ok) throw await errorFrom(res);
    const b = (await res.json()) as { data?: unknown };
    if (!Array.isArray(b.data)) throw new GatewayError(res.status, 'bad_shape', 'unexpected /v1/models shape');
    const out: LiveModel[] = [];
    for (const item of b.data as unknown[]) {
      if (typeof item !== 'object' || item === null) continue;
      const x = item as Record<string, unknown>;
      if (typeof x.id !== 'string' || !MODEL_ID.test(x.id)) continue;
      const lim = (x.per_request_limits ?? {}) as { prompt_tokens?: unknown; completion_tokens?: unknown };
      const params = Array.isArray(x.supported_parameters) ? x.supported_parameters : [];
      out.push({
        id: x.id,
        tools: params.includes('tools'),
        promptTokens: positive(lim.prompt_tokens),
        completionTokens: positive(lim.completion_tokens),
      });
    }
    return out;
  }

  async function streamChat(opts: {
    bearer: string;
    model: string;
    messages: ChatTurn[];
    maxTokens: number;
    signal?: AbortSignal;
    /** Silence limit (default INACTIVITY_TIMEOUT_MS); a parameter so tests need no 150 s */
    inactivityMs?: number;
    onText: (fullText: string) => void;
  }): Promise<StreamResult> {
    // No total limit (a long answer is fine), but a stream silent for INACTIVITY_TIMEOUT_MS is dead (see its comment)
    const idle = idleWatchdog(opts.inactivityMs ?? INACTIVITY_TIMEOUT_MS, opts.signal);
    try {
      const res = await fetchImpl(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.bearer}` },
        body: JSON.stringify({ model: opts.model, messages: opts.messages, max_tokens: opts.maxTokens, stream: true }),
        signal: idle.signal,
        cache: 'no-store',
      });
      idle.touch();
      if (!res.ok) throw await errorFrom(res);
      if (!res.body) throw new GatewayError(0, 'no_body', 'empty response');
      return await readChatStream(res.body, opts.onText, () => idle.touch());
    } catch (e) {
      // Report the silence as a TimeoutError whatever the browser made of the abort; a user's stop keeps its own reason
      if (idle.timedOut)
        throw new DOMException(`no activity for ${opts.inactivityMs ?? INACTIVITY_TIMEOUT_MS} ms`, 'TimeoutError');
      throw e;
    } finally {
      idle.stop();
    }
  }

  /**
   * Before receiving, check whether search-enabled credits can probably be received now (anonymous GET. Not a reservation. docs/flop/endpoints.md).
   * It uses the same per-IP rate limit as enroll, so do not read it repeatedly (only when the screen opens and when the user presses the button).
   * Without purpose (simple chat) it returns 400, and there is no way to check in advance
   */
  async function offer(signal?: AbortSignal, purpose = ENROLL_PURPOSE ?? 'hermes-tools-v1'): Promise<OfferResult> {
    try {
      const res = await fetchImpl(`${base}/v1/enroll/wallet/offer?${new URLSearchParams({ purpose })}`, {
        cache: 'no-store',
        signal: timeoutSignal(READ_TIMEOUT_MS, signal),
      });
      const at = Date.now();
      if (res.ok) {
        const b = (await res.json()) as { model?: unknown };
        return typeof b.model === 'string' && MODEL_ID.test(b.model)
          ? { kind: 'available', model: b.model, at }
          : { kind: 'unknown', at };
      }
      if (res.status === 503 || res.status === 404) {
        const e = await errorFrom(res);
        return { kind: 'refused', code: e.code, status: res.status, at };
      }
      return { kind: 'unknown', at };
    } catch {
      // On network failure or a different shape, treat the answer as unknown (do not block the screen)
      return { kind: 'unknown', at: Date.now() };
    }
  }

  return { enroll, keyInfo, modelInfo, listModels, streamChat, offer };
}

/** A model slug as the gateway writes it (also the check on what is shown from offer and /v1/models) */
const MODEL_ID = /^[\w./:-]{1,100}$/;
export const isModelId = (s: unknown): s is string => typeof s === 'string' && MODEL_ID.test(s);
const positive = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined);

/** One entry of /v1/models, reduced to what the site shows and uses */
export interface LiveModel {
  id: string;
  /** supported_parameters includes "tools" (search and the other tools can run) */
  tools: boolean;
  promptTokens?: number;
  completionTokens?: number;
}

export interface ChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ModelInfo {
  completionTokens: number;
  promptTokens: number;
  /** Whether it is in /v1/models now (if not, no miner is running that model now) */
  listed?: boolean;
  /** When listed, whether it supports tools */
  tools?: boolean;
}
