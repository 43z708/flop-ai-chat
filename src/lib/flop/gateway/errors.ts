// Gateway failures (GatewayError) and how to tell them apart. Response bodies are external data, so read them with suspicion about their shape.

export class GatewayError extends Error {
  /** Always a string, even if a caller hands over untrusted data (a number or null from a response body) */
  readonly code: string;
  constructor(
    readonly status: number,
    code: string,
    message: string,
    readonly retryAfterSeconds?: number,
  ) {
    const c = typeof code === 'string' ? code : `http_${status}`;
    super(typeof message === 'string' && message ? message : `gateway ${status} ${c}`);
    this.code = c;
    this.name = 'GatewayError';
  }
}

/**
 * The enroll POST (or reading its answer) failed without a usable answer from the gateway: a timeout, a dropped connection,
 * an unreadable body. We do not know whether the gateway applied it, so the next attempt must use the same chat type.
 */
export class EnrollUncertainError extends Error {
  constructor(
    readonly timedOut: boolean,
    cause: unknown,
  ) {
    super(timedOut ? 'enroll timed out' : 'enroll outcome unknown', { cause });
    this.name = 'EnrollUncertainError';
  }
}

/** The longest wait we take from an answer (seconds): a wrong or hostile value cannot lock the send button for long */
const MAX_RETRY_SECONDS = 3600;

/** Seconds to wait from the header, else from the body's `retry_after`: a positive finite number, or undefined */
function retryAfterOf(header: string | null | undefined, body: unknown): number | undefined {
  for (const v of [header === null || header === undefined || header === '' ? undefined : Number(header), body]) {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return Math.min(v, MAX_RETRY_SECONDS);
  }
  return undefined;
}

/** A field of an untrusted body as text: anything that is not a string (a number, null, an object, an array) is the fallback */
const text = (v: unknown, fallback: string): string => (typeof v === 'string' ? v : fallback);

export async function errorFrom(res: Response): Promise<GatewayError> {
  return errorFromBody(res.status, await res.text().catch(() => ''), res.headers.get('retry-after'));
}

/**
 * Build a GatewayError from a failed response body (both the { error: { code, message } } and { error, reason, message } shapes).
 * Shared by fetch responses (errorFrom) and failures wrapped by the AI SDK (toGatewayError in agent.ts)
 */
export function errorFromBody(status: number, raw: string, retryAfter?: string | null): GatewayError {
  let code = `http_${status}`;
  let message = '';
  let bodyRetry: unknown;
  try {
    // Every field is untrusted: a code or message that is not a string (a number, null, an object) falls back to the default
    const body = JSON.parse(raw) as { error?: unknown; reason?: unknown; message?: unknown } | null;
    bodyRetry = (body as { retry_after?: unknown } | null)?.retry_after;
    const error = body?.error;
    if (typeof error === 'object' && error !== null && !Array.isArray(error)) {
      const e = error as { code?: unknown; message?: unknown };
      code = text(e.code, code);
      message = text(e.message, '');
    } else if (typeof error === 'string') {
      code = text(body?.reason, error);
      message = text(body?.message, error);
    } else if (typeof body?.reason === 'string' && body.reason) code = body.reason;
  } catch {
    // If the body is not JSON, use only its beginning as the description
    message = raw.slice(0, 200);
  }
  // The Retry-After header is not readable from a browser (no CORS expose), but a `retry_after` in the body (seconds) is
  const ra = retryAfterOf(retryAfter, bodyRetry);
  return new GatewayError(status, code, message, ra);
}

/** A failure in the middle of a stream (ChatCompletionStreamError in the OpenAPI). undefined if the chunk is not a failure */
export function streamErrorOf(
  chunk: { error?: unknown; message?: unknown; retry_after?: unknown } | null | undefined,
): GatewayError | undefined {
  if (!chunk?.error) return;
  const e = chunk.error;
  // Untrusted: only strings are used as they are
  const obj = typeof e === 'object' && !Array.isArray(e) ? (e as { code?: unknown; message?: unknown }) : undefined;
  const code = typeof e === 'string' ? e : text(obj?.code, 'stream_error');
  const msg = typeof e === 'string' ? text(chunk.message, '') : text(obj?.message, '');
  return new GatewayError(200, code, msg, retryAfterOf(undefined, chunk.retry_after));
}

