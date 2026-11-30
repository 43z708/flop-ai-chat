// Hook for the payment source 'allowance' (devnet). Policy and conditions are at the top of allowance.ts.
// - Signing happens only once, when receiving the credits, and only when the user presses the button.
// - After the screen is unmounted (logout or login with another key), the continuation of pending work does not sign or save (live() = isLive).
// Why it is long (about 470 lines): the claim steps, bearer, balance reads, send slots and end detection are tangled through the same refs (reading, live, limits) and
// the same state. Splitting would pass a dozen refs and setters between hooks and make it harder to trace where signing and saving are allowed.
// The isLive checks before and after signing and saving are kept readable within this one file.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { abortableSleep } from '../../lib/flop/abort';
import { createChain, fundAndWait } from '../../lib/flop/chain';
import { createGateway, ENROLL_PURPOSE, EnrollUncertainError, GatewayError } from '../../lib/flop/gateway';
import { isLive, type Session } from '../../lib/flop/session';
import { classifySendError } from '../send-failure';
import { fundOutcomeKey, refusalDetails } from '../../lib/faucet-text';
import {
  endedReason,
  initialSetup,
  BALANCE_POLL_MS,
  chosenModeOf,
  ENROLL_SLOW_HINT_MS,
  MIN_BALANCE,
  RATE,
  RETRY_MS,
  setupErrorOf,
  spendOf,
  type EndReason,
} from '../allowance';
import {
  planckToFlop,
  type Budget,
  type ChatMode,
  type PaymentRail,
  type RailState,
  type SendFailure,
  type Setup,
  type WalletBalance,
} from '../payment';
import { cleanSummary, SUMMARY_TOKENS, summaryRequest } from '../context';
import { clearBearer, loadBearer, saveBearer, type StoredBearer } from '../store';

interface Ready {
  bearer: StoredBearer;
  remaining?: number;
  /** When `remaining` was last read successfully (epoch ms). undefined when the last read failed or none was made */
  remainingAt?: number;
  maxTokens: number;
  /** Input limit (tokens) */
  promptTokens: number;
  /** Search if the credit's model supports tools */
  mode: ChatMode;
  /** Whether the model is in the latest /v1/models (undefined or false if absent or unreadable) */
  listed?: boolean;
}

