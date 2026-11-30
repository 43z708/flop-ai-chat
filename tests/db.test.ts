// idb.put / idb.delete must resolve on the transaction's `complete`, not on the request's `onsuccess`.
// A minimal fake IndexedDB lets the test choose how the transaction ends after the request succeeded.
import { afterEach, describe, expect, it, vi } from 'vitest';

type Handler = (() => void) | null;

function fakeIndexedDb(ending: 'complete' | 'abort' | 'never' | 'requestError') {
  const tx = {
    oncomplete: null as Handler,
    onabort: null as Handler,
    onerror: null as ((ev: { target: { error: DOMException } | null }) => void) | null,
    error: null as DOMException | null,
    objectStore: () => ({
      put: () => request(),
      delete: () => request(),
    }),
  };
  const log: string[] = [];
  function request() {
    const req = { onsuccess: null as Handler, onerror: null as Handler, result: undefined };
    setTimeout(() => {
      log.push('request success');
      req.onsuccess?.();
      setTimeout(() => {
        if (ending === 'complete') {
          log.push('complete');
          tx.oncomplete?.();
        }
        if (ending === 'requestError') {
          // The request failed: its error bubbles to the transaction while tx.error is still null; the abort comes after
          tx.onerror?.({ target: { error: new DOMException('duplicate', 'ConstraintError') } });
          tx.error = new DOMException('aborted', 'AbortError');
          tx.onabort?.();
        }
        if (ending === 'abort') {
          tx.error = new DOMException('quota', 'QuotaExceededError');
          tx.onabort?.();
        }
      }, 5);
    }, 0);
    return req;
  }
  const db = { transaction: () => tx };
  vi.stubGlobal('indexedDB', {
    open: () => {
      const req = { onsuccess: null as Handler, onerror: null as Handler, result: db };
      setTimeout(() => req.onsuccess?.(), 0);
      return req;
    },
  });
  return { log };
}

async function freshIdb() {
  vi.resetModules();
  return (await import('../src/lib/flop/db')).idb;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('idb writes', () => {
  it('put and delete resolve after the transaction completes, not when the request succeeds', async () => {
    const { log } = fakeIndexedDb('complete');
    const idb = await freshIdb();
    await idb.put('threads', { id: 'a' }).then(() => log.push('put resolved'));
    await idb.delete('threads', 'a').then(() => log.push('delete resolved'));
    // the request succeeded first, and only then did the promise resolve
    // 'complete' comes first: the promise does not settle on the request's success (the old behaviour would log 'put resolved' first)
    expect(log).toEqual([
      'request success',
      'complete',
      'put resolved',
      'request success',
      'complete',
      'delete resolved',
    ]);
  });

  it('rejects when the transaction aborts after the request already succeeded', async () => {
    const { log } = fakeIndexedDb('abort');
    const idb = await freshIdb();
    await expect(idb.put('threads', { id: 'a' })).rejects.toMatchObject({ name: 'QuotaExceededError' });
    await expect(idb.delete('threads', 'a')).rejects.toMatchObject({ name: 'QuotaExceededError' });
    expect(log).toEqual(['request success', 'request success']);
  });

  it('a failed request rejects with that request’s own error, not a generic one, and a later abort does not replace it', async () => {
    fakeIndexedDb('requestError');
    const idb = await freshIdb();
    await expect(idb.put('threads', { id: 'a' })).rejects.toMatchObject({ name: 'ConstraintError' });
  });

  it('does not resolve while the transaction is still open', async () => {
    fakeIndexedDb('never');
    const idb = await freshIdb();
    let settled = false;
    void idb.put('threads', { id: 'a' }).then(
      () => (settled = true),
      () => (settled = true),
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
  });
});
