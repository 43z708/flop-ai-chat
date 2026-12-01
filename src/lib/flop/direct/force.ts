// One direct channel opened with `force_open` (docs/flop/direct-session.md, "Force opens"): the page names the miner and
// locks the escrow, the miner's worker binds its enclave key with `force_ack`, and the turns run on that channel. Since
// 2026-11-24 every direct chat opens this way: the chain's floor for a force open (MinForceOpenEscrowForFailedAck,
// 0.05 FLOP) is about 1/20 of a bare open's (rate × window × UnconsentedReservationTariff, about 1.15 FLOP), and no
// miner-signed offer is taken, so the miner's offers stay free for its other customers (Omakase's request).
// Mirrors the SDK's LongSession (0.10.0), which never force-opens: the same checks before the open, the same receipt
// checks on every turn and the same cooperative close. One channel per DirectChat (pool.ts rotates them), no top-ups.
// Nothing is stored: the journal and the session key live in memory (journal.ts).
import type * as SdkModule from '@flop-labs/sdk/browser';
import type { computeChannel } from '@flop-labs/sdk/browser';
import type { MemorySpendJournal } from './journal';

type Sdk = typeof SdkModule;
type CC = Sdk['computeChannel'];
type Api = Awaited<ReturnType<Sdk['connectFlopApi']>>;
type Runtime = Awaited<ReturnType<CC['createLongSessionRuntime']>>;
type Identity = Parameters<CC['createLongSessionRuntime']>[0]['modelIdentity'];
type Envelope = Parameters<CC['encodeChatTurnEnvelope']>[0];
type Submitter = InstanceType<CC['FlopChainSubmitter']>;
type ChannelSession = computeChannel.ChannelSession;
type SessionKey = computeChannel.SessionKey;
type Receipt = computeChannel.TurnReceipt;
type Claim = computeChannel.CooperativeCloseClaim;
type Info = Awaited<ReturnType<Runtime['infoProof']>>;
type Signed = Awaited<ReturnType<CC['channelSessionAuth']>>;
type ChannelRecord = ReturnType<MemorySpendJournal['state']>['channels'][number];

/** How long a turn waits for the miner's `force_ack` (the chain allows AckWindow, 600 blocks; its worker polls every 3 s). */
export const ACK_WAIT_MS = 120_000;
/** How often the channel is read while waiting for the ack. */
export const ACK_POLL_MS = 3_000;
/**
 * How long `/session/open` may take. The worker checks its calibration on every open, and that reads the network-wide
 * syntheticTasks.resolvedCalibrationJobs map (flop-labs/network#151): 8,094 entries on 2026-11-25, 51 s to read over the
 * public RPC, and about 75 s from a channel's open to the worker's `[session] open` on miner-002. The SDK's
 * runtime gives the open 60 s (long-session-chain.js `connect`), so the page connects with its own, longer limit.
 */
export const SESSION_OPEN_WAIT_MS = 240_000;
/** How long the signed `/session/info` probe before the open may take (the SDK's own limit). */
const SESSION_AUTH_WAIT_MS = 30_000;
/** How long `/session/close` waits for the miner's answer before the close is judged from the chain (the SDK's limit). */
const SESSION_CLOSE_WAIT_MS = 60_000;
/** A close whose hand-off timed out waits this long for the miner's settlement (the SDK's COOPERATIVE_CLOSE_WAIT_SECONDS). */
const HANDOFF_WAIT_SECONDS = 600;

/**
 * The miner did not take the channel within ACK_WAIT_MS. Its escrow stays locked: until the request can be expired on
 * chain (AckWindow after the request), or, if the miner acks later, until the channel's window ends.
 */
export class MinerNoAckError extends Error {
  readonly code = 'MINER_NO_ACK';
  constructor() {
    super('the miner did not accept the channel');
    this.name = 'MinerNoAckError';
  }
}

/** The channel cannot take another turn (turn limit, window or allowance): nothing was sent, open a new one. */
export class ChannelSpentError extends Error {
  readonly code = 'CHANNEL_SPENT';
  constructor(reason: string) {
    super(`the channel cannot take another turn: ${reason}`);
    this.name = 'ChannelSpentError';
  }
}

