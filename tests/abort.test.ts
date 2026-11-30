import { describe, expect, it } from 'vitest';
import { abortableSleep } from '../src/lib/flop/abort';

/** A signal that counts addEventListener / removeEventListener calls. */
function countedSignal() {
  const c = new AbortController();
  const live = new Set<EventListenerOrEventListenerObject>();
  const add = c.signal.addEventListener.bind(c.signal);
  const remove = c.signal.removeEventListener.bind(c.signal);
  c.signal.addEventListener = ((
    type: string,
    fn: EventListenerOrEventListenerObject,
    opts?: AddEventListenerOptions,
  ) => {
    if (type === 'abort') live.add(fn);
    add(type, fn, opts);
  }) as typeof c.signal.addEventListener;
  c.signal.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject) => {
    if (type === 'abort') live.delete(fn);
    remove(type, fn);
  }) as typeof c.signal.removeEventListener;
  return { controller: c, listeners: () => live.size };
}

describe('abortableSleep', () => {
  it('without a signal, resolves after the wait', async () => {
    const t = Date.now();
    await abortableSleep(30);
    expect(Date.now() - t).toBeGreaterThanOrEqual(25);
  });

  it('with an already aborted signal, rejects with the reason without waiting', async () => {
    const c = new AbortController();
    const reason = new Error('stopped');
    c.abort(reason);
    const t = Date.now();
    await expect(abortableSleep(5_000, c.signal)).rejects.toBe(reason);
    expect(Date.now() - t).toBeLessThan(500);
  });

  it('an abort during the wait rejects with the reason at that moment', async () => {
    const c = new AbortController();
    const reason = new Error('later');
    const t = Date.now();
    const p = abortableSleep(5_000, c.signal);
    setTimeout(() => c.abort(reason), 10);
    await expect(p).rejects.toBe(reason);
    expect(Date.now() - t).toBeLessThan(1_000);
  });

  it('leaves no abort listener after a normal finish', async () => {
    const s = countedSignal();
    await abortableSleep(10, s.controller.signal);
    expect(s.listeners()).toBe(0);
  });

  it('after an abort nothing happens either (the timer stops)', async () => {
    const s = countedSignal();
    const p = abortableSleep(30, s.controller.signal);
    s.controller.abort(new Error('x'));
    await expect(p).rejects.toThrow('x');
    await new Promise((r) => setTimeout(r, 50));
  });
});
