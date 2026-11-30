// An abortable wait. Like fetch, it rejects with signal.reason: immediately if already aborted, or at the moment of abort while waiting.
// When the wait ends, the abort listener is removed (finished waits do not pile up listeners on a long-lived signal).
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- AbortSignal.reason is passed through unchanged, as fetch does
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(id);
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- AbortSignal.reason is passed through unchanged, as fetch does
      reject(signal?.reason);
    };
    const id = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Waits for `promise`, but gives up at once, with `signal.reason`, when `signal` aborts. The promise itself keeps running
 * (it may be shared with other callers); only this caller's wait ends. Without a signal it is the promise itself.
 */
export function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- AbortSignal.reason is passed through unchanged, as fetch does
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- AbortSignal.reason is passed through unchanged, as fetch does
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the original rejection of `promise` is passed through unchanged
        reject(e);
      },
    );
  });
}
