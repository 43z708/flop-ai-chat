// The page's direct chats (docs/architecture.md, "Channel lifetime and the close"): one chain connection, at most one
// channel taking messages, earlier ones settling in the background. Loaded with the engine (dynamic import).
// - A channel closes after TURNS_PER_CHANNEL answers, after the hook's idle time, or when the user picks another
//   miner. The miner's settlement grows with the answers in a channel (about 3 DA reads each), so
//   short channels settle in minutes and free the miner's seat sooner.
// - The next message never waits for a settlement: it opens a new channel (journal.ts AccountLock), on the miner
//   route.ts picks at that moment. The page budget counts every channel (spent()).
// - When the SDK gives up waiting for a settlement, the chain decides (settledOnChain), so a late settlement is shown
//   as settled.
import { GENESIS } from '../chain';
import { isLive, type Session } from '../session';
import {
  connectChain,
  freeBalanceOf,
  openDirectChat,
  readCapacities,
  readServedModel,
  settledOnChain,
  tariffFor,
  TURN_TIMEOUT_SECONDS,
  WINDOW_SECONDS,
  type ChainLink,
  type DirectChat,
  type DirectCloseReport,
  type DirectMessage,
  type DirectTurnResult,
} from './engine';
import { CHANNEL_TURNS, type DirectCaps } from './cost';
import { isChainSlow } from './chain-slow';
import { ChannelSpentError } from './force';
import { AccountLock } from './journal';
import { LISTED_MINERS, type ListedMiner, type ServedModel } from './miners';
import { chooseMiner, loadOf, type MinerChoice, type MinerLoad } from './route';

/** Answers per channel before it is closed and the next message opens a new one. */
export const TURNS_PER_CHANNEL = Number(CHANNEL_TURNS);

/**
 * A channel older than this is closed before the next message. A channel with less than TURN_TIMEOUT_SECONDS of its
 * window left takes no more turns (force.ts): close it first, with a minute to spare.
 */
export const CHANNEL_MAX_AGE_MS = (WINDOW_SECONDS - TURN_TIMEOUT_SECONDS - 60) * 1000;

/** Network fees kept on top of a channel's deposit when the balance is checked before an open (planck; ~0.01 per open). */
export const OPEN_FEE_MARGIN_PLANCK = 5n * 10n ** 16n;

/** The balance cannot fund the next channel's deposit and its fees: nothing was signed. */
export class FundsShortError extends Error {
  readonly code = 'FUNDS_SHORT';
  constructor() {
    super('balance too low for the next channel; nothing was signed');
    this.name = 'FundsShortError';
  }
}
/** A miner whose first answer failed is tried last by automatic routing for this long. */
export const AVOID_MS = 5 * 60_000;
/** How often the chain is read for a settlement the SDK stopped waiting for. */
export const SETTLE_POLL_MS = 5_000;
/** At most this many reads (an hour: a channel's window is shorter). */
export const SETTLE_POLL_LIMIT = 720;
/** Capacity readings are reused for this long. */
export const LOADS_TTL_MS = 15_000;
/** The models the miners serve are read again after this long (and always just before a channel opens). */
export const MODELS_TTL_MS = 60_000;

/** The open channel could not take the message (nothing was sent): turn() sends it on a new channel. */
class RetryOnNewChannel extends Error {
  constructor(override readonly cause: ChannelSpentError) {
    super(cause.message);
    this.name = 'RetryOnNewChannel';
  }
}

/** No listed miner (or not the picked one) can take a new channel now. Nothing was signed. */
export class MinersBusyError extends Error {
  readonly code = 'MINERS_BUSY';
  constructor(readonly which: 'all' | 'picked') {
    super(which === 'all' ? 'every listed miner is full or unreachable' : 'the picked miner is full or unreachable');
    this.name = 'MinersBusyError';
  }
}

/**
 * The miner's model changed and its tariff would let a channel lock more than the caps on screen. Nothing was signed;
 * the caps on screen must be read again (caps()) before the next send, which is then the user's go-ahead.
 */
export class CapsChangedError extends Error {
  readonly code = 'CAPS_CHANGED';
  constructor() {
    super('the caps changed with the miner model; nothing was signed');
    this.name = 'CapsChangedError';
  }
}

