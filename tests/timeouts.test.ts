// Time limits and aborts on the network calls that used to wait forever (RPC read, faucet /chain, the faucet claim, enroll POST),
// the shared signal helpers, and the history-save result. No real network: every fetch is a fake.
import { getEventListeners } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { abortableSleep } from '../src/lib/flop/abort';
import { createChain, GENESIS, fundAndWait, ONE_FLOP } from '../src/lib/flop/chain';
import { createGateway, ENROLL_POST_TIMEOUT_MS, ENROLL_PURPOSE, EnrollUncertainError } from '../src/lib/flop/gateway';
import { memorySigner } from '../src/lib/flop/keys';
import { anySignal, isTimeoutError, READ_TIMEOUT_MS, timeoutSignal, WRITE_TIMEOUT_MS } from '../src/lib/flop/timeout';
import { fundOutcomeKey } from '../src/lib/faucet-text';
import { setupErrorOf } from '../src/chat/allowance';
import { identityFromSeed, json } from './helpers';

const seed = new Uint8Array(32).fill(3);
const address = identityFromSeed(seed).address;

/** Makes `AbortSignal.timeout(ms)` fire after 10 ms and records the `ms` that was asked for. */
function fastTimeouts() {
  const asked: number[] = [];
  const real = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    asked.push(ms);
    return real(10);
  });
  return asked;
}

/** A fetch that never answers until its signal aborts, then fails with the signal's reason (as a real fetch does). */
const hangsUntilAborted = ((_url: unknown, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    const s = init?.signal;
    if (!s) return; // no signal: waits forever (this is the bug the tests guard against)
    if (s.aborted) {
      reject(s.reason);
      return;
    }
    s.addEventListener('abort', () => reject(s.reason), { once: true });
  })) as typeof fetch;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('timeout helpers', () => {
  it('timeoutSignal aborts with TimeoutError after the time, and with the caller reason if the caller is first', async () => {
    const asked = fastTimeouts();
    const t = timeoutSignal(5_000);
    expect(asked).toEqual([5_000]);
    await new Promise((r) => setTimeout(r, 30));
    expect(t.aborted).toBe(true);
    expect(isTimeoutError(t.reason)).toBe(true);

    vi.restoreAllMocks();
    const c = new AbortController();
    const both = timeoutSignal(60_000, c.signal);
    const reason = new Error('user stopped');
    c.abort(reason);
    expect(both.aborted).toBe(true);
    expect(both.reason).toBe(reason);
    expect(isTimeoutError(both.reason)).toBe(false);
  });

  it('without AbortSignal.any, five timeouts leave no listener on a long-lived signal', async () => {
    vi.stubGlobal(
      'AbortSignal',
      Object.assign(function () {}, { timeout: AbortSignal.timeout.bind(AbortSignal) }),
    );
    fastTimeouts();
    const screen = new AbortController();
    const merged = Array.from({ length: 5 }, () => timeoutSignal(60_000, screen.signal));
    expect(getEventListeners(screen.signal, 'abort')).toHaveLength(5);
    await new Promise((r) => setTimeout(r, 40));
    expect(merged.every((m) => m.aborted && isTimeoutError(m.reason))).toBe(true);
    expect(getEventListeners(screen.signal, 'abort')).toHaveLength(0);
  });

  it('without AbortSignal.any, an abort of the long-lived signal also removes the other listeners', () => {
    vi.stubGlobal(
      'AbortSignal',
      Object.assign(function () {}, { timeout: AbortSignal.timeout.bind(AbortSignal) }),
    );
    const a = new AbortController();
    const b = new AbortController();
    anySignal([a.signal, b.signal]);
    a.abort();
    expect(getEventListeners(a.signal, 'abort')).toHaveLength(0);
    expect(getEventListeners(b.signal, 'abort')).toHaveLength(0);
  });

  it('anySignal works without AbortSignal.any (older browsers): first abort wins, already-aborted input is honoured', () => {
    vi.stubGlobal(
      'AbortSignal',
      Object.assign(function () {}, { timeout: AbortSignal.timeout.bind(AbortSignal) }),
    );
    expect(typeof (AbortSignal as unknown as { any?: unknown }).any).toBe('undefined');
    const a = new AbortController();
    const b = new AbortController();
    const merged = anySignal([a.signal, b.signal]);
    expect(merged.aborted).toBe(false);
    b.abort(new Error('b'));
    a.abort(new Error('a'));
    expect(merged.aborted).toBe(true);
    expect((merged.reason as Error).message).toBe('b');

    const done = new AbortController();
    done.abort(new Error('already'));
    expect((anySignal([new AbortController().signal, done.signal]).reason as Error).message).toBe('already');
  });
});

