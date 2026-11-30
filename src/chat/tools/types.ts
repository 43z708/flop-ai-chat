// Tool records, failure kinds, and the context shared by tools. Types used by the UI (the shape saved to history) and agent.ts.

/** Tool record shown on screen (saved to history, encrypted) */
export interface ToolTrace {
  id: string;
  name: string;
  /** Value passed to the tool (e.g. the search term) */
  input: string;
  status: 'running' | 'done' | 'error';
  /** Headings and URLs of the results (only what is shown on screen) */
  hits?: Array<{ title: string; url: string }>;
  /** Kind of failure (the reason is shown on screen; the same reason and the next step are also returned to the model) */
  error?: ToolErrorInfo;
}

/**
 * Kinds of tool failure.
 * - rate_limited: the other side's rate limit (429; for GitHub, 403 with x-ratelimit-remaining: 0)
 * - timeout / network: no response or cannot connect (a 429 without a CORS allowance also looks like network from the browser)
 * - upstream: an error from the other side's server
 * - not_found / not_allowed / bad_input: the tool refused (the reason is returned to the model)
 */
export type ToolErrorKind =
  'rate_limited' | 'timeout' | 'network' | 'upstream' | 'not_found' | 'not_allowed' | 'bad_input' | 'stopped';
export interface ToolErrorInfo {
  kind: ToolErrorKind;
  /** The other side's host name (shown on screen) */
  service?: string;
  status?: number;
  /** Seconds until the rate limit lifts (only when the other side says so) */
  retryAfter?: number;
}
/** Failures after which the tool should not be called again within this question (resending to the same host tends to fail again) */
export const isUnavailable = (e?: ToolErrorInfo) =>
  !!e && (e.kind === 'rate_limited' || e.kind === 'timeout' || e.kind === 'network' || e.kind === 'upstream');

/** Shared context handed to a tool when it is created (network, abort, the logged-in address, etc.) */
export interface ToolContext {
  locale: 'en' | 'ja';
  fetchImpl: typeof fetch;
  signal: AbortSignal | undefined;
  now: () => Date;
  /** The logged-in address (balance for flop_status) */
  address: string | undefined;
  /** URLs the user wrote in the conversation (read_url reads only these) */
  allowedUrls: Set<string>;
  /**
   * Wraps a tool execution. Updates the on-screen record (running to done / error) and returns failures to the model split by kind.
   * service: the name shown on screen for a failure where the other side's host is unknown (default is the tool's name)
   */
  traced: <T>(
    id: string,
    name: string,
    input: string,
    run: () => Promise<{ value: T; hits?: ToolTrace['hits'] }>,
    service?: string,
  ) => Promise<T>;
}

// One tool is a function of the form `(ctx: ToolContext) => tool({...})`, written by each file. Types are inferred, not annotated
// (so the input schema and output type are kept per tool). To add a tool, add a file and one line to the list in registry.ts.