/** With enabled: false, no network and no signing (when shown as an unusable method in rails.ts) */
export function useAllowanceRail(session: Session, enabled = true, locale = 'en'): PaymentRail {
  const gateway = useMemo(() => createGateway(), []);
  const chain = useMemo(() => createChain(), []);
  const [state, setState] = useState<RailState>({ status: 'loading' });
  const [ready, setReady] = useState<Ready | undefined>();
  const [wallet, setWallet] = useState<WalletBalance>({ status: 'loading' });
  const reading = useRef<Promise<bigint | undefined> | null>(null);
  // After the screen is unmounted (logout or login with another key), the continuation of pending work does not sign or save
  const mounted = useRef(true);
  // Aborted when the screen goes away: stops waits and reads that are still running (a new one per mount, for StrictMode)
  const lifetime = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    mounted.current = true;
    const c = new AbortController();
    lifetime.current = c;
    return () => {
      mounted.current = false;
      c.abort();
    };
  }, []);
  const live = useCallback(() => mounted.current && isLive(session), [session]);
  // If the gateway says the balance is insufficient, ask the faucet regardless of balance (when the gateway's minimum rises above 1 FLOP)
  const forceFaucet = useRef(false);

  /** Rewrite the step state only while preparing */
  const patchSetup = useCallback((f: (s: Setup) => Setup) => {
    setState((s) => (s.status === 'setup' ? { status: 'setup', ...f(s) } : s));
  }, []);

  const end = useCallback(
    async (reason: EndReason) => {
      if (!live()) return;
      await clearBearer(session);
      setReady(undefined);
      setState({ status: 'ended', reason });
    },
    [session, live],
  );

  /**
   * Read the balance. While preparing, reflect it in step funds. undefined if unreadable.
   * However many times it is called at once, the RPC runs only once (periodic refresh, button and post-faucet overlap)
   */
  const readBalance = useCallback((): Promise<bigint | undefined> => {
    if (reading.current) return reading.current;
    setWallet((w) => ({ ...w, status: 'loading' }));
    const run = (async () => {
      // The FLOP RPC sometimes returns 503 (without CORS headers; observed 2026-11-12). Re-read once on a transient failure
      // If unreadable (undefined), re-read once below, and if still unreadable set wallet.status to 'error'
      const signal = lifetime.current?.signal;
      let planck = await chain.freeBalance(session.address, signal).catch(() => undefined);
      if (planck === undefined && live()) {
        try {
          await abortableSleep(RETRY_MS, signal);
        } catch {
          // The screen went away during the wait: stop here, there is nothing left to update
          return undefined;
        }
        planck = await chain.freeBalance(session.address, signal).catch(() => undefined);
      }
      if (!live()) return planck;
      if (planck === undefined) {
        // Keep the previously read value and only indicate that reading failed
        setWallet((w) => ({ ...w, status: 'error' }));
        patchSetup((s) =>
          s.funds.status === 'busy' && s.funds.busyKey !== 'chat.funds.checking'
            ? s
            : s.funds.status === 'done'
              ? s
              : {
                  ...s,
                  funds: {
                    ...s.funds,
                    status: 'error',
                    busyKey: undefined,
                    errorKey: 'chat.funds.errCheck',
                    retryable: true,
                  },
                },
        );
        return;
      }
      const flop = planckToFlop(planck);
      const enough = planck >= MIN_BALANCE && !forceFaucet.current;
      setWallet({ flop, status: 'ok', at: Date.now() });
      patchSetup((s) => {
        // While the faucet funds are being received, fund() holds the state until they arrive
        if (s.funds.status === 'busy' && s.funds.busyKey !== 'chat.funds.checking')
          return { ...s, funds: { ...s.funds, balanceFlop: flop } };
        // Do not clear the faucet and gateway failure messages until the balance is sufficient
        if (s.funds.status === 'error' && s.funds.errorKey !== 'chat.funds.errCheck' && !enough)
          return { ...s, funds: { ...s.funds, balanceFlop: flop } };
        return {
          ...s,
          funds: {
            minFlop: s.funds.minFlop,
            balanceFlop: flop,
            status: enough ? 'done' : 'todo',
          },
        };
      });
      return planck;
    })();
    reading.current = run;
    void run.finally(() => {
      reading.current = null;
    });
    return run;
  }, [chain, session, live, patchSetup]);

  const becomeReady = useCallback(
    async (bearer: StoredBearer) => {
      // Check the received model against the latest /v1/models before using it (OpenAPI enroll: "the returned model and registry scope
      // must be validated against a fresh catalog before caching/use"). If unreadable, proceed with the default limit
      const info = await gateway.modelInfo(bearer.model, lifetime.current?.signal).catch(() => ({
        completionTokens: 512,
        promptTokens: 8192,
        listed: undefined,
        tools: undefined,
      }));
      const chosen = chosenModeOf(bearer);
      const base: Ready = {
        bearer,
        // The kind uses the choice made when receiving (it does not change if /v1/models is unreadable or the model briefly drops out of the list).
        // But if the list clearly shows the model does not support tools, do not send tools (sending would fail)
        mode: chosen === 'tools' && info.tools === false ? 'simple' : chosen,
        maxTokens: info.completionTokens,
        promptTokens: info.promptTokens,
        listed: info.listed,
      };
      setReady(base);
      setState({ status: 'ready' });
      try {
        const k = await gateway.keyInfo(bearer.key, lifetime.current?.signal);
        setReady((r) =>
          r?.bearer.key === bearer.key ? { ...r, remaining: k.remainingQuota, remainingAt: Date.now() } : r,
        );
      } catch (e) {
        if (e instanceof GatewayError && e.status === 401) {
          if (e.code.includes('expired')) return end('expired');
          if (!live()) return;
          await clearBearer(session);
          setReady(undefined);
          setState(initialSetup());
          void readBalance();
        }
      }
    },
    [gateway, session, end, live, readBalance],
  );

  // On startup: use the stored bearer if any. Otherwise show the steps and read the balance. The balance is always read (shown in the bar)
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    void (async () => {
      const stored = await loadBearer(session);
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- `alive` is set to false by the cleanup below while this awaits; TypeScript cannot see it
      if (!alive) return;
      if (stored) {
        void readBalance();
        return becomeReady(stored);
      }
      setState(initialSetup());
      await readBalance();
    })();
    // When the balance changes through the faucet in the account menu, update step funds to match
    const onBalance = () => void readBalance();
    window.addEventListener('flop:balance-changed', onBalance);
    return () => {
      alive = false;
      window.removeEventListener('flop:balance-changed', onBalance);
    };
  }, [session, becomeReady, readBalance, enabled]);

  // Re-read the balance periodically (only while the tab is visible). Keep the balance current even in the form that pays from a wallet
  useEffect(() => {
    if (!enabled) return;
    const tick = () => {
      if (document.visibilityState === 'visible') void readBalance();
    };
    const id = setInterval(tick, BALANCE_POLL_MS);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [enabled, readBalance]);

  /** Step funds: receive from the faucet and wait until it arrives in a finalized block (only when the button is pressed) */
  const fund = useCallback(async () => {
    if (!live()) return;
    patchSetup((s) => ({
      ...s,
      funds: { ...s.funds, status: 'busy', busyKey: 'chat.funds.requesting', errorKey: undefined, details: undefined },
    }));
    const r = await fundAndWait(chain, session.address, {
      skipIfAtLeast: forceFaucet.current ? undefined : MIN_BALANCE,
      sign: (m) => session.signer.sign(m),
      live,
      signal: lifetime.current?.signal,
      tries: 30,
      onPhase: (p) =>
        patchSetup((s) => ({
          ...s,
          funds: { ...s.funds, busyKey: p === 'waiting' ? 'chat.funds.waiting' : 'chat.funds.requesting' },
        })),
      onBalance: (b) => {
        setWallet({ flop: planckToFlop(b), status: 'ok', at: Date.now() });
        patchSetup((s) => ({ ...s, funds: { ...s.funds, balanceFlop: planckToFlop(b) } }));
      },
    });
    const outcome = r.outcome;
    if (outcome === 'cancelled' || !live()) return;
    if (outcome === 'arrived' || outcome === 'enough') {
      forceFaucet.current = false;
      patchSetup((s) => ({ ...s, funds: { ...s.funds, status: 'done', busyKey: undefined, errorKey: undefined } }));
      window.dispatchEvent(new Event('flop:balance-changed'));
      return;
    }
    if (outcome === 'unreadable') {
      // The balance could not be read, so the faucet was not asked. Show "balance unavailable" with its re-check button
      patchSetup((s) => ({
        ...s,
        funds: { ...s.funds, status: 'error', busyKey: undefined, errorKey: 'chat.funds.errCheck', retryable: true },
      }));
      return;
    }
    patchSetup((s) => ({
      ...s,
      funds: {
        ...s.funds,
        status: 'error',
        busyKey: undefined,
        errorKey: fundOutcomeKey(outcome),
        details: refusalDetails(r.refusal, locale),
        retryable: true,
        at: Date.now(),
      },
    }));
  }, [chain, session, live, patchSetup, locale]);

  /**
   * Step claim: sign and receive the credits (only when the button is pressed). Always for a model with tools
   * (purpose hermes-tools-v1), unless FLOP refuses that now ('simple': no purpose) or an earlier attempt with an
   * unknown outcome fixed the kind; the user's switch then decides per message whether tools go with it.
   */
  const claim = useCallback(
    async (mode: ChatMode = 'tools') => {
      if (!live()) return;
      patchSetup((s) => ({
        ...s,
        claim: {
          status: 'busy',
          // A wallet shows its own window for the signature: point the user to it
          busyKey: session.tx.mode === 'wallet' ? 'chat.claim.walletSigning' : 'chat.claim.signing',
          lockedMode: s.claim?.lockedMode,
        },
      }));
      // The enroll POST may take long (its limit is 90 s): after a while, say so instead of looking frozen
      const slow = setTimeout(() => {
        if (!live()) return;
        patchSetup((s) =>
          s.claim?.status === 'busy' ? { ...s, claim: { ...s.claim, busyKey: 'chat.claim.slow' } } : s,
        );
      }, ENROLL_SLOW_HINT_MS);
      try {
        const e = await gateway.enroll(
          session.signer,
          mode === 'tools' ? ENROLL_PURPOSE : undefined,
          lifetime.current?.signal,
        );
        if (!live()) return;
        const bearer: StoredBearer = {
          key: e.key,
          model: e.model,
          expiresAt: e.expiresAt,
          initialQuota: e.remainingQuota,
          mode,
        };
        await saveBearer(session, bearer);
        await becomeReady(bearer);
      } catch (e) {
        // The screen went away or the login changed while waiting: there is nothing left to show
        if (!live()) return;
        const ended = endedReason(e);
        if (ended) {
          await end(ended);
          return;
        }
        if (e instanceof GatewayError && e.code === 'wallet_unfunded') {
          // Return to step 2. Prefer the gateway's decision, and next ask the faucet regardless of balance
          forceFaucet.current = true;
          patchSetup((s) => ({
            funds: { ...s.funds, status: 'error', errorKey: 'chat.errUnfunded', retryable: true },
            // The lock from an earlier attempt with an unknown outcome stays: that attempt may still have been applied
            claim: { status: 'todo', lockedMode: s.claim?.lockedMode },
          }));
          return;
        }
        const { key, retryable } = setupErrorOf(e);
        // An enroll with an unknown outcome may already have been applied for this chat type: keep it for the next attempt
        const lockedMode = e instanceof EnrollUncertainError ? mode : undefined;
        patchSetup((s) => ({
          ...s,
          claim: {
            status: 'error',
            errorKey: key,
            retryable,
            at: Date.now(),
            lockedMode: lockedMode ?? s.claim?.lockedMode,
          },
        }));
      } finally {
        clearTimeout(slow);
      }
    },
    [gateway, session, live, becomeReady, end, patchSetup],
  );

  const readRemaining = useCallback(
    async (key: string) => {
      // Even if the remainder cannot be read, do not stop the chat (just do not update the display)
      const k = await gateway.keyInfo(key, lifetime.current?.signal).catch(() => undefined);
      // A failed read leaves the old number on screen but marks it as not current
      setReady((r) =>
        r?.bearer.key === key
          ? k
            ? { ...r, remaining: k.remainingQuota, remainingAt: Date.now() }
            : { ...r, remainingAt: undefined }
          : r,
      );
      return k?.remainingQuota;
    },
    [gateway],
  );

  const refresh = useCallback(async () => {
    if (ready) return readRemaining(ready.bearer.key);
    void readBalance();
    return undefined;
  }, [ready, readRemaining, readBalance]);

  const send: PaymentRail['send'] = useCallback(
    async ({ messages, mode, signal, onText, locale, onTools, onStep, takeSlot, onWait }) => {
      if (!ready) throw new Error('not ready');
      const before = ready.remaining;
      if (mode === 'tools' && ready.mode === 'tools') {
        // Search: round-trip with tools through the AI SDK (heavy, so load it only now)
        const { runAgent } = await import('../agent');
        const r = await runAgent({
          bearer: ready.bearer.key,
          model: ready.bearer.model,
          messages,
          maxTokens: ready.maxTokens,
          promptTokens: ready.promptTokens,
          locale,
          address: session.address,
          onStep,
          signal,
          onText,
          onTools: (t) => onTools?.(t),
          takeSlot,
          onWait,
        });
        return {
          text: r.text,
          finishReason: r.finishReason,
          spend: spendOf(r, before, await readRemaining(ready.bearer.key)),
          tools: r.tools,
        };
      }
      const r = await gateway.streamChat({
        bearer: ready.bearer.key,
        model: ready.bearer.model,
        messages,
        maxTokens: ready.maxTokens,
        signal,
        onText,
      });
      return {
        text: r.text,
        finishReason: r.finishReason,
        spend: spendOf(r, before, await readRemaining(ready.bearer.key)),
      };
    },
    [gateway, ready, readRemaining, session],
  );

  /** Summarize older exchanges beyond the input limit (a single send without tools, for either kind) */
  const summarize: PaymentRail['summarize'] = useCallback(
    async ({ previous, messages, signal }) => {
      if (!ready) throw new Error('not ready');
      const r = await gateway.streamChat({
        bearer: ready.bearer.key,
        model: ready.bearer.model,
        messages: summaryRequest({ previous, messages, model: ready.bearer.model, promptTokens: ready.promptTokens }),
        maxTokens: Math.min(ready.maxTokens, SUMMARY_TOKENS),
        signal,
        onText: () => {},
      });
      const text = cleanSummary(r.text);
      if (!text) throw new Error('empty summary');
      void readRemaining(ready.bearer.key);
      return text;
    },
    [gateway, ready, readRemaining],
  );

  /** Check with keys/me before deciding it ended (a 402 or a mid-stream error may be unrelated to the user's credits) */
  const confirmEnded = useCallback(async (): Promise<EndReason | 'lost' | undefined> => {
    if (!ready) return;
    try {
      const k = await gateway.keyInfo(ready.bearer.key, lifetime.current?.signal);
      setReady((r) =>
        r?.bearer.key === ready.bearer.key ? { ...r, remaining: k.remainingQuota, remainingAt: Date.now() } : r,
      );
      if (k.remainingQuota <= 0) return 'exhausted';
      if (k.expiresAt !== null && k.expiresAt <= Date.now()) return 'expired';
      return;
    } catch (e) {
      if (e instanceof GatewayError && e.status === 401) return endedReason(e) ?? 'lost';
      return endedReason(e);
    }
  }, [gateway, ready]);

  const fail = useCallback(
    async (e: unknown, elapsedMs = 0): Promise<SendFailure> => {
      // Everything that can be said from the answer alone (see send-failure.ts); only a credentials question needs a read
      const c = classifySendError(e, elapsedMs);
      if (c !== 'confirm') return c;
      const ended = await confirmEnded();
      if (ended === 'lost') {
        // Within the deadline, claiming again reissues a bearer for the same credits (re-enroll only swaps the bearer)
        if (!live()) return { key: 'chat.errReply' };
        await clearBearer(session);
        setReady(undefined);
        setState(initialSetup());
        void readBalance();
        return { key: 'chat.errKeyLost' };
      }
      if (ended) {
        await end(ended);
        return { key: 'chat.errEnded' };
      }
      return { key: 'chat.errReply' };
    },
    [confirmEnded, end, session, live, readBalance],
  );

  // Before receiving and after ending, also show a meter at 0 remaining (on devnet this number is everything usable)
  const budget: Budget | undefined = ready
    ? {
        source: 'allowance',
        model: ready.bearer.model,
        remainingFlop: ready.remaining,
        remainingAt: ready.remainingAt,
        initialFlop: ready.bearer.initialQuota,
        expiresAt: ready.bearer.expiresAt,
        rate: RATE,
        listed: ready.listed,
        toolsDropped: ready.bearer.mode === 'tools' && ready.mode === 'simple',
      }
    : state.status === 'loading'
      ? undefined
      : { source: 'allowance', remainingFlop: 0, rate: RATE };

  return {
    state,
    budget,
    wallet: { ...wallet, refresh: () => void readBalance() },
    limits: ready
      ? {
          maxTokens: ready.maxTokens,
          promptTokens: ready.promptTokens,
          tools:
            ready.mode === 'tools'
              ? { available: true as const }
              : { available: false as const, reason: chosenModeOf(ready.bearer) === 'simple' ? 'key' : 'model' },
        }
      : undefined,
    fund,
    claim,
    send,
    summarize,
    fail,
    refresh,
  };
}