describe('RPC read (createChain)', () => {
  it('gives up after READ_TIMEOUT_MS instead of waiting forever', async () => {
    const asked = fastTimeouts();
    await expect(createChain(hangsUntilAborted, undefined, null).freeBalance(address)).rejects.toSatisfy(
      isTimeoutError,
    );
    expect(asked).toContain(READ_TIMEOUT_MS);
  });

  it('stops at once when the caller aborts, with the caller reason (not a timeout)', async () => {
    const c = new AbortController();
    const reason = new Error('screen went away');
    // the shared network check runs first and has only the time limit, so abort after it has answered
    const answered = ((url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { method: string; id: number };
      if (body.method === 'chain_getBlockHash')
        return Promise.resolve(json({ jsonrpc: '2.0', id: body.id, result: GENESIS }));
      return hangsUntilAborted(url as string, init);
    }) as typeof fetch;
    const q = createChain(answered, undefined, null).freeBalance(address, c.signal);
    await new Promise((r) => setTimeout(r, 20));
    c.abort(reason);
    await expect(q).rejects.toBe(reason);
  });

  it('while the shared network check is pending, a caller can abort its own wait (AbortError); the others still get the result', async () => {
    let answerGenesis!: () => void;
    const pending = new Promise<void>((r) => (answerGenesis = r));
    const fetchMock = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { method: string; id: number };
      if (body.method === 'chain_getBlockHash') await pending;
      const result =
        body.method === 'chain_getBlockHash' ? GENESIS : body.method === 'chain_getFinalizedHead' ? '0xabc' : null;
      return json({ jsonrpc: '2.0', id: body.id, result });
    }) as typeof fetch;
    const chain = createChain(fetchMock, undefined, null);
    const quitter = new AbortController();
    const first = chain.freeBalance(address, quitter.signal);
    const second = chain.freeBalance(address);
    quitter.abort();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    answerGenesis();
    await expect(second).resolves.toBe(0n);
  });

  it('an already-aborted caller fails at once; a silent network check fails every waiting caller with TimeoutError', async () => {
    const done = new AbortController();
    done.abort();
    await expect(
      createChain(hangsUntilAborted, undefined, null).freeBalance(address, done.signal),
    ).rejects.toMatchObject({
      name: 'AbortError',
    });

    fastTimeouts();
    const chain = createChain(hangsUntilAborted, undefined, null);
    const results = await Promise.allSettled([
      chain.freeBalance(address),
      chain.freeBalance(address, new AbortController().signal),
    ]);
    for (const r of results) expect(r.status === 'rejected' && isTimeoutError(r.reason)).toBe(true);
  });

  it('a call that answers in time still succeeds, and carries a signal', async () => {
    const signals: Array<AbortSignal | null | undefined> = [];
    const fetchMock = (async (_url: unknown, init?: RequestInit) => {
      signals.push(init?.signal);
      const body = JSON.parse(String(init?.body)) as { method: string; id: number };
      const result =
        body.method === 'chain_getBlockHash' ? GENESIS : body.method === 'chain_getFinalizedHead' ? '0xabc' : null;
      return json({ jsonrpc: '2.0', id: body.id, result });
    }) as typeof fetch;
    await expect(createChain(fetchMock, undefined, null).freeBalance(address)).resolves.toBe(0n);
    expect(signals).toHaveLength(3);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);
  });
});