/**
 * The gateway could not find a miner that accepts this model with this budget (503 `no admitted miner for model … and budget`).
 * The model is not responding on the FLOP side. Credits are not deducted (2026-11-13, confirmed with /v1/keys/me)
 */
export function isNoAdmittedMiner(e: unknown): boolean {
  return e instanceof GatewayError && /no admitted miner/i.test(`${e.code} ${e.message}`);
}

/**
 * Whether inference timed out at the gateway's front layer (Cloudflare). When no miner can respond,
 * the gateway ends with 524 (body "error code: 524") after about 125 seconds (official issue #397, confirmed 2026-11-20).
 * The front-layer 524 has no CORS headers, so the browser probably sees it as a network failure (our guess, not confirmed); a network failure after a long wait is therefore included too.
 * elapsedMs is the time since the last send or since the last response text was received (so a disconnect mid-response is not treated as a timeout).
 * 502 and 504 are not included: there is no evidence for them, and some are gateway failures that return immediately (not timeouts).
 */
export const GATEWAY_TIMEOUT_MS = 100_000;
export function isGatewayTimeout(e: unknown, elapsedMs: number): boolean {
  if (e instanceof GatewayError) {
    if (e.status === 524) return true;
    return e.status === 0 && elapsedMs >= GATEWAY_TIMEOUT_MS;
  }
  return e instanceof TypeError && elapsedMs >= GATEWAY_TIMEOUT_MS;
}

/** Known reasons the gateway refuses a question (the `code` and `message` of its answer). Anything else is 'other'. */
export type RefusalReason = 'standingOffer' | 'overloaded' | 'modelFeed' | 'other';

/** The longest piece of an upstream message we keep and show (it is external text, shown only as plain text) */
const UPSTREAM_TEXT_MAX = 300;

/** Whether the gateway answered 429: the per-minute send limit, not a failure of the gateway */
export const isRateLimited = (e: unknown): boolean => e instanceof GatewayError && e.status === 429;

/**
 * The gateway itself refused the question (a 5xx answer that is not the 524 time-out and not "no admitted miner", which have
 * their own wording). It is not the user's key, balance or action. Time-outs are classified by isGatewayTimeout.
 */
export function isUpstreamRefusal(e: unknown): boolean {
  if (!(e instanceof GatewayError) || isNoAdmittedMiner(e)) return false;
  // status 200 is a failure in the middle of a stream (ChatCompletionStreamError); an expiry in it is a credentials matter
  if (e.status === 200) return !/expired|exhausted|revoked/.test(e.code);
  return e.status >= 500 && e.status !== 524;
}

/**
 * Which known kind of refusal this is, from the answer's code and message. The match is on the code and the message text
 * only, never on a date or an issue, so a fixed upstream simply stops matching.
 */
export function refusalReasonOf(e: GatewayError): RefusalReason {
  // Never throws, whatever was put in the error (a code that is not a string, for example)
  const code = text(e.code, '');
  const joined = `${code} ${text(e.message, '')}`;
  if (/standing offer/i.test(joined)) return 'standingOffer';
  if (code === 'overloaded' || /BrokerOverloadedError|channel pool is full/i.test(joined)) return 'overloaded';
  if (code === 'model_feed_unavailable') return 'modelFeed';
  return 'other';
}

/** The upstream code and message as plain text for display (external data: render with textContent only). Cut to a safe length. */
export function upstreamText(e: GatewayError): { status: number; code: string; message: string } {
  return {
    status: e.status,
    code: plainText(text(e.code, '')).slice(0, 80),
    message: plainText(text(e.message, '')).slice(0, UPSTREAM_TEXT_MAX),
  };
}

/**
 * Control and bidirectional-control characters (\p{Cc}, \p{Cf}) are removed from upstream text before it is shown: they can
 * reorder or hide what a person reads. A line break is kept.
 */
export function plainText(s: string): string {
  return s.replace(/\r\n?/g, '\n').replace(/[\p{Cc}\p{Cf}]/gu, (c) => (c === '\n' ? c : ''));
}
