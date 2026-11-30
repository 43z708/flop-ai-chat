// The chain connection when the RPC is slow (engine.ts connectSlow): a limit of its own, the provider is stopped on the
// limit or a failure (nothing keeps retrying in the background), and a late connection is closed.
import { describe, expect, it, vi } from 'vitest';
import { connectSlow, type PendingConnection } from '../src/lib/flop/direct/engine';

type Api = Awaited<PendingConnection['ready']>;
const fakeApi = () => {
  const disconnect = vi.fn(() => Promise.resolve());
  return { api: { disconnect } as unknown as Api, disconnect };
};
const pending = (ready: Promise<Api>) => {
  const stop = vi.fn(() => Promise.resolve());
  return { conn: { ready, stop }, stop };
};

describe('connectSlow', () => {
  it('returns a connection that arrives within the limit and leaves the provider running', async () => {
    const { api, disconnect } = fakeApi();
    const { conn, stop } = pending(Promise.resolve(api));
    await expect(connectSlow(() => conn, 1000)).resolves.toBe(api);
    expect(disconnect).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it('gives up at the limit, stops the provider, and closes the connection if it arrives later', async () => {
    vi.useFakeTimers();
    try {
      const { api, disconnect } = fakeApi();
      let arrive!: (a: Api) => void;
      const { conn, stop } = pending(new Promise<Api>((r) => (arrive = r)));
      const caught = connectSlow(() => conn, 50_000).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(50_000);
      expect(String(await caught)).toContain('no connection within 50 s');
      expect(stop).toHaveBeenCalledTimes(1);
      arrive(api);
      await vi.advanceTimersByTimeAsync(0);
      expect(disconnect).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops the provider when the connection fails', async () => {
    const { conn, stop } = pending(Promise.reject(new Error('refused')));
    await expect(connectSlow(() => conn, 1000)).rejects.toThrow('refused');
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
