// A direct channel opened with force_open (src/lib/flop/direct/force.ts), with the SDK and the chain replaced: one
// open, the wait for the miner's ack, the turns, the cooperative close, and what happens when the miner never acks.
import { describe, expect, it } from 'vitest';
import { GENESIS } from '../src/lib/flop/chain';
import { ChannelSpentError, ForceChannel, MinerNoAckError, SESSION_OPEN_WAIT_MS } from '../src/lib/flop/direct/force';
import { MemorySpendJournal } from '../src/lib/flop/direct/journal';

const PAYER = '5payer';
const MINER = '5miner';
const ID = new Uint8Array(32).fill(0xc1);
const ID_HEX = '0x' + 'c1'.repeat(32);
const ESCROW = 50_000_000_000_000_000n;
const fromHex = (h: string) => Uint8Array.from(h.slice(2).match(/../g) ?? [], (b) => parseInt(b, 16));
const identity = {
  requestedSlug: 'qwen/qwen3-14b',
  modelHash: new Uint8Array(32).fill(1),
  measuredRoot: new Uint8Array(32).fill(2),
  decodePolicyHash: new Uint8Array(32).fill(3),
  precision: 1,
};

class Named extends Error {}

/** A fake chain: the channel goes PendingAck → Open after `ackAfter` reads (never when undefined), then Closed. */
function fixture(o: { ackAfter?: number; endBlock?: bigint; failTurn?: boolean; pinnedPrice?: bigint } = {}) {
  const calls: string[] = [];
  let reads = 0;
  let state: 'none' | 'PendingAck' | 'Open' | 'Closed' = 'none';
  let turns = 0;
  const channel = () => ({
    state,
    miner: MINER,
    agentKey: new Uint8Array(32).fill(9),
    enclaveKey: new Uint8Array(32).fill(7),
    modelHash: identity.modelHash,
    measuredRoot: identity.measuredRoot,
    decodePolicyHash: identity.decodePolicyHash,
    precision: identity.precision,
    escrow: ESCROW,
    openedAt: 100n,
    maxDuration: (o.endBlock ?? 1000n) - 100n,
    pricePerGn: o.pinnedPrice ?? 1n,
    authoredOpenedAt: 100n,
    snapshotCap: 10n ** 9n,
    currentCap: 10n ** 9n,
  });
  const rt = {
    genesisHash: fromHex(GENESIS),
    blockMs: 1000n,
    basePerTurn: 1n,
    maxSettlementTurns: 1024,
    assertModelIdentity: () => Promise.resolve(),
    assertMinerAdmitted: () => Promise.resolve(10n ** 9n),
    capacity: () => Promise.resolve({ fits: true, rate: 10n ** 9n, cap: 10n ** 9n }),
    infoProof: () => Promise.resolve({ minerAddress: MINER, maxUnackedGn: 0n }),
    finalizedBlock: () => Promise.resolve(200n),
    modelPricePerGn: () => Promise.resolve(1n),
    channel: () => {
      reads += 1;
      if (state === 'PendingAck' && o.ackAfter !== undefined && reads > o.ackAfter) state = 'Open';
      // Without an ack, finality moves on past the ack deadline (block 800)
      const block = o.ackAfter === undefined ? 200n + BigInt(reads) * 200n : 200n;
      return Promise.resolve({ block, channel: state === 'none' ? null : channel() });
    },
  };
  /** The limits the open was given: how long it may take, and how long it retries a miner that cannot see the channel */
  const openLimits: { signal?: AbortSignal; waitMs?: number } = {};
  const session = {
    turnsVerified: () => turns,
    aggregateGn: () => BigInt(turns) * 100n,
    forceSettlement: () => ({ turns }),
    async chatTurn(
      _env: unknown,
      pre: (r: { gN: bigint }) => Promise<void>,
      persist: (r: { gN: bigint }) => Promise<void>,
    ) {
      const receipt = { gN: 100n };
      if (o.failTurn && turns > 0) throw new Error('stream cut');
      await pre(receipt);
      turns += 1;
      await persist(receipt);
      return receipt;
    },
    async closeCooperative(
      submit: (c: { channelId: Uint8Array; payable: bigint; aggregateGn: bigint }) => Promise<unknown>,
    ) {
      return submit({ channelId: ID, payable: ESCROW, aggregateGn: BigInt(turns) * 100n });
    },
  };
  const cc = {
    ready: () => Promise.resolve(),
    createLongSessionRuntime: () => Promise.resolve(rt),
    encodeChatTurnEnvelope: () => new Uint8Array(10),
    sessionTurnBodyBytes: (n: number) => n,
    MAX_SESSION_TURN_BODY_BYTES: 1_000_000,
    TurnTooLargeError: Named,
    TariffExceedsEscrowError: Named,
    MinerTurnRejectedError: Named,
    SpendingFrozenError: Named,
    CalibratedAllowanceError: Named,
    forceSettlePayable: (base: bigint, n: number, gn: bigint, price: bigint) => base * BigInt(n) + price * gn,
    settleableAllowance: () => 10n ** 12n,
    encodeJournalValue: (v: unknown) => JSON.stringify(v, (_k, x: unknown) => (typeof x === 'bigint' ? String(x) : x)),
    unresolvedSpends: (s: { entries: Array<{ status: string }> }) =>
      s.entries.filter((e) => e.status === 'pending' || e.status === 'ambiguous'),
    sameSessionAccount: (a: string, b: string) => a === b,
    NOTIFY_OPEN_FINALITY_WAIT: { waitMs: 60_000, intervalMs: 2_000 },
    channelSessionAuth: () => Promise.resolve(() => ({})),
    notifyMinerOpen: (...a: unknown[]) => {
      calls.push('connect');
      openLimits.signal = a[4] as AbortSignal;
      openLimits.waitMs = (a[7] as { waitMs: number }).waitMs;
      return Promise.resolve();
    },
    HttpSessionTransport: class {
      bind() {}
    },
    notifyMinerClose: () => {
      calls.push('close');
      state = 'Closed';
      return Promise.resolve(true);
    },
    SessionKey: { fromSeed: () => ({ publicKey: new Uint8Array(32).fill(9) }) },
    channelIdV1: () => ID,
    ChannelSession: { fromOpenChannel: () => session },
    ComputeChannelChainClient: class {
      constructor(private readonly sub: { submit(p: string, m: string, a: unknown[]): Promise<unknown> }) {}
      async forceOpen(p: { escrow: bigint }) {
        calls.push('forceOpen');
        await this.sub.submit('computeChannel', 'forceOpen', [MINER, 0, 0, 0, 1, 0, {}, p.escrow, 1n]);
        state = 'PendingAck';
        return { channelId: ID, ackDeadline: 800n, escrow: p.escrow };
      }
    },
  };
  const submitter = {
    payer: PAYER,
    waitsForFinality: true,
    prepare: () =>
      Promise.resolve({
        signer: PAYER,
        accountNonce: 0n,
        txHash: '0x' + 'ee'.repeat(32),
        eraBirth: 1n,
        eraPeriod: 64n,
        send: () =>
          Promise.resolve({
            events: [
              {
                section: 'computeChannel',
                method: 'ForceOpenRequested',
                data: { channelId: ID_HEX, escrow: String(ESCROW) },
              },
            ],
          }),
      }),
  };
  const journal = new MemorySpendJournal(GENESIS, PAYER);
  const sdk = { computeChannel: cc, FinalizedTransactionError: Named, CircuitBreakerTrippedError: Named };
  const open = () =>
    ForceChannel.open({
      sdk: sdk as never,
      api: {} as never,
      submitter: submitter as never,
      journal,
      miner: MINER,
      minerKey: new Uint8Array(32),
      payerKey: new Uint8Array(32),
      endpoint: 'https://miner.example',
      modelIdentity: identity as never,
      enclaveKey: new Uint8Array(32).fill(7),
      escrow: ESCROW,
      maxTurns: 1024,
      windowSeconds: 900,
      turnTimeoutSeconds: 300,
      pricePerGn: 1n,
      worstCaseTurnGn: () => 999n,
      pauseMs: 0,
    });
  const envelope = { version: 'v2', model: identity.requestedSlug, max_tokens: 16, messages: [] } as never;
  return { calls, journal, open, envelope, openLimits };
}

