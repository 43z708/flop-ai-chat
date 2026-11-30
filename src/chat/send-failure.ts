// How a failed send is explained, from what the gateway answered (or did not). Pure: the one case that needs a network read
// (are the credentials still good?) is returned as 'confirm' for the rail to resolve. The table of what is expected is in
// lib/flop/gateway/contract.ts and docs/flop/endpoints.md.
import {
  GatewayError,
  isGatewayTimeout,
  isNoAdmittedMiner,
  isRateLimited,
  isUpstreamRefusal,
  refusalReasonOf,
  upstreamText,
} from '../lib/flop/gateway';
import { isTimeoutError } from '../lib/flop/timeout';
import { RATE } from './allowance';
import type { SendFailure } from './payment';

/** A 429 whose own words say it is the per-minute send limit. Anything else on a 429 is "overloaded" (the spec's wording). */
const RATE_LIMIT_WORDS = /rate.?limit|too many requests|per.?minute|requests? per/i;

const refusalOf = (e: GatewayError, reason?: string): NonNullable<SendFailure['refusal']> => ({
  ...upstreamText(e),
  reasonKey: reason,
});

export function classifySendError(e: unknown, elapsedMs: number): SendFailure | 'confirm' {
  // Only an answer that came from the front layer (524) is known to be FLOP's side. A silent stream or a connection that dropped
  // after a long wait may be the user's own connection, so it is never called FLOP's error (and not "not your fault")
  if (isTimeoutError(e) || isGatewayTimeout(e, elapsedMs))
    return {
      key: 'chat.errTimeout',
      modelDown: true,
      ...(e instanceof GatewayError && e.status === 524 ? { fromFlop: true } : {}),
    };
  if (!(e instanceof GatewayError)) return { key: 'chat.errReply' };
  // Without a Retry-After (the browser cannot read the header) wait one full window; the count of sends left is then unknown
  const wait = e.retryAfterSeconds ?? RATE.windowMs / 1000;
  if (isNoAdmittedMiner(e))
    return { key: 'chat.errNoMiner', modelDown: true, fromFlop: true, retryAfterSeconds: e.retryAfterSeconds };
  if (isRateLimited(e)) {
    // 429 is "Overloaded" in FLOP's spec. It is called the send limit only when its own words say so
    if (RATE_LIMIT_WORDS.test(`${e.code} ${e.message}`))
      return { key: 'chat.errLimit', rateLimited: true, retryAfterSeconds: wait };
    return {
      key: 'chat.errOverloaded',
      rateLimited: true,
      fromFlop: true,
      retryAfterSeconds: wait,
      refusal: refusalOf(e),
    };
  }
  if (isUpstreamRefusal(e)) {
    const reason = refusalReasonOf(e);
    return {
      key: 'chat.errRejected',
      fromFlop: true,
      retryAfterSeconds: e.retryAfterSeconds,
      refusal: refusalOf(e, reason === 'other' ? undefined : `chat.reason.${reason}`),
    };
  }
  // A model the gateway does not advertise, and a request it calls invalid: said as what they are, with the original words folded
  if (e.status === 404) return { key: 'chat.errNotListed', modelDown: true, fromFlop: true, refusal: refusalOf(e) };
  if (e.status === 400) return { key: 'chat.errBadRequest', refusal: refusalOf(e) };
  const suspicious =
    e.status === 401 || e.status === 402 || e.status === 403 || /expired|exhausted|revoked/.test(e.code);
  if (suspicious) return 'confirm';
  return { key: 'chat.errReply', retryAfterSeconds: e.retryAfterSeconds };
}
