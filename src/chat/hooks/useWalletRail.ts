// Payment source 'wallet': a direct session with a listed miner, paid from the $FLOP in the user's account
// (src/chat/wallet.ts; engine src/lib/flop/direct/). Steps: funds (faucet, as for credits), then connect to the miner
// (tariff and the miners' seats, nothing signed); once connected the input is ready by itself, with a toast. The first
// message opens a channel (one signature): sending it is the user's go-ahead, within the caps of docs/architecture.md.
// - The engine is lib/flop/direct/pool.ts: it picks the miner (route.ts; automatic or the user's pick), closes a
//   channel after 10 answers, and never makes a message wait for a settlement.
// - Connects only while this source is selected. Switching away, logging out or going idle closes the channel in the
//   background (settlement can take minutes); a closed tab cannot settle (docs/architecture.md).
// - After logout or login with another key the engine refuses to sign or send (isLive), and this hook stops updating.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createChain, fundAndWait } from '../../lib/flop/chain';
import type { DirectMessage } from '../../lib/flop/direct/engine';
import type { DirectPool, PoolStatus } from '../../lib/flop/direct/pool';
import { LISTED_MINERS } from '../../lib/flop/direct/miners';
import type { MinerChoice, MinerLoad } from '../../lib/flop/direct/route';
import { isModelId } from '../../lib/flop/gateway';
import { isLive, type Session } from '../../lib/flop/session';
import { fundOutcomeKey, refusalDetails } from '../../lib/faucet-text';
import { BALANCE_POLL_MS } from '../allowance';
import { cleanSummary, SUMMARY_TOKENS, summaryRequest } from '../context';
import {
  planckToFlop,
  type Budget,
  type PaymentRail,
  type RailState,
  type Setup,
  type WalletBalance,
} from '../payment';
import { dismissToast, toast } from '../toast';
import {
  DIRECT_MAX_TOKENS,
  directFailureOf,
  formatPlanck,
  IDLE_ASK_MS,
  IDLE_CLOSE_MS,
  isOpenStep,
  PROBE_MAX_TOKENS,
  PROBE_MESSAGES,
  TURN_STEP_NOTE,
  WALLET_MIN_BALANCE,
  type DepositView,
  type Settlement,
} from '../wallet';
import { useT } from './contexts';

const loadEngine = () => import('../../lib/flop/direct/pool');

/** Longest silence of a direct turn with tools (the SDK's turn limit, TURN_TIMEOUT_SECONDS in engine.ts: 300 s). */
const DIRECT_TURN_SILENCE_MS = 300_000;

/** How often the miners' seats are read again while the method is in use. */
const LOADS_POLL_MS = 30_000;

/** The settlement line of the bar, from the pool's status. */
function settlementFrom(p: PoolStatus): Settlement {
  if (p.settling > 0) return { status: 'settling', lockedPlanck: p.settlingPlanck };
  if (p.activeMinerId && p.openPlanck > 0n) return { status: 'open', lockedPlanck: p.openPlanck };
  if (p.last?.status === 'settled') return { status: 'settled', paidPlanck: p.last.planck, at: p.last.at };
  if (p.last) return { status: 'unsettled', lockedPlanck: p.last.planck, at: p.last.at };
  return { status: 'none' };
}

/** The smallest context of the listed miners: the input limit must fit wherever a message is routed. */
// With no miner listed (testnet before its first miners) nothing is sent, so the value is only a placeholder
const CONTEXT_TOKENS = LISTED_MINERS.length > 0 ? Math.min(...LISTED_MINERS.map((m) => m.contextTokens)) : 0;