describe('ForceChannel', () => {
  it('force-opens once, waits for the ack, answers on the channel and settles it cooperatively', async () => {
    const f = fixture({ ackAfter: 2 });
    const ch = await f.open();
    expect(f.calls).toEqual([]);
    const first = await ch.turn(f.envelope, { requestId: 'a' });
    const second = await ch.turn(f.envelope, { requestId: 'b' });
    expect(first.channelId).toBe(ID_HEX);
    expect(second.channelId).toBe(ID_HEX);
    expect(f.calls).toEqual(['forceOpen', 'connect']);
    expect(BigInt(f.journal.state().debited)).toBe(ESCROW);
    const report = await ch.close();
    expect(f.calls).toEqual(['forceOpen', 'connect', 'close']);
    expect(report.debited).toBe(ESCROW);
    expect(report.unresolved).toEqual([]);
    expect(report.channels.map((c) => [c.state, c.turns])).toEqual([['closed', 2]]);
  });

  it('reports where the turn is: the four steps of the open on the first turn, then the answer steps on every turn', async () => {
    const f = fixture({ ackAfter: 1 });
    const ch = await f.open();
    const steps: string[] = [];
    await ch.turn(f.envelope, { requestId: 'a', onStep: (s) => steps.push(s) });
    expect(steps).toEqual(['verify', 'deposit', 'ack', 'connect', 'answer', 'check', 'record']);
    steps.length = 0;
    await ch.turn(f.envelope, { requestId: 'b', onStep: (s) => steps.push(s) });
    expect(steps).toEqual(['answer', 'check', 'record']);
    await ch.close();
  });

  it("gives the miner's /session/open more than the SDK's 60 s (its calibration check reads a network-wide map)", async () => {
    const f = fixture({ ackAfter: 0 });
    const ch = await f.open();
    await ch.turn(f.envelope, { requestId: 'a' });
    expect(f.openLimits.waitMs).toBe(SESSION_OPEN_WAIT_MS);
    expect(SESSION_OPEN_WAIT_MS).toBeGreaterThan(60_000);
    expect(f.openLimits.signal?.aborted).toBe(false);
    await ch.close();
  });

  it('does not use a channel whose pinned price makes one turn cost more than its escrow (the market moved)', async () => {
    const f = fixture({ ackAfter: 0, pinnedPrice: 10n ** 17n });
    const ch = await f.open();
    await expect(ch.turn(f.envelope, { requestId: 'a' })).rejects.toThrow('pinned price');
    expect(f.calls).toEqual(['forceOpen']);
    const report = await ch.close();
    expect(report.channels.map((c) => c.state)).toEqual(['orphaned']);
  });

  it('gives up when the miner does not ack by the deadline, and leaves the channel unsettled', async () => {
    const f = fixture();
    const ch = await f.open();
    await expect(ch.turn(f.envelope, { requestId: 'a' })).rejects.toBeInstanceOf(MinerNoAckError);
    const report = await ch.close();
    expect(report.channels.map((c) => c.state)).toEqual(['orphaned']);
    expect(f.calls).toEqual(['forceOpen']);
  });

  it('takes no turn when the window is too short for one, so the pool opens another channel', async () => {
    const f = fixture({ ackAfter: 0, endBlock: 400n });
    const ch = await f.open();
    await expect(ch.turn(f.envelope, { requestId: 'a' })).rejects.toBeInstanceOf(ChannelSpentError);
    await ch.close();
  });

  it('settles nothing for a channel with no answer (its escrow waits for the timeout refund)', async () => {
    const f = fixture({ ackAfter: 0, endBlock: 400n });
    const ch = await f.open();
    await ch.turn(f.envelope, { requestId: 'a' }).catch(() => undefined);
    const report = await ch.close();
    expect(f.calls).not.toContain('close');
    expect(report.channels.map((c) => c.state)).toEqual(['orphaned']);
  });

  it('does not co-sign the escrow after a failed turn: the channel takes no more turns and is left for the refund', async () => {
    const f = fixture({ ackAfter: 0, failTurn: true });
    const ch = await f.open();
    await ch.turn(f.envelope, { requestId: 'a' });
    await expect(ch.turn(f.envelope, { requestId: 'b' })).rejects.toThrow('stream cut');
    await expect(ch.turn(f.envelope, { requestId: 'c' })).rejects.toBeInstanceOf(ChannelSpentError);
    const report = await ch.close();
    expect(f.calls).not.toContain('close');
    expect(report.channels.map((c) => c.state)).toEqual(['orphaned']);
  });
});
