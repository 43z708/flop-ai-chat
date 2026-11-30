// Tool GET (unifies timeouts, connection failures and HTTP failures into ToolFetchError; a user abort is rethrown as is).
import { anySignal } from '../../lib/flop/timeout';
import { httpError, ToolFetchError } from './errors';
import { TIMEOUT_MS } from './limits';

export async function fetchTool(
  url: string,
  fetchImpl: typeof fetch,
  signal?: AbortSignal,
  opts: { timeoutMs?: number; init?: RequestInit } = {},
): Promise<Response> {
  const service = new URL(url).hostname;
  const timeout = AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetchImpl(url, {
      ...opts.init,
      signal: signal ? anySignal([signal, timeout]) : timeout,
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ToolFetchError({ kind: timeout.aborted ? 'timeout' : 'network', service });
  }
  if (!res.ok) throw httpError(res, service);
  return res;
}

export async function getJSON<T>(url: string, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<T> {
  const res = await fetchTool(url, fetchImpl, signal);
  try {
    return (await res.json()) as T;
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ToolFetchError({ kind: 'upstream', service: new URL(url).hostname, status: res.status });
  }
}
