import { afterEach, describe, expect, it, vi } from 'vitest';
import { createChain, GENESIS } from '../src/lib/flop/chain';
import { createWsRpc, IDLE_CLOSE_MS, type SocketLike } from '../src/lib/flop/ws-rpc';

type Listener = (ev: { data?: unknown }) => void;

/** A fake WebSocket: records what is sent and lets the test answer, open or drop it */
class FakeSocket implements SocketLike {
  readyState = 0;
  sent: Array<{ id: number; method: string; params: unknown[] }> = [];
  closed = false;
  private listeners: Record<string, Listener[]> = {};
  constructor(readonly url: string) {}
  addEventListener(type: string, l: Listener) {
    (this.listeners[type] ??= []).push(l);
  }
  emit(type: string, ev: { data?: unknown } = {}) {
    for (const l of this.listeners[type] ?? []) l(ev);
  }
  open() {
    this.readyState = 1;
    this.emit('open');
  }
  send(data: string) {
    this.sent.push(JSON.parse(data) as { id: number; method: string; params: unknown[] });
  }
  reply(id: number, body: Record<string, unknown>) {
    this.emit('message', { data: JSON.stringify({ jsonrpc: '2.0', id, ...body }) });
  }
  close() {
    this.closed = true;
    this.emit('close');
  }
}

afterEach(() => vi.useRealTimers());

describe('JSON-RPC over the WebSocket (testnet chain reads; its HTTP RPC has no CORS)', () => {
  it('opens one socket, matches answers by id, and passes JSON-RPC errors on', async () => {
    const sockets: FakeSocket[] = [];
    const rpc = createWsRpc('wss://chain.example', (u) => {
      const s = new FakeSocket(u);
      sockets.push(s);
      return s;
    });
    const a = rpc.call<string>('chain_getBlockHash', [0]);
    const b = rpc.call<string>('chain_getFinalizedHead', []);
    sockets[0]!.open();
    await vi.waitFor(() => expect(sockets[0]!.sent).toHaveLength(2));
    const [first, second] = sockets[0]!.sent;
    sockets[0]!.reply(second!.id, { result: '0xhead' });
    sockets[0]!.reply(first!.id, { error: { message: 'boom' } });
    await expect(b).resolves.toBe('0xhead');
    await expect(a).rejects.toThrow('rpc: boom');
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe('wss://chain.example');
  });

  it('fails the calls waiting on a dropped socket, and the next call opens a new one', async () => {
    const sockets: FakeSocket[] = [];
    const rpc = createWsRpc('wss://chain.example', (u) => {
      const s = new FakeSocket(u);
      sockets.push(s);
      return s;
    });
    const a = rpc.call('chain_getFinalizedHead', []);
    sockets[0]!.open();
    await vi.waitFor(() => expect(sockets[0]!.sent).toHaveLength(1));
    sockets[0]!.emit('close');
    await expect(a).rejects.toThrow('rpc socket closed');
    const b = rpc.call<string>('chain_getFinalizedHead', []);
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    await vi.waitFor(() => expect(sockets[1]!.sent).toHaveLength(1));
    sockets[1]!.reply(sockets[1]!.sent[0]!.id, { result: '0x1' });
    await expect(b).resolves.toBe('0x1');
  });

  it('a socket that never opens fails the call; the signal ends a wait', async () => {
    const rpc = createWsRpc('wss://chain.example', (u) => {
      const s = new FakeSocket(u);
      queueMicrotask(() => s.emit('error'));
      return s;
    });
    await expect(rpc.call('chain_getFinalizedHead', [])).rejects.toThrow('rpc socket did not open');

    const hang = createWsRpc('wss://chain.example', (u) => new FakeSocket(u));
    const c = new AbortController();
    const p = hang.call('chain_getFinalizedHead', [], c.signal);
    c.abort(new Error('stop'));
    await expect(p).rejects.toThrow('stop');
  });

  it('a wait that ends before the socket opens drops it, and the next call opens a new one', async () => {
    const sockets: FakeSocket[] = [];
    const rpc = createWsRpc('wss://chain.example', (u) => {
      const s = new FakeSocket(u);
      sockets.push(s);
      return s;
    });
    const c = new AbortController();
    const p = rpc.call('chain_getFinalizedHead', [], c.signal);
    c.abort(new Error('time limit'));
    await expect(p).rejects.toThrow('time limit');
    expect(sockets[0]!.closed).toBe(true);
    const q = rpc.call<string>('chain_getFinalizedHead', []);
    sockets[1]!.open();
    await vi.waitFor(() => expect(sockets[1]!.sent).toHaveLength(1));
    // The old socket's late close does not fail the new one's call
    sockets[0]!.emit('close');
    sockets[1]!.reply(sockets[1]!.sent[0]!.id, { result: '0x1' });
    await expect(q).resolves.toBe('0x1');
  });

  it('closes the socket after a quiet spell', async () => {
    vi.useFakeTimers();
    let socket: FakeSocket | undefined;
    const rpc = createWsRpc('wss://chain.example', (u) => (socket = new FakeSocket(u)));
    const a = rpc.call<string>('chain_getFinalizedHead', []);
    socket!.open();
    await vi.waitFor(() => expect(socket!.sent).toHaveLength(1));
    socket!.reply(socket!.sent[0]!.id, { result: '0x1' });
    await a;
    expect(socket!.closed).toBe(false);
    await vi.advanceTimersByTimeAsync(IDLE_CLOSE_MS + 1);
    expect(socket!.closed).toBe(true);
  });

  it('createChain reads the balance over it: genesis check, finalized head, then the account storage', async () => {
    let socket: FakeSocket | undefined;
    const chain = createChain(undefined, undefined, {
      url: 'wss://chain.example',
      open: (u) => {
        socket = new FakeSocket(u);
        queueMicrotask(() => socket!.open());
        return socket;
      },
    });
    const answers: Record<string, unknown> = {
      chain_getBlockHash: GENESIS,
      chain_getFinalizedHead: '0xfeed',
      state_getStorage: '0x' + '00'.repeat(16) + '00'.repeat(15) + '0a' + '00'.repeat(48),
    };
    const p = chain.freeBalance('5EvU6gCF4AhpUTkN6cfCgK1TC8Hex7xbLTzK4X7TrjTVAyYR');
    for (let i = 0; i < 3; i++) {
      await vi.waitFor(() => expect(socket?.sent.length).toBeGreaterThan(i));
      const m = socket!.sent[i]!;
      socket!.reply(m.id, { result: answers[m.method] });
    }
    // 0x0a in the most significant byte of the 16-byte little-endian u128
    await expect(p).resolves.toBe(10n << 120n);
    expect(socket!.sent.map((m) => m.method)).toEqual([
      'chain_getBlockHash',
      'chain_getFinalizedHead',
      'state_getStorage',
    ]);
  });
});