/**
 * Where a turn is, for the screen. The first turn of a channel opens it first: 'verify' (the miner proves itself),
 * 'deposit' (the open is signed and waits for finality), 'ack' (the miner takes the channel), 'connect' (the miner gets
 * the session ready). Then every turn: 'answer' (the miner generates), 'check' (the receipt is checked against the
 * chain), 'record' (the receipt is verified and kept; the SDK then acks it to the miner).
 */
export type DirectStep = 'verify' | 'deposit' | 'ack' | 'connect' | 'answer' | 'check' | 'record';

export interface ForceChannelConfig {
  sdk: Sdk;
  api: Api;
  /** Waits for finality; signs through channelSigner (policy.ts). */
  submitter: Submitter;
  journal: MemorySpendJournal;
  /** SS58 of the miner, and its HTTPS session endpoint. */
  miner: string;
  /** The 32-byte accounts of the miner and of the payer (the login), for the channel id. */
  minerKey: Uint8Array;
  payerKey: Uint8Array;
  endpoint: string;
  modelIdentity: Identity;
  /** The enclave key of the proof just read: the miner must answer for it before anything is paid. */
  enclaveKey: Uint8Array;
  /** The escrow locked by the open, and the largest the journal may debit (cost.ts forceEscrow). */
  escrow: bigint;
  maxTurns: number;
  windowSeconds: number;
  turnTimeoutSeconds: number;
  /** The price per G_n expected at the open (the model's market price; the pinned price is checked after the ack). */
  pricePerGn: bigint;
  /** The most G_n a turn of `envelope` can meter (cost.ts worstCaseTurnGn). */
  worstCaseTurnGn: (envelope: Envelope) => bigint;
  /** Milliseconds to wait between reads (tests make it 0). */
  pauseMs?: number;
}

export interface ForceCloseReport {
  debited: bigint;
  unresolved: string[];
  channels: ChannelRecord[];
}

interface Live {
  id: Uint8Array;
  key: SessionKey;
  session: ChannelSession;
  record: ChannelRecord;
  endBlock: bigint;
  /** Planck per G_n this channel settles at (pinned by the chain at the open) */
  pricePerGn: bigint;
  /** Signs the session requests to the miner (open, turns, close) with the challenge it gave */
  signed: Signed;
  /** A failed turn leaves the miner's turn index unknown: never co-sign the whole escrow then. */
  noCooperative?: string;
}