describe('faucet', () => {
  // Testnet's faucet takes a signed claim; the signature's value does not matter here
  const sign = async () => new Uint8Array(64);
  it('/chain check: a timeout counts as "not this network" and is not remembered, so the next call asks again', async () => {
    const asked = fastTimeouts();
    const { requestFaucet: fresh } = await import('../src/lib/flop/chain');
    const r = await fresh(address, hangsUntilAborted);
    expect(r).toEqual({ ok: false, reason: 'chain_mismatch', message: '' });
    expect(asked).toContain(READ_TIMEOUT_MS);

    vi.restoreAllMocks();
    const calls: string[] = [];
    const ok = (async (url: string | URL | Request) => {
      calls.push(String(url).slice(String(url).indexOf('/', 8)));
      return json(String(url).endsWith('/chain') ? { network: 'testnet', genesisHash: GENESIS } : { ok: true });
    }) as typeof fetch;
    expect(await fresh(address, ok, undefined, sign)).toEqual({ ok: true });
    expect(calls).toEqual(['/chain', '/v1/testnet/agent-claims']);
  });

  it('the claim POST: a timeout rejects with TimeoutError (WRITE_TIMEOUT_MS); a caller abort wins with its own reason', async () => {
    const asked = fastTimeouts();
    const { requestFaucet: fresh } = await import('../src/lib/flop/chain');
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) =>
      String(url).endsWith('/chain')
        ? json({ network: 'testnet', genesisHash: GENESIS })
        : hangsUntilAborted(url, init)) as typeof fetch;
    await expect(fresh(address, fakeFetch, undefined, sign)).rejects.toSatisfy(isTimeoutError);
    expect(asked).toContain(WRITE_TIMEOUT_MS);

    vi.restoreAllMocks();
    const c = new AbortController();
    const reason = new Error('stop');
    const p = fresh(address, fakeFetch, c.signal, sign);
    await new Promise((r) => setTimeout(r, 10));
    c.abort(reason);
    await expect(p).rejects.toBe(reason);
  });

  const silentFaucet = async () => {
    fastTimeouts();
    const { requestFaucet: fresh } = await import('../src/lib/flop/chain');
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) =>
      String(url).endsWith('/chain')
        ? json({ network: 'testnet', genesisHash: GENESIS })
        : hangsUntilAborted(url, init)) as typeof fetch;
    return (a: string, _f?: typeof fetch, signal?: AbortSignal) => fresh(a, fakeFetch, signal, sign);
  };

  it('a claim that ran out of time goes on to the waiting loop; funds that arrived anyway count as arrived', async () => {
    const faucet = await silentFaucet();
    const phases: string[] = [];
    const balances = [0n, 0n, ONE_FLOP];
    let i = 0;
    const r = await fundAndWait({ freeBalance: async () => balances[Math.min(i++, 2)]! }, address, {
      faucet,
      onPhase: (p) => phases.push(p),
      sleep: async () => {},
    });
    expect(r.outcome).toBe('arrived');
    // 'waiting' means "request accepted", which is not known after a timeout
    expect(phases).toEqual(['requesting']);
  });

  it('a claim that ran out of time and no balance change ends as "noanswer" (not failed, not slow)', async () => {
    const faucet = await silentFaucet();
    const r = await fundAndWait({ freeBalance: async () => 0n }, address, { faucet, tries: 3, sleep: async () => {} });
    expect(r.outcome).toBe('noanswer');
    expect(fundOutcomeKey('noanswer')).toBe('faucet.noAnswer');
  });

  it('any other faucet error is still "failed"', async () => {
    const r = await fundAndWait({ freeBalance: async () => 0n }, address, {
      faucet: async () => {
        throw new TypeError('Failed to fetch');
      },
      sleep: async () => {},
    });
    expect(r.outcome).toBe('failed');
  });

  it('a failed first balance read is "unreadable" (the faucet is not asked), not a faucet failure', async () => {
    let asked = 0;
    const r = await fundAndWait(
      {
        freeBalance: async () => {
          throw new Error('rpc HTTP 503');
        },
      },
      address,
      {
        faucet: async () => (asked++, { ok: true }),
        sleep: async () => {},
      },
    );
    expect(r.outcome).toBe('unreadable');
    expect(asked).toBe(0);
    expect(fundOutcomeKey('unreadable')).toBe('acct.balanceError');
  });

  it('fundAndWait: aborting during the wait ends it at once as "cancelled", without another read', async () => {
    const c = new AbortController();
    let reads = 0;
    const chain = {
      freeBalance: async () => {
        reads++;
        return 0n;
      },
    };
    const p = fundAndWait(chain, address, {
      faucet: async () => ({ ok: true }),
      signal: c.signal,
      intervalMs: 60_000,
      tries: 5,
    });
    await new Promise((r) => setTimeout(r, 20));
    const t = Date.now();
    c.abort();
    expect((await p).outcome).toBe('cancelled');
    expect(Date.now() - t).toBeLessThan(500);
    expect(reads).toBe(1);
  });

  it('fundAndWait passes its signal to the balance read and to the faucet', async () => {
    const c = new AbortController();
    const seen: Array<AbortSignal | undefined> = [];
    let n = 0;
    const r = await fundAndWait(
      {
        freeBalance: async (_a, signal) => {
          seen.push(signal);
          return n++ === 0 ? 0n : ONE_FLOP;
        },
      },
      address,
      {
        faucet: async (_a, _f, signal) => (seen.push(signal), { ok: true }),
        signal: c.signal,
        intervalMs: 1,
        sleep: async () => {},
      },
    );
    expect(r.outcome).toBe('arrived');
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen.every((s) => s === c.signal)).toBe(true);
  });
});

