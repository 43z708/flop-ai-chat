// Tool failures. Split by kind (ToolErrorKind) and turned into the explanation returned to the screen and the model.
import type { ToolErrorInfo } from './types';

/** A network failure (carries the kind, the other side, and the rate-limit wait time) */
export class ToolFetchError extends Error {
  constructor(readonly info: ToolErrorInfo) {
    super(`${info.service ?? 'tool'}: ${info.kind}${info.status ? ` ${info.status}` : ''}`);
  }
}

/** From a failed response, read whether it is a rate limit and the wait time (Retry-After, GitHub's x-ratelimit-*) */
export function httpError(res: Response, service: string, now = Date.now()): ToolFetchError {
  let retryAfter: number | undefined;
  const ra = res.headers.get('retry-after');
  if (ra) {
    const n = Number(ra);
    const s = Number.isFinite(n) ? n : Math.ceil((Date.parse(ra) - now) / 1000);
    if (Number.isFinite(s) && s > 0) retryAfter = Math.ceil(s);
  }
  const limited = res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0');
  const reset = Number(res.headers.get('x-ratelimit-reset'));
  if (limited && retryAfter === undefined && Number.isFinite(reset) && reset > 0) {
    const s = Math.ceil(reset - now / 1000);
    if (s > 0) retryAfter = s;
  }
  if (limited) return new ToolFetchError({ kind: 'rate_limited', service, status: res.status, retryAfter });
  // 404 means "not found" and 400/422 mean "bad input". The tool remains usable in both cases, so within this question the input can be fixed and the call retried
  if (res.status === 404 || res.status === 410)
    return new ToolFetchError({ kind: 'not_found', service, status: res.status });
  if (res.status === 400 || res.status === 422)
    return new ToolFetchError({ kind: 'bad_input', service, status: res.status });
  return new ToolFetchError({ kind: 'upstream', service, status: res.status });
}

/** When a tool refuses (the reason is returned to the model) */
export class ToolRefusal extends Error {
  constructor(
    message: string,
    readonly kind: 'not_found' | 'not_allowed' | 'bad_input' = 'bad_input',
  ) {
    super(message);
  }
}

/** Split a failure into kinds */
export function classifyToolError(e: unknown): ToolErrorInfo {
  if (e instanceof ToolRefusal) return { kind: e.kind };
  if (e instanceof ToolFetchError) return e.info;
  return { kind: 'network' };
}

/**
 * The failure explanation and next step returned to the model. For rate limits and connection failures, it tells the model not to call the same tool again in this question
 * (also removed in prepareStep of agent.ts), to answer from what it has, and to tell the user what could not be checked and roughly when to retry.
 */
export function toolErrorForModel(e: unknown): { error: string } {
  if (e instanceof ToolRefusal) return { error: e.message };
  const i = classifyToolError(e);
  const who = i.service ?? 'The service';
  const after = i.retryAfter ? `in about ${i.retryAfter} seconds` : 'in a minute or two';
  const next = 'Do not call this tool again for this question. Answer with what you already know, and tell the user';
  switch (i.kind) {
    case 'not_found':
      return {
        error: `${who} found nothing for this input (HTTP ${i.status ?? 404}). You may retry once with a corrected input (for example an exact title from search_web), or answer without it.`,
      };
    case 'bad_input':
      return {
        error: `${who} rejected this input (HTTP ${i.status ?? 400}). You may retry once with a simpler or corrected input, or answer without it.`,
      };
    case 'rate_limited':
      return {
        error: `${who} hit its free rate limit. ${next} that this lookup was rate-limited and can be retried ${after}.`,
      };
    case 'timeout':
      return { error: `${who} did not respond in time. ${next} that the lookup timed out.` };
    case 'upstream':
      return { error: `${who} returned an error (HTTP ${i.status ?? '?'}). ${next} that the lookup failed.` };
    default:
      return {
        error: `Could not reach ${who} (it may be down or rate-limiting this browser). ${next} that the lookup failed and can be retried later.`,
      };
  }
}