const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const minB = (a: bigint, b: bigint) => (a < b ? a : b);
const hex = (b: Uint8Array) => '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (h: string) => Uint8Array.from(h.slice(2).match(/../g) ?? [], (x) => parseInt(x, 16));
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const randomNonce = () => new DataView(crypto.getRandomValues(new Uint8Array(8)).buffer).getBigUint64(0);
/** A hand-off that timed out or lost its connection: the miner may still be settling. */
const outcomeUnknown = (e: unknown) =>
  e instanceof TypeError || (e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError'));

export class ForceChannel {
  private readonly cc: CC;
  private readonly windowBlocks: bigint;
  private live: Live | undefined;
  private opened: Promise<Live> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private closed = false;
  private onText: ((delta: string) => void) | undefined;
  private onStep: ((step: DirectStep) => void) | undefined;
  private decoder = new TextDecoder();
  private frames = 0;

  private constructor(
    private readonly cfg: ForceChannelConfig,
    private readonly rt: Runtime,
  ) {
    this.cc = cfg.sdk.computeChannel;
    this.windowBlocks = ceilDiv(BigInt(cfg.windowSeconds) * 1000n, rt.blockMs);
  }

  /** Check the model and the miner and take the journal lock. Signs nothing until the first turn. */
  static async open(cfg: ForceChannelConfig): Promise<ForceChannel> {
    const cc = cfg.sdk.computeChannel;
    if (!cfg.submitter.waitsForFinality) throw new Error('the submitter must wait for finality');
    if (cfg.journal.owner !== cfg.submitter.payer) throw new Error('the journal belongs to another payer');
    if (cfg.escrow <= 0n) throw new Error('escrow must be positive');
    await cc.ready();
    const rt = await cc.createLongSessionRuntime({
      api: cfg.api,
      submitter: cfg.submitter,
      journal: cfg.journal,
      miner: cfg.miner,
      endpoint: cfg.endpoint,
      modelIdentity: cfg.modelIdentity,
      windowSeconds: cfg.windowSeconds,
      maxLockSeconds: cfg.windowSeconds,
      maxChannelPlanck: cfg.escrow,
      topUpPlanck: cfg.escrow,
      budgetPlanck: cfg.escrow,
      maxTurns: cfg.maxTurns,
      worstCaseTurnGn: cfg.worstCaseTurnGn,
      turnTimeoutSeconds: cfg.turnTimeoutSeconds,
    });
    if (cfg.journal.genesis !== hex(rt.genesisHash)) throw new Error('the journal belongs to another chain');
    if (rt.blockMs <= 0n) throw new Error('invalid chain block time');
    if (cfg.maxTurns < 1 || cfg.maxTurns > rt.maxSettlementTurns)
      throw new Error('maxTurns is outside the chain limit');
    await cfg.journal.acquire();
    try {
      await rt.assertModelIdentity(cfg.modelIdentity);
      await rt.assertMinerAdmitted(cfg.miner);
      return new ForceChannel(cfg, rt);
    } catch (e) {
      await cfg.journal.release();
      throw e;
    }
  }

  private pause() {
    return new Promise((r) => setTimeout(r, this.cfg.pauseMs ?? 1_000));
  }

  /** Serve one turn, opening the channel first if this is the first. Turns run one after another. */
  turn(
    envelope: Envelope,
    o: { requestId: string; onText?: (delta: string) => void; onStep?: (step: DirectStep) => void },
  ) {
    const run = this.queue.then(() => this.runTurn(envelope, o));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async runTurn(
    envelope: Envelope,
    o: { requestId: string; onText?: (delta: string) => void; onStep?: (step: DirectStep) => void },
  ): Promise<{ channelId: string; receipt: Receipt }> {
    const { cc, cfg, rt } = this;
    if (this.closed) throw new Error('the channel is closed');
    if (envelope.model !== cfg.modelIdentity.requestedSlug) throw new Error('request model differs from the channel');
    const bodyBytes = cc.sessionTurnBodyBytes(cc.encodeChatTurnEnvelope(envelope).length);
    if (bodyBytes > cc.MAX_SESSION_TURN_BODY_BYTES) throw new cc.TurnTooLargeError(bodyBytes);
    const worstGn = cfg.worstCaseTurnGn(envelope);
    if (worstGn <= 0n) throw new Error('a turn must meter some G_n');
    this.onStep = o.onStep;
    const live = await this.servable(worstGn);
    this.onStep?.('answer');
    await cfg.journal.beginRequest(o.requestId, live.record.channel);
    // Set inside the SDK's callbacks
    const seen = { persisted: false, receipt: false };
    this.onText = o.onText;
    this.decoder = new TextDecoder();
    this.frames = 0;
    try {
      const receipt = await live.session.chatTurn(
        envelope,
        async (candidate: Receipt) => {
          seen.receipt = true;
          this.onStep?.('check');
          const { channel } = await rt.channel(live.id);
          if (channel?.state !== 'Open') throw new Error('channel is not Open at finality');
          const payable = cc.forceSettlePayable(
            rt.basePerTurn,
            live.session.turnsVerified() + 1,
            live.session.aggregateGn() + candidate.gN,
            live.pricePerGn,
          );
          const escrow = minB(channel.escrow, cfg.escrow);
          if (payable > escrow) throw new cc.TariffExceedsEscrowError(payable, escrow);
        },
        async (verified: Receipt) => {
          live.record = {
            ...live.record,
            turns: live.session.turnsVerified(),
            claim: cc.encodeJournalValue(live.session.forceSettlement()),
          };
          await cfg.journal.commitTurn(
            live.record,
            o.requestId,
            cc.encodeJournalValue({ channelId: live.record.channel, receipt: verified }),
          );
          seen.persisted = true;
          this.onStep?.('record');
        },
      );
      return { channelId: live.record.channel, receipt };
    } catch (e) {
      if (!seen.persisted) await cfg.journal.dropRequest(o.requestId);
      // Refused before serving (no frame, no receipt): the miner's turn index is unchanged and the channel serves on
      if (e instanceof cc.MinerTurnRejectedError && !seen.persisted && !seen.receipt && this.frames === 0) throw e;
      live.noCooperative ??= `turn failed: ${e instanceof Error ? e.message : String(e)}`;
      throw e;
    } finally {
      this.onText = undefined;
      this.onStep = undefined;
    }
  }

  private frame(frame: { type: string; kind?: string; data?: string }) {
    this.frames += 1;
    if (frame.type !== 'chunk' || frame.kind !== 'output' || !this.onText || typeof frame.data !== 'string') return;
    this.onText(this.decoder.decode(fromHex(frame.data), { stream: true }));
  }

  /** The open channel if it can take a turn of `worstGn`; opens it on the first turn. */
  private async servable(worstGn: bigint): Promise<Live> {
    const { cc, cfg, rt } = this;
    if (!this.live) {
      // Refused before anything is paid (the SDK checks the same before it buys), at the price the open would pin now
      const price = await rt.modelPricePerGn(cfg.modelIdentity.modelHash);
      if (cc.forceSettlePayable(rt.basePerTurn, 1, worstGn, price) > cfg.escrow)
        throw new Error('one worst-case turn exceeds the channel escrow');
      this.opened ??= this.buy(worstGn);
      this.live = await this.opened;
    }
    const live = this.live;
    if (live.noCooperative) throw new ChannelSpentError(live.noCooperative);
    if (live.session.turnsVerified() >= cfg.maxTurns) throw new ChannelSpentError('turn limit reached');
    const block = await rt.finalizedBlock();
    const turnBlocks = ceilDiv(BigInt(cfg.turnTimeoutSeconds) * 1000n, rt.blockMs);
    if (live.endBlock - block < turnBlocks) throw new ChannelSpentError('window too short for another turn');
    const { channel } = await rt.channel(live.id);
    const snapshot = channel?.state === 'Open' ? channel : { snapshotCap: null, currentCap: null, maxDuration: 0n };
    if (live.session.aggregateGn() + worstGn > cc.settleableAllowance(snapshot))
      throw new ChannelSpentError('the calibrated allowance cannot settle another worst-case turn');
    const committed = cc.forceSettlePayable(
      rt.basePerTurn,
      live.session.turnsVerified(),
      live.session.aggregateGn(),
      live.pricePerGn,
    );
    const worst = cc.forceSettlePayable(rt.basePerTurn, 1, worstGn, live.pricePerGn);
    if (cfg.escrow - committed < worst) throw new ChannelSpentError('the escrow cannot fund another turn');
    return live;
  }

  /** `force_open` naming the miner, journaled like the SDK's opens, then the wait for the miner's `force_ack`. */
  private async buy(worstGn: bigint): Promise<Live> {
    const { cc, cfg, rt } = this;
    const open = cc.unresolvedSpends(cfg.journal.state());
    if (open.length > 0) throw new cc.SpendingFrozenError(open.map((e) => e.txHash));
    const identity = cfg.modelIdentity;
    this.onStep?.('verify');
    await rt.assertModelIdentity(identity);
    const admitted = await rt.assertMinerAdmitted(cfg.miner);
    let capacity = await rt.capacity(cfg.miner);
    for (let i = 0; capacity && !capacity.fits; i++) {
      if (capacity.reason === 'no_cap' || i >= cfg.turnTimeoutSeconds)
        throw new Error(`miner capacity still ${String(capacity.reason)} at finality`);
      await this.pause();
      capacity = await rt.capacity(cfg.miner);
    }
    const rate = capacity ? minB(capacity.rate, capacity.cap) : admitted;
    if (rate * this.windowBlocks < worstGn)
      throw new cc.CalibratedAllowanceError(cfg.miner, rate, this.windowBlocks, rate * this.windowBlocks, worstGn);
    // The miner proves itself before anything is paid: its enclave signs a fresh challenge for this identity
    const before = await rt.infoProof(cfg.enclaveKey, identity);
    if (!cc.sameSessionAccount(before.minerAddress, cfg.miner)) throw new Error('info proof is for another miner');

    const seed = crypto.getRandomValues(new Uint8Array(32));
    const key = cc.SessionKey.fromSeed(seed);
    const nonce = randomNonce();
    const id = cc.channelIdV1(rt.genesisHash, cfg.payerKey, cfg.minerKey, nonce);
    const channel = hex(id);
    let record: ChannelRecord = {
      channel,
      miner: cfg.miner,
      sessionSeed: hex(seed),
      state: 'opening',
      escrow: cfg.escrow.toString(),
      maxTurns: cfg.maxTurns,
      turns: 0,
    };
    await cfg.journal.putChannel(record);
    const chain = new cc.ComputeChannelChainClient({
      submit: async (pallet: string, method: string, args: unknown[]) => {
        if (pallet !== 'computeChannel' || method !== 'forceOpen')
          throw new Error(`${pallet}.${method} is not the open`);
        // forceOpen(miner, modelHash, measuredRoot, decodePolicyHash, precision, agentKey, sla, escrow, nonce)
        if (String(args[7]) !== cfg.escrow.toString()) throw new Error('the open moves another amount');
        const prepared = await cfg.submitter.prepare(pallet, method, args);
        await cfg.journal.reserve(
          {
            kind: 'open',
            genesis: cfg.journal.genesis,
            owner: cfg.journal.owner,
            signer: prepared.signer,
            channel,
            accountNonce: prepared.accountNonce.toString(),
            amount: cfg.escrow.toString(),
            txHash: prepared.txHash,
            eraBirth: prepared.eraBirth.toString(),
            eraPeriod: prepared.eraPeriod.toString(),
          },
          cfg.escrow,
        );
        let result;
        try {
          result = await prepared.send();
        } catch (e) {
          const definite =
            e instanceof cfg.sdk.FinalizedTransactionError || e instanceof cfg.sdk.CircuitBreakerTrippedError;
          await cfg.journal.resolve(
            prepared.txHash,
            definite ? 'failed' : 'ambiguous',
            e instanceof Error ? e.message : String(e),
          );
          throw e;
        }
        const ok = result.events.some(
          (ev) =>
            ev.section === 'computeChannel' &&
            ev.method === 'ForceOpenRequested' &&
            String(ev.data.channelId).toLowerCase() === channel &&
            String(ev.data.escrow) === cfg.escrow.toString(),
        );
        await cfg.journal.resolve(
          prepared.txHash,
          ok ? 'succeeded' : 'failed',
          ok ? undefined : 'no ForceOpenRequested',
        );
        return result;
      },
    });
    this.onStep?.('deposit');
    const requested = await chain.forceOpen({
      miner: cfg.miner,
      modelHash: identity.modelHash,
      measuredRoot: identity.measuredRoot,
      decodePolicyHash: identity.decodePolicyHash,
      precision: identity.precision,
      agentKey: key.publicKey,
      maxTurns: cfg.maxTurns,
      maxDuration: this.windowBlocks,
      reattestEvery: 1,
      escrow: cfg.escrow,
      nonce,
    });
    if (!sameBytes(requested.channelId, id)) throw new Error('the force open created another channel');
    record = { ...record, note: `waiting for the miner's ack until block ${requested.ackDeadline.toString()}` };
    await cfg.journal.putChannel(record);

    // The miner's worker acks finalized ForceOpenRequested events; a request it does not take stays PendingAck
    this.onStep?.('ack');
    const until = Date.now() + ACK_WAIT_MS;
    let opened;
    for (;;) {
      const snap = await rt.channel(id);
      opened = snap.channel;
      if (opened?.state === 'Open') break;
      if ((opened && opened.state !== 'PendingAck') || Date.now() > until || snap.block > requested.ackDeadline) {
        await cfg.journal.putChannel({ ...record, state: 'orphaned', note: 'not acked by the miner' });
        throw new MinerNoAckError();
      }
      await new Promise((r) => setTimeout(r, cfg.pauseMs ?? ACK_POLL_MS));
    }
    try {
      if (
        !cc.sameSessionAccount(opened.miner, cfg.miner) ||
        !sameBytes(opened.agentKey, key.publicKey) ||
        !sameBytes(opened.modelHash, identity.modelHash) ||
        !sameBytes(opened.measuredRoot, identity.measuredRoot) ||
        !sameBytes(opened.decodePolicyHash, identity.decodePolicyHash) ||
        opened.precision !== identity.precision ||
        opened.escrow !== cfg.escrow
      )
        throw new Error('the acked channel does not match the force open');
      // The rate may have changed before the ack: the pinned snapshot decides what can settle
      if (cc.settleableAllowance(opened) < worstGn)
        throw new cc.CalibratedAllowanceError(
          cfg.miner,
          rate,
          opened.maxDuration,
          cc.settleableAllowance(opened),
          worstGn,
        );
      // The market price may have moved before the open: the price the chain pinned decides what a turn costs
      if (cc.forceSettlePayable(rt.basePerTurn, 1, worstGn, opened.pricePerGn) > cfg.escrow)
        throw new Error('at the pinned price one worst-case turn exceeds the channel escrow');
      this.onStep?.('connect');
      // The key the miner bound: its enclave must prove it for this identity before the first turn
      const info: Info = await rt.infoProof(opened.enclaveKey, identity);
      if (!cc.sameSessionAccount(info.minerAddress, cfg.miner)) throw new Error('info proof is for another miner');
      const endBlock = opened.openedAt + opened.maxDuration;
      record = { ...record, state: 'open', endBlock: endBlock.toString(), note: undefined };
      await cfg.journal.putChannel(record);
      // What rt.connect does, with a longer limit for the open (SESSION_OPEN_WAIT_MS)
      const signed = await cc.channelSessionAuth(
        cfg.endpoint,
        id,
        key,
        info,
        undefined,
        AbortSignal.timeout(SESSION_AUTH_WAIT_MS),
      );
      await cc.notifyMinerOpen(
        cfg.endpoint,
        id,
        key.publicKey,
        {},
        AbortSignal.timeout(SESSION_OPEN_WAIT_MS),
        signed,
        undefined,
        { waitMs: SESSION_OPEN_WAIT_MS, intervalMs: cc.NOTIFY_OPEN_FINALITY_WAIT.intervalMs },
      );
      const transport = new cc.HttpSessionTransport(cfg.endpoint, cfg.turnTimeoutSeconds * 1000, {
        requestHeaders: signed,
        onFrame: (f) => this.frame(f),
      });
      transport.bind(id);
      const session = cc.ChannelSession.fromOpenChannel(
        {
          chain,
          transport,
          enclaveKey: opened.enclaveKey,
          agentKey: key,
          measuredRoot: identity.measuredRoot,
          modelIdentity: identity,
          maxUnackedGn: info.maxUnackedGn,
          basePerTurn: rt.basePerTurn,
        },
        {
          channelId: id,
          decodePolicyHash: identity.decodePolicyHash,
          escrow: cfg.escrow,
          pricePerGn: opened.pricePerGn,
        },
      );
      return { id, key, session, record, endBlock, signed, pricePerGn: opened.pricePerGn };
    } catch (e) {
      await cfg.journal.putChannel({
        ...record,
        state: 'orphaned',
        note: `unusable after the ack: ${e instanceof Error ? e.message : String(e)}`,
      });
      throw e;
    }
  }

  /** Whether the pallet's calibrated allowance covers the verified work, waiting up to a turn timeout. */
  private async settleAllowed(live: Live): Promise<boolean> {
    const gn = live.session.aggregateGn();
    for (let i = 0; i <= this.cfg.turnTimeoutSeconds; i++) {
      const { block, channel } = await this.rt.channel(live.id);
      if (channel?.state !== 'Open' || block > channel.openedAt + channel.maxDuration) return false;
      const cap =
        channel.snapshotCap === null || channel.currentCap === null
          ? 0n
          : minB(channel.snapshotCap, channel.currentCap);
      if (gn > 0n && (cap <= 0n || gn > cap * channel.maxDuration)) return false;
      const elapsed = block > channel.authoredOpenedAt ? block - channel.authoredOpenedAt : 1n;
      if (gn <= cap * minB(elapsed, channel.maxDuration)) return true;
      await this.pause();
    }
    return false;
  }

  /** Wait for the close at finality, at most `seconds` and never past the channel's window. */
  private async closedWithin(live: Live, seconds: number): Promise<boolean> {
    const left = Number(((live.endBlock - (await this.rt.finalizedBlock())) * this.rt.blockMs) / 1000n);
    const limit = Math.max(0, Math.min(seconds, left));
    for (let i = 0; i <= limit; i++) {
      if ((await this.rt.channel(live.id)).channel?.state === 'Closed') return true;
      await this.pause();
    }
    return false;
  }

  /** Settle cooperatively (the miner submits `settle`), then release the journal. Signs nothing. */
  async close(): Promise<ForceCloseReport> {
    this.closed = true;
    await this.queue;
    const { cfg } = this;
    try {
      const live = this.live;
      this.live = undefined;
      if (live) await this.retire(live);
      await this.resolveOpens();
      const state = cfg.journal.state();
      return {
        debited: BigInt(state.debited),
        unresolved: this.cc.unresolvedSpends(state).map((e) => e.txHash),
        channels: state.channels,
      };
    } finally {
      await cfg.journal.release();
    }
  }

  /**
   * An open whose outcome is unknown (its send timed out) is settled from the chain: the channel exists, so it landed.
   * The SDK's reconcileSpendJournal looks for ChannelOpened, which a force open does not emit, so it is not used.
   */
  private async resolveOpens(): Promise<void> {
    for (const e of this.cc.unresolvedSpends(this.cfg.journal.state())) {
      try {
        const { channel } = await this.rt.channel(fromHex(e.channel));
        if (channel) await this.cfg.journal.resolve(e.txHash, 'succeeded', 'the channel exists at finality');
      } catch {
        // Unreadable now: left unresolved (shown as not settled)
      }
    }
  }

  private async retire(live: Live): Promise<void> {
    const { cfg } = this;
    const note = await this.settle(live);
    await cfg.journal.putChannel(
      note === undefined ? { ...live.record, state: 'closed' } : { ...live.record, state: 'orphaned', note },
    );
  }

  /** Settle cooperatively; undefined when the channel closed, otherwise why it is left for the timeout refund. */
  private async settle(live: Live): Promise<string | undefined> {
    const { cfg, cc } = this;
    if (live.session.turnsVerified() === 0) return 'no verified turn; left for the timeout refund';
    if (live.noCooperative) return `${live.noCooperative}; left for the timeout refund`;
    await cfg.journal.putChannel({ ...live.record, state: 'closing' });
    try {
      if (!(await this.settleAllowed(live)))
        return 'the calibrated allowance cannot cover the verified work; left for the timeout refund';
      await live.session.closeCooperative(async (claim: Claim) => {
        let handoff: unknown;
        try {
          // What rt.closeCooperative does, with the headers of this page's own connection
          if (
            !(await cc.notifyMinerClose(
              cfg.endpoint,
              claim,
              {},
              AbortSignal.timeout(SESSION_CLOSE_WAIT_MS),
              live.signed,
            ))
          )
            throw new Error('miner has no cooperative chain submitter');
        } catch (e) {
          // A refusal is final; a timeout is not, since the miner answers only after it settled
          if (!outcomeUnknown(e)) throw e;
          handoff = e;
        }
        if (!(await this.closedWithin(live, handoff ? HANDOFF_WAIT_SECONDS : cfg.turnTimeoutSeconds)))
          throw new Error("the miner's settlement did not finalize");
        return {
          channelId: claim.channelId,
          minerPaid: claim.payable,
          burned: 0n,
          aggregateGn: claim.aggregateGn,
          cooperative: true,
          txHash: '',
        };
      });
      return undefined;
    } catch (e) {
      return `cooperative close outcome unknown (${e instanceof Error ? e.message : String(e)})`;
    }
  }
}