describe('abortableSleep as used by the balance retry', () => {
  it('rejects at once when the screen goes away (signal aborted) and does not run later', async () => {
    const c = new AbortController();
    const p = abortableSleep(60_000, c.signal);
    c.abort(new Error('unmounted'));
    await expect(p).rejects.toThrow('unmounted');
  });
});

describe('enroll POST', () => {
  const NONCE = 'f286e5f4a3f3fe247d5dd3e6471d516893cee2d51662c59e0042591586533ccd';
  const challenge = () =>
    `api.flop.network wants you to enroll a FLOP devnet gateway key with your account:\n${address}\n\nAction: flop-devnet-enroll/v2\nPurpose: hermes-tools-v1\nGenesis: ${GENESIS}\nNonce: ${NONCE}\nIssued At: ${new Date().toISOString()}\nExpiration Time: ${new Date(Date.now() + 300_000).toISOString()}`;
  const withPost = (post: typeof fetch) =>
    (async (url: string | URL | Request, init?: RequestInit) =>
      String(url).includes('/challenge?')
        ? json({ message: challenge(), nonce: NONCE, expires_at: 1 })
        : post(url, init)) as typeof fetch;

  it('a POST that never answers fails as EnrollUncertainError(timedOut) after ENROLL_POST_TIMEOUT_MS (90 s)', async () => {
    const asked = fastTimeouts();
    const err = await createGateway(withPost(hangsUntilAborted))
      .enroll(memorySigner(seed), ENROLL_PURPOSE)
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EnrollUncertainError);
    expect((err as EnrollUncertainError).timedOut).toBe(true);
    expect(ENROLL_POST_TIMEOUT_MS).toBe(90_000);
    expect(asked).toContain(ENROLL_POST_TIMEOUT_MS);
    expect(asked).not.toContain(WRITE_TIMEOUT_MS);
    // the challenge read keeps the read limit (twice, as before)
    expect(asked).toContain(READ_TIMEOUT_MS * 2);
    expect(setupErrorOf(err)).toEqual({ key: 'chat.errSetupTimeout', retryable: true });
  });

  it('a dropped connection or an unreadable answer is EnrollUncertainError too (not timed out), with its own wording', async () => {
    const dropped = await createGateway(
      withPost((async () => {
        throw new TypeError('Failed to fetch');
      }) as unknown as typeof fetch),
    )
      .enroll(memorySigner(seed), ENROLL_PURPOSE)
      .catch((e: unknown) => e);
    expect(dropped).toBeInstanceOf(EnrollUncertainError);
    expect((dropped as EnrollUncertainError).timedOut).toBe(false);
    expect(setupErrorOf(dropped)).toEqual({ key: 'chat.errSetupUnknown', retryable: true });

    const garbled = await createGateway(
      withPost((async () => new Response('not json', { status: 201 })) as unknown as typeof fetch),
    )
      .enroll(memorySigner(seed), ENROLL_PURPOSE)
      .catch((e: unknown) => e);
    expect(garbled).toBeInstanceOf(EnrollUncertainError);
  });

  it('an HTTP answer (even an error) is not uncertain: it is the gateway’s decision', async () => {
    const err = await createGateway(
      withPost((async () =>
        json({ error: 'x', reason: 'wallet_unfunded' }, { status: 403 })) as unknown as typeof fetch),
    )
      .enroll(memorySigner(seed), ENROLL_PURPOSE)
      .catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(EnrollUncertainError);
  });

  it('a POST that answers in time succeeds and carries a signal; a plain network error is still the generic failure', async () => {
    let signal: AbortSignal | null | undefined;
    const e = await createGateway(
      withPost((async (_u: unknown, init?: RequestInit) => {
        signal = init?.signal;
        return json({ key: 'sk', model: 'm', remaining_quota: 1, expires_at: 2 }, { status: 201 });
      }) as typeof fetch),
    ).enroll(memorySigner(seed), ENROLL_PURPOSE);
    expect(e.key).toBe('sk');
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(setupErrorOf(new TypeError('Failed to fetch'))).toEqual({ key: 'chat.errSetup', retryable: true });
  });
});

