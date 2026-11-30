// Time limits for network calls and a signal that stops on the first of several reasons.
// Rule: no call to FLOP's services waits forever. Reads share one limit and the faucet's POST has one; the enroll POST has its own.

/**
 * Time limit for a GET that reads state (RPC, faucet, gateway). FLOP's gateway sometimes does not answer for more than
 * 20 s (seen 2026-11-16), and a screen that waits on it looks frozen, so we stop early and show a retry instead.
 */
export const READ_TIMEOUT_MS = 8_000;

/**
 * Time limit for the faucet's POST /fund. Longer than a read because the server does work before it answers. When it runs out
 * we do not know whether the funds were sent, so fundAndWait goes on to watch the balance instead of calling it a failure.
 * (The enroll POST has its own, longer limit: ENROLL_POST_TIMEOUT_MS in gateway/client.ts.)
 */
export const WRITE_TIMEOUT_MS = 20_000;

/**
 * A signal that aborts when any of `signals` does, with that signal's reason. Uses `AbortSignal.any` when the browser has it
 * (Chrome 116, Firefox 124, Safari 17.4) and a small fallback otherwise, so older browsers still get a timeout.
 * The fallback's listeners are registered with the merged controller's own signal, so they are all removed as soon as the
 * merged signal aborts (a timeout, or any input). Between calls a long-lived input (the screen's signal) keeps at most the
 * listeners of calls whose time limit has not run out yet, so they cannot pile up.
 */
export function anySignal(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals);
  const c = new AbortController();
  for (const s of signals) {
    if (s.aborted) {
      c.abort(s.reason);
      break;
    }
    s.addEventListener('abort', () => c.abort(s.reason), { once: true, signal: c.signal });
  }
  return c.signal;
}

/** A signal with a time limit. With the caller's signal it stops at whichever comes first (reason: TimeoutError or the caller's). */
export function timeoutSignal(ms: number, signal?: AbortSignal): AbortSignal {
  const t = AbortSignal.timeout(ms);
  return signal ? anySignal([signal, t]) : t;
}

/** Whether `e` is what a call fails with when `timeoutSignal` / `AbortSignal.timeout` ran out (not a user abort). */
export function isTimeoutError(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'TimeoutError';
}

/**
 * How long a chat answer may go without any sign of life (a chunk of the stream, a tool starting or finishing, a wait ending)
 * before we give up: 150 s. The gateway's front proxy ends a request after about 2 minutes (about 125 s, inference time-out,
 * issue #397), so a stream still silent after 150 s is dead, and without this limit the screen would wait for it forever
 * (the browser has no time limit of its own). It is a gap between events, not a total: a long answer that keeps producing text is
 * never cut. A user's "stop" is separate: it aborts the caller's own signal, and the reason stays an AbortError.
 */
export const INACTIVITY_TIMEOUT_MS = 150_000;

export interface IdleWatchdog {
  /** Aborts when the caller's signal does, or when `touch` has not been called for `ms` (reason: TimeoutError) */
  signal: AbortSignal;
  /** Report a sign of life: restarts the countdown */
  touch(): void;
  /** Stop the countdown (call when the work ends, so no timer is left) */
  stop(): void;
  /** True once the silence limit, not the caller's signal, ended it */
  readonly timedOut: boolean;
}

/** A signal that also aborts after `ms` without `touch()`. The countdown starts now. */
export function idleWatchdog(ms: number, parent?: AbortSignal): IdleWatchdog {
  const c = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      c.abort(new DOMException(`no activity for ${ms} ms`, 'TimeoutError'));
    }, ms);
  };
  arm();
  return {
    signal: parent ? anySignal([parent, c.signal]) : c.signal,
    touch: () => {
      if (!c.signal.aborted) arm();
    },
    stop: () => clearTimeout(timer),
    get timedOut() {
      return timedOut && !parent?.aborted;
    },
  };
}
