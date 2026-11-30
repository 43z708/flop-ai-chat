// JSON-RPC over one WebSocket, for the chain reads in chain.ts (genesis, finalized head, an account's storage).
// Testnet's HTTP JSON-RPC sends no CORS headers (checked 2026-11-26: OPTIONS answers 404 and a POST carries no
// Access-Control-Allow-Origin), so a browser can read the chain only over its WebSocket, which has no CORS.
// The socket opens on the first call and closes after IDLE_CLOSE_MS without a call; a dropped socket fails the calls
// waiting on it, and the next call opens a new one. Only reads go through here; nothing is signed or submitted.

export const IDLE_CLOSE_MS = 30_000;

/** The parts of the browser's WebSocket that this client uses (a fake one in unit tests) */
export interface SocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (ev: { data?: unknown }) => void): void;
}

export type SocketFactory = (url: string) => SocketLike;

interface Pending {
  /** The socket the call went out on: only that one's end fails it */
  on: SocketLike;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

export function createWsRpc(url: string, open: SocketFactory = (u) => new WebSocket(u)) {
  let socket: SocketLike | undefined;
  let ready: Promise<SocketLike> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let id = 0;
  const pending = new Map<number, Pending>();

  function failAll(on: SocketLike, err: Error) {
    for (const [n, p] of pending) {
      if (p.on !== on) continue;
      pending.delete(n);
      p.reject(err);
    }
  }

  function connect(): Promise<SocketLike> {
    ready ??= new Promise<SocketLike>((resolve, reject) => {
      const s = open(url);
      socket = s;
      let opened = false;
      s.addEventListener('open', () => {
        opened = true;
        resolve(s);
      });
      s.addEventListener('message', (ev) => {
        let msg: { id?: unknown; result?: unknown; error?: { message?: string } };
        try {
          msg = JSON.parse(String(ev.data)) as typeof msg;
        } catch {
          return;
        }
        if (typeof msg.id !== 'number') return;
        const p = pending.get(msg.id);
        if (!p) return;
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`rpc: ${msg.error.message ?? 'error'}`));
        else p.resolve(msg.result);
        scheduleIdleClose();
      });
      const down = () => {
        if (socket === s) {
          socket = undefined;
          ready = undefined;
        }
        if (!opened) reject(new Error('rpc socket did not open'));
        failAll(s, new Error('rpc socket closed'));
      };
      s.addEventListener('close', down);
      s.addEventListener('error', down);
    });
    return ready;
  }

  function scheduleIdleClose() {
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => {
      if (pending.size > 0 || !socket) return;
      const s = socket;
      socket = undefined;
      ready = undefined;
      s.close();
    }, IDLE_CLOSE_MS);
  }

  /** One call. `signal` ends the wait (the time limit is the caller's, as for the HTTP reads) */
  async function call<T>(method: string, params: unknown[], signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted();
    const connecting = connect();
    const opening = socket;
    let s: SocketLike;
    try {
      s = await withSignal(connecting, signal);
    } catch (e) {
      // The wait ended before the socket opened: drop it, so the next call starts a new one
      if (signal?.aborted && opening && opening === socket && opening.readyState === 0) {
        socket = undefined;
        ready = undefined;
        opening.close();
      }
      throw e;
    }
    const n = ++id;
    const result = new Promise<unknown>((resolve, reject) => pending.set(n, { on: s, resolve, reject }));
    s.send(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }));
    try {
      return (await withSignal(result, signal)) as T;
    } finally {
      pending.delete(n);
      scheduleIdleClose();
    }
  }

  return { call };
}

function withSignal<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}