describe('the caller’s signal reaches enroll, keyInfo, modelInfo and faucetLimits', () => {
  const stop = () => {
    const c = new AbortController();
    setTimeout(() => c.abort(), 5);
    return c.signal;
  };
  const NONCE = 'f286e5f4a3f3fe247d5dd3e6471d516893cee2d51662c59e0042591586533ccd';

  it('keyInfo and modelInfo stop at once on the caller’s abort (not after their own limit), and it is not a timeout', async () => {
    const g = createGateway(hangsUntilAborted);
    for (const err of [
      await g.keyInfo('sk', stop()).catch((e: unknown) => e),
      await g.modelInfo('m', stop()).catch((e: unknown) => e),
    ]) {
      expect(err).toBeInstanceOf(DOMException);
      expect(isTimeoutError(err)).toBe(false);
    }
  });

  it('faucetLimits gives up quietly (undefined) when the caller aborts', async () => {
    const { faucetLimits } = await import('../src/lib/flop/chain');
    expect(await faucetLimits(hangsUntilAborted, 60_000, stop())).toBeUndefined();
  });

  it('an abort during the enroll POST is not reported as an uncertain outcome; the challenge read is stopped too', async () => {
    const challenge = `api.flop.network wants you to enroll a FLOP devnet gateway key with your account:\n${address}\n\nAction: flop-devnet-enroll/v2\nPurpose: hermes-tools-v1\nGenesis: ${GENESIS}\nNonce: ${NONCE}\nIssued At: ${new Date().toISOString()}\nExpiration Time: ${new Date(Date.now() + 300_000).toISOString()}`;
    const postHangs = (async (url: string | URL | Request, init?: RequestInit) =>
      String(url).includes('/challenge?')
        ? json({ message: challenge, nonce: NONCE, expires_at: 1 })
        : hangsUntilAborted(url, init)) as typeof fetch;
    const err = await createGateway(postHangs)
      .enroll(memorySigner(seed), ENROLL_PURPOSE, stop())
      .catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(EnrollUncertainError);
    expect(isTimeoutError(err)).toBe(false);
    const readErr = await createGateway(hangsUntilAborted)
      .enroll(memorySigner(seed), ENROLL_PURPOSE, stop())
      .catch((e: unknown) => e);
    expect(isTimeoutError(readErr)).toBe(false);
  });
});