/** How the page's channels stand, for the bar. */
export interface PoolStatus {
  /** The miner of the channel taking messages, if one is open. */
  activeMinerId?: string;
  /** Escrow of the open channel (planck). */
  openPlanck: bigint;
  /** Channels whose settlement is running, and their escrow (planck). */
  settling: number;
  settlingPlanck: bigint;
  /** The last finished settlement. */
  last?: { status: 'settled' | 'unsettled'; planck: bigint; at: number };
  /** The model each listed miner serves, as last read (miners that could not be read are absent). */
  models: Readonly<Record<string, string>>;
  /** The last time a miner was found serving another model than before (the next channel uses the new one). */
  modelChange?: { minerId: string; from: string; to: string; at: number };
}

export interface PoolTurn {
  choice: MinerChoice;
  maxTokens: number;
  onText?: (delta: string) => void;
  /** An i18n key while something other than the answer is awaited ('' clears it). */
  onNote?: (key: string) => void;
  /** Tool definitions for this turn (the model decides whether to call one) */
  tools?: readonly unknown[];
}

const DIRECT_MAX_TOKENS_FALLBACK = 1024;

export class DirectPool {
  private readonly lock: AccountLock;
  private active: { chat: DirectChat; miner: ListedMiner; openedAt: number } | undefined;
  private readonly settling = new Set<DirectChat>();
  private spentDone = 0n;
  private last: PoolStatus['last'];
  private readonly avoid = new Map<string, number>();
  private loadsCache: { at: number; loads: Map<string, MinerLoad> } | undefined;
  private served = new Map<string, ServedModel>();
  private servedAt = 0;
  private modelChange: PoolStatus['modelChange'];
  /** The caps last shown above the input (caps()). A channel never opens with higher ones */
  private shown: DirectCaps | undefined;
  private disposed = false;
  /** Turns run one after another: two at once would both open a channel with the same remaining budget. */
  private queue: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly link: ChainLink,
    private readonly session: Session,
    private readonly maxTokens: number,
    private readonly onChange: () => void,
  ) {
    this.lock = AccountLock.for(GENESIS, session.address);
  }

  /**
   * Connect to the chain (signs nothing). `spentBefore` is what earlier engines on this page already locked: the
   * budget the user confirmed is for the whole page.
   */
  static async connect(o: {
    session: Session;
    maxTokens?: number;
    spentBefore?: bigint;
    onChange: () => void;
    /** The RPC is slow and the longer wait began */
    onSlow?: () => void;
  }): Promise<DirectPool> {
    if (!isLive(o.session)) throw new Error('log in first');
    const link = await connectChain(o.onSlow);
    const pool = new DirectPool(link, o.session, o.maxTokens ?? DIRECT_MAX_TOKENS_FALLBACK, o.onChange);
    pool.spentDone = o.spentBefore ?? 0n;
    return pool;
  }

  /**
   * The model each listed miner serves now, from a fresh signed proof (engine.ts readServedModel). A miner that cannot
   * be read is left out (routing then skips it). A different model than last time is kept as `modelChange`.
   */
  async models(fresh = false): Promise<ReadonlyMap<string, ServedModel>> {
    if (!fresh && this.served.size > 0 && Date.now() - this.servedAt < MODELS_TTL_MS) return this.served;
    const next = new Map<string, ServedModel>();
    await Promise.all(
      LISTED_MINERS.map(async (m) => {
        try {
          next.set(m.id, await readServedModel(this.link, m));
        } catch {
          // Unreadable now: not offered for a new channel
        }
      }),
    );
    for (const [id, now] of next) {
      const before = this.served.get(id);
      if (before && before.identity.requestedSlug !== now.identity.requestedSlug)
        this.modelChange = {
          minerId: id,
          from: before.identity.requestedSlug,
          to: now.identity.requestedSlug,
          at: Date.now(),
        };
    }
    this.served = next;
    this.servedAt = Date.now();
    this.onChange();
    return next;
  }

  /** The caps shown before the first message: the largest of the listed miners' (each channel uses its own miner's). */
  async caps(): Promise<DirectCaps> {
    const models = await this.models();
    await this.loads(true);
    const all = LISTED_MINERS.flatMap((m) => {
      const model = models.get(m.id);
      return model ? [tariffFor(this.link, m, model, this.maxTokens)] : [];
    });
    if (all.length === 0) throw new Error("no listed miner's model could be read");
    const caps = all.map((a) => a.caps);
    const first = caps[0];
    if (!first) throw new Error('no listed miner');
    const result = caps.reduce(
      (a, b) => ({
        turnPlanck: a.turnPlanck > b.turnPlanck ? a.turnPlanck : b.turnPlanck,
        maxChannelPlanck: a.maxChannelPlanck > b.maxChannelPlanck ? a.maxChannelPlanck : b.maxChannelPlanck,
        budgetPlanck: a.budgetPlanck > b.budgetPlanck ? a.budgetPlanck : b.budgetPlanck,
      }),
      first,
    );
    this.shown = result;
    return result;
  }

  /** Seats of every listed miner (a miner that cannot be read is 'unreachable'). */
  async loads(fresh = false): Promise<Map<string, MinerLoad>> {
    if (!fresh && this.loadsCache && Date.now() - this.loadsCache.at < LOADS_TTL_MS) return this.loadsCache.loads;
    const readings = await readCapacities(this.link, LISTED_MINERS);
    const loads = new Map<string, MinerLoad>();
    for (const m of LISTED_MINERS) {
      const r = readings.get(m.id);
      const load: MinerLoad = r ? loadOf(r) : { seatsFree: 0, seatsTotal: 0, blocked: 'unreachable' };
      // The chain may count free seats on a miner whose endpoint gave no proof the last time the models were read
      const silent = this.servedAt > 0 && !this.served.has(m.id);
      loads.set(m.id, silent ? { ...load, seatsFree: 0, blocked: 'unreachable' } : load);
    }
    this.loadsCache = { at: Date.now(), loads };
    return loads;
  }

  /** Escrow locked by every channel on this page (planck): the page budget counts all of them. */
  spent(): bigint {
    let sum = this.spentDone + (this.active?.chat.debited() ?? 0n);
    for (const c of this.settling) sum += c.debited();
    return sum;
  }

  status(): PoolStatus {
    let settlingPlanck = 0n;
    for (const c of this.settling) settlingPlanck += c.debited();
    return {
      ...(this.active ? { activeMinerId: this.active.miner.id } : {}),
      openPlanck: this.active?.chat.debited() ?? 0n,
      settling: this.settling.size,
      settlingPlanck,
      ...(this.last ? { last: this.last } : {}),
      models: Object.fromEntries([...this.served].map(([id, m]) => [id, m.identity.requestedSlug])),
      ...(this.modelChange ? { modelChange: this.modelChange } : {}),
    };
  }

  private avoided(): Set<string> {
    const now = Date.now();
    for (const [id, until] of this.avoid) if (until <= now) this.avoid.delete(id);
    return new Set(this.avoid.keys());
  }

  /** Whether dispose() has run (no channel is opened or used after it). */
  isEnded(): boolean {
    return this.disposed;
  }

  /**
   * One message on the open channel, or on a new one with the miner `choice` resolves to now. Queued behind any running
   * turn. A channel that cannot take it (nothing was sent) is closed and the message goes to a new one.
   */
  turn(
    messages: readonly DirectMessage[],
    t: PoolTurn,
  ): Promise<DirectTurnResult & { miner: ListedMiner; model: string }> {
    const run = this.queue
      .catch(() => undefined)
      .then(() =>
        this.turnNow(messages, t).catch((e: unknown) => {
          if (!(e instanceof RetryOnNewChannel)) throw e;
          return this.turnNow(messages, t);
        }),
      );
    this.queue = run;
    return run;
  }

  private async turnNow(
    messages: readonly DirectMessage[],
    t: PoolTurn,
  ): Promise<DirectTurnResult & { miner: ListedMiner; model: string }> {
    if (this.isEnded()) throw new Error('the direct chat has ended');
    if (!isLive(this.session)) throw new Error('the login has ended');
    if (this.active && t.choice !== 'auto' && t.choice !== this.active.miner.id) this.closeActive();
    if (this.active && Date.now() - this.active.openedAt >= CHANNEL_MAX_AGE_MS) this.closeActive();
    if (!this.active) {
      // The model is read again before every channel: a miner may have changed it since the last one
      // The models first: loads() marks the miners that gave no proof
      const models = await this.models(true);
      const loads = await this.loads(true);
      if (this.isEnded() || !isLive(this.session)) throw new Error('the direct chat has ended');
      const reachable = new Map(
        [...loads].map(([id, l]) => [id, models.has(id) ? l : { ...l, seatsFree: 0, blocked: 'unreachable' as const }]),
      );
      const sizes = new Map([...models].map(([id, m]) => [id, m.paramsBillion]));
      const pick = chooseMiner(t.choice, LISTED_MINERS, reachable, this.avoided(), sizes);
      if (!('miner' in pick) || !pick.miner || 'busy' in pick)
        throw new MinersBusyError('busy' in pick ? pick.busy : 'all');
      // A wallet asks the user to sign the open in its own window: say so, since nothing moves until they do
      t.onNote?.(this.session.tx.mode === 'wallet' ? 'chat.direct.openingWallet' : 'chat.direct.opening');
      const model = models.get(pick.miner.id);
      if (!model) throw new MinersBusyError(t.choice === 'auto' ? 'all' : 'picked');
      // The user sent under the caps on screen: a model or chain floor that needs more is not opened until the new
      // caps are shown
      const next = tariffFor(this.link, pick.miner, model, this.maxTokens).caps;
      const shown = this.shown;
      if (!shown || next.maxChannelPlanck > shown.maxChannelPlanck || next.budgetPlanck > shown.budgetPlanck) {
        this.shown = undefined;
        throw new CapsChangedError();
      }
      // The deposit is paid from the balance: check it covers this one, before anything is signed
      const free = await freeBalanceOf(this.link, this.session.address);
      if (free < next.maxChannelPlanck + OPEN_FEE_MARGIN_PLANCK) throw new FundsShortError();
      const chat = await openDirectChat({
        link: this.link,
        session: this.session,
        miner: pick.miner,
        model,
        maxTokens: this.maxTokens,
        spentBefore: this.spent(),
        lock: this.lock,
      });
      // dispose() may have run while the channel was opening
      if (this.isEnded()) {
        void chat.close();
        throw new Error('the direct chat has ended');
      }
      this.active = { chat, miner: pick.miner, openedAt: Date.now() };
      this.loadsCache = undefined;
      this.onChange();
    }
    const { chat, miner } = this.active;
    try {
      const r = await chat.turn(messages, {
        maxTokens: t.maxTokens,
        ...(t.onText ? { onText: t.onText } : {}),
        ...(t.tools?.length ? { tools: t.tools } : {}),
      });
      if (chat.turns() >= TURNS_PER_CHANNEL) this.closeActive();
      this.onChange();
      return { ...r, miner, model: chat.model.identity.requestedSlug };
    } catch (e) {
      // A channel that answered before cannot take this message (turn limit, window, allowance): nothing was sent;
      // turn() sends it once more on a new channel. On a fresh channel it is a failure like any other
      if (e instanceof ChannelSpentError && chat.turns() > 0) {
        this.closeActive();
        throw new RetryOnNewChannel(e);
      }
      // A channel with no answer is left to the timeout refund by the SDK; send the next channel elsewhere
      if (chat.turns() === 0) {
        // A slow chain is not the miner's fault: do not route around it
        if (!isChainSlow(e)) this.avoid.set(miner.id, Date.now() + AVOID_MS);
        this.closeActive();
      }
      throw e;
    }
  }

  /** Close the open channel in the background (no-op when none is open). */
  closeActive(): void {
    const a = this.active;
    this.active = undefined;
    if (!a) return;
    const { chat } = a;
    this.settling.add(chat);
    this.onChange();
    void chat
      .close()
      .then((report) => this.confirm(report))
      .then(
        (settled) => this.finish(chat, settled ? 'settled' : 'unsettled'),
        () => this.finish(chat, 'unsettled'),
      );
  }

  private finish(chat: DirectChat, status: 'settled' | 'unsettled') {
    this.settling.delete(chat);
    const planck = chat.debited();
    this.spentDone += planck;
    if (planck > 0n) this.last = { status, planck, at: Date.now() };
    this.onChange();
    if (this.disposed && this.settling.size === 0) void this.link.api.disconnect().catch(() => undefined);
  }

  /** Whether every channel with answers settled; the chain decides for the ones the SDK gave up on. */
  private async confirm(report: DirectCloseReport): Promise<boolean> {
    if (report.unresolved > 0) return false;
    const pending = report.channels.filter((c) => c.state !== 'closed');
    // A channel with no answer has nothing to settle: its escrow waits for the timeout refund
    if (pending.some((c) => c.turns === 0)) return false;
    for (const c of pending) {
      let settled: boolean | undefined = false;
      // Stop after SETTLE_POLL_LIMIT reads (an RPC that keeps failing must not keep the bar at "settling")
      for (let i = 0; settled === false && i < SETTLE_POLL_LIMIT; i++) {
        await new Promise((r) => setTimeout(r, SETTLE_POLL_MS));
        settled = await settledOnChain(this.link, c.id, c.endBlock).catch(() => false);
      }
      if (settled !== true) return false;
    }
    return true;
  }

  /** Close everything and disconnect once the settlements have finished. Signs nothing more. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.closeActive();
    if (this.settling.size === 0) void this.link.api.disconnect().catch(() => undefined);
  }
}