export function useWalletRail(session: Session, enabled: boolean, selected = false, locale = 'en'): PaymentRail {
  const active = enabled && selected;
  const t = useT();
  const tRef = useRef(t);
  tRef.current = t;
  /** The settlement already announced (a toast once per finished channel) */
  const announced = useRef(0);
  /** The model change already announced */
  const announcedModel = useRef(0);
  const chain = useMemo(() => createChain(), []);
  const [state, setState] = useState<RailState>({ status: 'loading' });
  const [wallet, setWallet] = useState<WalletBalance>({ status: 'loading' });
  const [pool, setPool] = useState<PoolStatus>({ openPlanck: 0n, settling: 0, settlingPlanck: 0n, models: {} });
  const [loads, setLoads] = useState<ReadonlyMap<string, MinerLoad>>(new Map());
  const [choice, setChoice] = useState<MinerChoice>('auto');
  const choiceRef = useRef<MinerChoice>('auto');
  const activeMiner = LISTED_MINERS.find((m) => m.id === pool.activeMinerId);
  // The model for the prompt and the bar: the open channel's, else the picked miner's, else the first one read
  const nextMiner = activeMiner ?? LISTED_MINERS.find((m) => m.id === choice);
  // The names come from the miners' proofs (external data): only what looks like a model slug is shown or used
  const shownModels = useMemo(
    () => Object.fromEntries(Object.entries(pool.models).filter(([, m]) => isModelId(m))),
    [pool.models],
  );
  const nextModel =
    (nextMiner ? shownModels[nextMiner.id] : undefined) ??
    LISTED_MINERS.map((m) => shownModels[m.id]).find((x) => x !== undefined);
  const mounted = useRef(true);
  const lifetime = useRef<AbortController | undefined>(undefined);
  const engine = useRef<Promise<DirectPool> | undefined>(undefined);
  /** Connected on this page with the caps known (memory only; a reload connects again) */
  const connected = useRef(false);
  /** The caps, shown under the input before every send (sending is the go-ahead) */
  const [caps, setCaps] = useState<{ channelPlanck: bigint; budgetPlanck: bigint } | undefined>(undefined);
  /** The turn still running (the SDK serves one at a time) */
  const inflight = useRef<Promise<unknown>>(Promise.resolve());
  const idle = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const idleAsk = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** While idle and visible: when the settlement starts by itself (the page asks first) */
  const [idleUntil, setIdleUntil] = useState<number | undefined>(undefined);
  /** While a channel opens: the step, when it began, and when the open began */
  const [opening, setOpening] = useState<DepositView['opening']>(undefined);
  /** The miner of the open channel, read by the idle timer */
  const openMiner = useRef<string | undefined>(undefined);
  const live = useCallback(() => mounted.current && isLive(session), [session]);
  /** Whether direct payment is the selected method now (a queued message must not pay after the user left it) */
  const activeRef = useRef(active);
  activeRef.current = active;
  /** Bumped when the engine is disposed: a turn queued before that never runs */
  const generation = useRef(0);
  /** Escrow locked by every engine on this page (planck): the confirmed budget is for the whole page */
  const pageSpent = useRef(0n);

  const patchSetup = useCallback((f: (s: Setup) => Setup) => {
    setState((s) => (s.status === 'setup' ? { status: 'setup', ...f(s) } : s));
  }, []);

  /** The page's engine: one chain connection for every channel (connects once; signs nothing by connecting). */
  const connect = useCallback((): Promise<DirectPool> => {
    if (engine.current) return engine.current;
    const mine: { pool?: DirectPool } = {};
    const pending: Promise<DirectPool> = loadEngine()
      .then((m) =>
        m.DirectPool.connect({
          session,
          maxTokens: DIRECT_MAX_TOKENS,
          spentBefore: pageSpent.current,
          // The devnet RPC answered large requests slowly (2026-11-24): say why connecting takes longer
          onSlow: () => {
            // Not after a logout, another key, or a switch away (this engine is no longer the page's)
            if (!live() || engine.current !== pending) return;
            toast({ id: 'direct', kind: 'busy', scope: 'setup', text: tRef.current('chat.direct.connectingSlow') });
            patchSetup((s) =>
              s.direct?.status === 'busy'
                ? { ...s, direct: { ...s.direct, busyKey: 'chat.direct.connectingSlow' } }
                : s,
            );
          },
          onChange: () => {
            const p = mine.pool;
            // Only the current engine moves the page total; an earlier one settling later changes nothing in it
            if (!p || p.isEnded()) return;
            pageSpent.current = p.spent();
            if (!mounted.current) return;
            const st = p.status();
            openMiner.current = st.activeMinerId;
            setPool(st);
            // A finished settlement is told once, as a toast (the bar keeps the running one)
            if (st.last && st.last.at > announced.current) {
              announced.current = st.last.at;
              const amount = formatPlanck(st.last.planck, locale);
              toast(
                st.last.status === 'settled'
                  ? { kind: 'ok', text: tRef.current('chat.direct.settled', { p: amount }) }
                  : { kind: 'error', text: tRef.current('chat.direct.unsettled', { p: amount }) },
              );
            }
            // A miner now serves another model: the next channel uses it, and the bar shows it. Said once
            if (st.modelChange && st.modelChange.at > announcedModel.current && isModelId(st.modelChange.to)) {
              announcedModel.current = st.modelChange.at;
              toast({ kind: 'info', text: tRef.current('chat.direct.modelChanged', { m: st.modelChange.to }) });
            }
          },
        }),
      )
      .then((p) => {
        mine.pool = p;
        return p;
      })
      .catch((e: unknown) => {
        if (engine.current === pending) engine.current = undefined;
        throw e;
      });
    engine.current = pending;
    return pending;
  }, [session, locale, patchSetup, live]);

  /** Close the open channel in the background (its settlement shows in the bar). The next message opens a new one. */
  const closeChat = useCallback(() => {
    clearTimeout(idle.current);
    clearTimeout(idleAsk.current);
    setIdleUntil(undefined);
    void engine.current?.then((e) => e.closeActive()).catch(() => undefined);
  }, []);

  /** Leave the method: close every channel and disconnect once they have settled. */
  const dispose = useCallback(() => {
    clearTimeout(idle.current);
    clearTimeout(idleAsk.current);
    setIdleUntil(undefined);
    setOpening(undefined);
    generation.current += 1;
    // The confirmed limits stay for the page: coming back needs no new confirmation, and the page total so far
    // (pageSpent) still counts against them
    const e = engine.current;
    engine.current = undefined;
    void e
      ?.then((x) => {
        pageSpent.current = x.spent();
        x.dispose();
      })
      .catch(() => undefined);
  }, []);

  const readLoads = useCallback(async () => {
    const e = await engine.current?.catch(() => undefined);
    if (!e) return;
    const l = await e.loads().catch(() => undefined);
    if (l && mounted.current) setLoads(l);
  }, []);

  useEffect(() => {
    mounted.current = true;
    const c = new AbortController();
    lifetime.current = c;
    return () => {
      mounted.current = false;
      c.abort();
      dispose();
    };
  }, [dispose]);

  const readBalance = useCallback(async (): Promise<bigint | undefined> => {
    setWallet((w) => ({ ...w, status: 'loading' }));
    const planck = await chain.freeBalance(session.address, lifetime.current?.signal).catch(() => undefined);
    if (!live()) return planck;
    if (planck === undefined) {
      setWallet((w) => ({ ...w, status: 'error' }));
      // The first read failed (the chain refused or timed out): say so with "Check balance again", not a spinner
      patchSetup((s) =>
        s.funds.status === 'busy' && s.funds.busyKey === 'chat.funds.checking'
          ? { ...s, funds: { ...s.funds, status: 'error', busyKey: undefined, errorKey: 'chat.funds.errCheckWallet' } }
          : s,
      );
      return;
    }
    const enough = planck >= WALLET_MIN_BALANCE;
    setWallet({ flop: planckToFlop(planck), status: 'ok', at: Date.now() });
    patchSetup((s) =>
      s.funds.status === 'busy' && s.funds.busyKey !== 'chat.funds.checking'
        ? { ...s, funds: { ...s.funds, balanceFlop: planckToFlop(planck) } }
        : {
            ...s,
            funds: {
              minFlop: s.funds.minFlop,
              balanceFlop: planckToFlop(planck),
              // A failed read is over once a read succeeds; a failed faucet request stays until enough arrives
              status: enough
                ? 'done'
                : s.funds.status === 'error' && s.funds.errorKey !== 'chat.funds.errCheckWallet'
                  ? 'error'
                  : 'todo',
              errorKey: enough || s.funds.errorKey === 'chat.funds.errCheckWallet' ? undefined : s.funds.errorKey,
              details: enough ? undefined : s.funds.details,
            },
          },
    );
    return planck;
  }, [chain, session, live, patchSetup]);

  /** Step direct: connect (automatic once the balance is enough). Nothing is signed or paid by connecting, so the input
   * opens by itself once the caps are known; a toast says so. A failure stays in the steps with "Try again". */
  const prepare = useCallback(async () => {
    const minerId = choiceRef.current === 'auto' ? 'auto' : choiceRef.current;
    patchSetup((s) => ({ ...s, direct: { minerId, status: 'busy', busyKey: 'chat.direct.connecting' } }));
    toast({ id: 'direct', kind: 'busy', scope: 'setup', text: tRef.current('chat.direct.connecting') });
    try {
      const e = await connect();
      const caps = await e.caps();
      const l = await e.loads();
      if (!live() || !activeRef.current) {
        dismissToast('direct');
        return;
      }
      setLoads(l);
      setCaps({ channelPlanck: caps.maxChannelPlanck, budgetPlanck: caps.budgetPlanck });
      connected.current = true;
      setState({ status: 'ready' });
      toast({
        id: 'direct',
        kind: 'ok',
        text: tRef.current('chat.toast.directReady', { channel: formatPlanck(caps.maxChannelPlanck, locale) }),
      });
    } catch (e) {
      dismissToast('direct');
      if (!live()) return;
      patchSetup((s) => ({
        ...s,
        direct: {
          minerId,
          status: 'error',
          errorKey:
            directFailureOf(e).key === 'chat.direct.errLocked' ? 'chat.direct.errLocked' : 'chat.direct.errConnect',
          retryable: true,
          at: Date.now(),
        },
      }));
    }
  }, [connect, live, patchSetup, locale]);

  // Start (only while selected): read the balance and show the steps. Leaving the source closes every channel
  useEffect(() => {
    if (!active) return;
    if (connected.current) setState({ status: 'ready' });
    else
      setState({
        status: 'setup',
        funds: { status: 'busy', busyKey: 'chat.funds.checking', minFlop: planckToFlop(WALLET_MIN_BALANCE) },
        direct: { minerId: choiceRef.current, status: 'todo' },
      });
    void readBalance();
    const onBalance = () => void readBalance();
    window.addEventListener('flop:balance-changed', onBalance);
    const id = setInterval(
      () => {
        if (document.visibilityState !== 'visible') return;
        void readBalance();
        void readLoads();
      },
      Math.min(BALANCE_POLL_MS, LOADS_POLL_MS),
    );
    return () => {
      window.removeEventListener('flop:balance-changed', onBalance);
      clearInterval(id);
      dispose();
    };
  }, [active, readBalance, readLoads, dispose]);

  // Once the balance is enough, connect to the miner by itself (nothing is signed or paid by connecting)
  const fundsDone = state.status === 'setup' && state.funds.status === 'done';
  const directTodo = state.status === 'setup' && state.direct?.status === 'todo';
  useEffect(() => {
    // No miner on this network yet: the step says so (WalletWelcome) and nothing connects
    if (active && fundsDone && directTodo && LISTED_MINERS.length > 0) void prepare();
  }, [active, fundsDone, directTodo, prepare]);

  const fund = useCallback(async () => {
    if (!live()) return;
    patchSetup((s) => ({
      ...s,
      funds: { ...s.funds, status: 'busy', busyKey: 'chat.funds.requesting', errorKey: undefined, details: undefined },
    }));
    toast({ id: 'funds', kind: 'busy', scope: 'setup', text: tRef.current('chat.funds.requesting') });
    const r = await fundAndWait(chain, session.address, {
      skipIfAtLeast: WALLET_MIN_BALANCE,
      // Testnet's faucet takes a claim signed by the receiving account (the site key, or the wallet asks)
      sign: (m) => session.signer.sign(m),
      live,
      signal: lifetime.current?.signal,
      tries: 30,
      onPhase: (p) => {
        const busyKey = p === 'waiting' ? 'chat.funds.waiting' : 'chat.funds.requesting';
        toast({ id: 'funds', kind: 'busy', scope: 'setup', text: tRef.current(busyKey) });
        patchSetup((s) => ({ ...s, funds: { ...s.funds, busyKey } }));
      },
      onBalance: (b) => {
        setWallet({ flop: planckToFlop(b), status: 'ok', at: Date.now() });
        patchSetup((x) => ({ ...x, funds: { ...x.funds, balanceFlop: planckToFlop(b) } }));
      },
    });
    const outcome = r.outcome;
    dismissToast('funds');
    if (outcome === 'cancelled' || !live()) return;
    if (outcome === 'arrived' || outcome === 'enough') {
      // fundAndWait saw the balance reach the minimum: the step is done (readBalance keeps a busy step as it is)
      patchSetup((x) => ({
        ...x,
        funds: { ...x.funds, status: 'done', busyKey: undefined, errorKey: undefined, details: undefined },
      }));
      window.dispatchEvent(new Event('flop:balance-changed'));
      if (outcome === 'arrived') toast({ kind: 'ok', scope: 'setup', text: tRef.current('chat.toast.funded') });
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

  /** Try connecting again after an error (connecting otherwise runs by itself). */
  const claim = useCallback(async () => {
    if (!live() || state.status !== 'setup' || LISTED_MINERS.length === 0) return;
    return prepare();
  }, [live, state, prepare]);

  /** After the last answer: ask at IDLE_ASK_MS (when the tab is visible), settle at IDLE_CLOSE_MS either way. */
  const armIdle = useCallback(() => {
    clearTimeout(idle.current);
    clearTimeout(idleAsk.current);
    setIdleUntil(undefined);
    idleAsk.current = setTimeout(() => {
      if (openMiner.current && document.visibilityState === 'visible' && mounted.current)
        setIdleUntil(Date.now() + IDLE_CLOSE_MS - IDLE_ASK_MS);
    }, IDLE_ASK_MS);
    idle.current = setTimeout(closeChat, IDLE_CLOSE_MS);
  }, [closeChat]);

  /** Pick the miner for the next channel ('auto' or a listed miner). A different pick closes the open channel at the next message. */
  const choose = useCallback((c: MinerChoice) => {
    choiceRef.current = c;
    setChoice(c);
  }, []);

  /** Run one turn, after any turn still running (the SDK serves one at a time). */
  const turn = useCallback(
    async (
      messages: DirectMessage[],
      maxTokens: number,
      signal: AbortSignal,
      onText: (full: string) => void,
      onNote?: (key: string) => void,
      tools?: readonly unknown[],
      /** The test message after a deposit: its answer steps show as the overlay's last step */
      probe = false,
    ) => {
      if (!live()) throw new Error('the login has ended');
      // Nothing is signed before the caps are known (they show under the input; sending is the go-ahead)
      if (!connected.current) throw new Error('not connected');
      clearTimeout(idle.current);
      clearTimeout(idleAsk.current);
      setIdleUntil(undefined);
      const gen = generation.current;
      const engineNow = connect();
      const before = inflight.current.catch(() => undefined);
      const run = (async () => {
        await before;
        // Waited behind another turn: pay only if the user is still here, on direct payment, with this engine
        if (!live() || !activeRef.current || gen !== generation.current) throw new Error('the direct chat has ended');
        const e = await engineNow;
        let full = '';
        try {
          return await e.turn(messages, {
            choice: choiceRef.current,
            maxTokens,
            // Opening a channel shows in the overlay (DepositOverlay); the steps of an answer show above the input
            onStep: (step) => {
              if (!mounted.current) return;
              if (isOpenStep(step)) {
                const at = Date.now();
                setOpening((o) => ({
                  step,
                  stepAt: at,
                  since: o?.since ?? at,
                  walletSigns: session.tx.mode === 'wallet',
                }));
                return;
              }
              if (probe) {
                const at = Date.now();
                setOpening((o) =>
                  o?.step === 'test'
                    ? o
                    : { step: 'test', stepAt: at, since: o?.since ?? at, walletSigns: session.tx.mode === 'wallet' },
                );
                return;
              }
              setOpening(undefined);
              onNote?.(TURN_STEP_NOTE[step] ?? '');
            },
            ...(tools?.length ? { tools } : {}),
            onText: (d) => {
              onNote?.('');
              full += d;
              onText(full);
            },
          });
        } finally {
          if (mounted.current) setOpening(undefined);
          onNote?.('');
          void readLoads();
        }
      })();
      inflight.current = run;
      // Arm the idle close only after the last queued turn
      void run
        .finally(() => {
          if (inflight.current === run) armIdle();
        })
        .catch(() => undefined);
      // The SDK cannot stop a turn; Stop shows what has arrived and the turn finishes in the background
      return new Promise<Awaited<typeof run>>((resolve, reject) => {
        const onAbort = () => reject(new DOMException('stopped', 'AbortError'));
        if (signal.aborted) onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
        run.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
      });
    },
    [live, connect, armIdle, readLoads, session],
  );

  /** A start from the miner dialog is running (from the click until the first step reports) */
  const [starting, setStarting] = useState(false);
  /**
   * Start from the miner dialog: deposit with the chosen miner and send one test message (not shown in the chat), so
   * the first real message is answered at once and no channel is left without an answer.
   */
  const begin = useCallback(
    async (c: MinerChoice) => {
      setStarting(true);
      // The steps show at once: finding the miner and reading the chain come before the engine's first step
      const at = Date.now();
      setOpening({ step: 'verify', stepAt: at, since: at, walletSigns: session.tx.mode === 'wallet' });
      choiceRef.current = c;
      setChoice(c);
      try {
        // Let the browser draw the steps before the engine starts: its work can hold the page for a while
        await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
        if (!live()) return;
        await turn(
          PROBE_MESSAGES,
          PROBE_MAX_TOKENS,
          new AbortController().signal,
          () => undefined,
          undefined,
          undefined,
          true,
        );
      } catch (e) {
        if (!live()) return;
        const f = directFailureOf(e);
        if (f.reopen) closeChat();
        if (f.funds) void readBalance();
        // The dialog comes back: pick again (another miner, or the same one once it is free)
        toast({ kind: 'error', text: tRef.current(f.key) });
      } finally {
        if (mounted.current) setStarting(false);
      }
    },
    [turn, live, closeChat, readBalance, session.tx.mode],
  );
  const settleNow = useCallback(() => closeChat(), [closeChat]);
  const keep = useCallback(() => armIdle(), [armIdle]);
  const deposit: DepositView | undefined = !active
    ? undefined
    : opening
      ? { phase: 'opening', planck: caps?.channelPlanck ?? 0n, opening, settle: settleNow, keep }
      : pool.activeMinerId
        ? {
            phase: idleUntil ? 'idle' : 'open',
            minerId: pool.activeMinerId,
            planck: pool.openPlanck,
            ...(idleUntil ? { idleUntil } : {}),
            settle: settleNow,
            keep,
          }
        : pool.settling > 0
          ? { phase: 'settling', planck: pool.settlingPlanck, settle: settleNow, keep }
          : undefined;

  // Closing the tab before the settlement leaves the miner unpaid: the browser asks first (its own words)
  const holding = deposit !== undefined;
  useEffect(() => {
    if (!holding) return;
    const onLeave = (e: BeforeUnloadEvent) => {
      // preventDefault alone asks in every current browser (returnValue is the deprecated way)
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [holding]);

  const send: PaymentRail['send'] = useCallback(
    async ({ messages, mode, signal, onText, onNote, locale: lang, onTools, onStep }) => {
      if (mode === 'tools') {
        // The same tool round trips as with credits (agent.ts); each request the model makes is one direct turn
        const [{ runAgent }, { directChatFetch }] = await Promise.all([import('../agent'), import('../direct-fetch')]);
        const r = await runAgent({
          transport: directChatFetch(async (req) => {
            const x = await turn(
              req.messages,
              req.maxTokens ?? DIRECT_MAX_TOKENS,
              // The agent's own signal (its silence limit or Stop) ends the wait too
              req.signal ?? signal,
              req.onText,
              onNote,
              req.tools,
            );
            return {
              text: x.text,
              ...(x.toolCalls ? { toolCalls: x.toolCalls } : {}),
              ...(x.finishReason !== undefined ? { finishReason: x.finishReason } : {}),
              ...(x.promptTokens !== undefined ? { promptTokens: x.promptTokens } : {}),
              ...(x.completionTokens !== undefined ? { completionTokens: x.completionTokens } : {}),
              miner: x.miner.address,
            };
          }),
          model: nextModel ?? '',
          messages,
          // Opening a channel waits for finality and seats before any text: a turn may take up to the SDK's turn limit
          inactivityMs: DIRECT_TURN_SILENCE_MS,
          maxTokens: DIRECT_MAX_TOKENS,
          promptTokens: CONTEXT_TOKENS - DIRECT_MAX_TOKENS,
          locale: lang,
          address: session.address,
          signal,
          onText,
          onTools: (t) => onTools?.(t),
          ...(onStep ? { onStep } : {}),
        });
        return {
          text: r.text,
          finishReason: r.finishReason,
          spend: {
            ...(r.miner ? { miner: r.miner } : {}),
            ...(r.promptTokens !== undefined ? { promptTokens: r.promptTokens } : {}),
            ...(r.completionTokens !== undefined ? { completionTokens: r.completionTokens } : {}),
          },
          tools: r.tools,
        };
      }
      const r = await turn(messages, DIRECT_MAX_TOKENS, signal, onText, onNote);
      return {
        text: r.text,
        finishReason: r.finishReason,
        spend: {
          miner: r.miner.address,
          ...(r.promptTokens !== undefined ? { promptTokens: r.promptTokens } : {}),
          ...(r.completionTokens !== undefined ? { completionTokens: r.completionTokens } : {}),
        },
      };
    },
    [turn, nextModel, session],
  );

  const summarize: PaymentRail['summarize'] = useCallback(
    async ({ previous, messages, signal }) => {
      const r = await turn(
        summaryRequest({
          previous,
          messages,
          model: nextModel ?? '',
          promptTokens: CONTEXT_TOKENS - DIRECT_MAX_TOKENS,
        }),
        Math.min(DIRECT_MAX_TOKENS, SUMMARY_TOKENS),
        signal,
        () => undefined,
      );
      const text = cleanSummary(r.text);
      if (!text) throw new Error('empty summary');
      return text;
    },
    [turn, nextModel],
  );

  const fail: PaymentRail['fail'] = useCallback(
    (e) => {
      const f = directFailureOf(e);
      if (f.reopen) closeChat();
      // New caps go on screen before anything is signed; the next send is the go-ahead for them
      if (f.caps)
        void connect()
          .then((p) => p.caps())
          .then((c) => {
            if (live()) setCaps({ channelPlanck: c.maxChannelPlanck, budgetPlanck: c.budgetPlanck });
          })
          .catch(() => undefined);
      if (f.funds) void readBalance();
      return Promise.resolve({ key: f.key });
    },
    [closeChat, readBalance, connect, live],
  );

  const refresh = useCallback(async () => {
    const p = await readBalance();
    return p === undefined ? undefined : planckToFlop(p);
  }, [readBalance]);

  const budget: Budget | undefined =
    state.status === 'loading'
      ? undefined
      : {
          source: 'wallet',
          ...(state.status === 'ready' && nextModel ? { model: nextModel } : {}),
          remainingFlop: wallet.flop,
          remainingAt: wallet.status === 'ok' ? wallet.at : undefined,
          direct: { ...(activeMiner ? { minerId: activeMiner.id } : {}), settlement: settlementFrom(pool) },
        };

  return {
    state,
    budget,
    wallet: { ...wallet, refresh: () => void readBalance() },
    limits:
      state.status === 'ready'
        ? {
            maxTokens: DIRECT_MAX_TOKENS,
            promptTokens: CONTEXT_TOKENS - DIRECT_MAX_TOKENS,
            // Tool definitions go with a message only while the user's switch is on; the model decides whether to call one
            tools: { available: true as const },
          }
        : undefined,
    ...(deposit ? { deposit } : {}),
    // Messages go only while a deposit is held (made from the miner dialog, with its test message)
    locked: deposit?.phase !== 'open' && deposit?.phase !== 'idle',
    route: {
      choice,
      choose,
      loads,
      models: shownModels,
      ...(pool.activeMinerId ? { activeMinerId: pool.activeMinerId } : {}),
      ...(caps ? { caps } : {}),
      begin: (c: MinerChoice) => void begin(c),
      // Nothing can be sent without a deposit: the dialog is on screen whenever none is held or being made
      asking: state.status === 'ready' && !starting && !deposit,
    },
    fund,
    claim,
    send,
    summarize,
    fail,
    refresh,
  };
}
