// Direct sessions (src/lib/flop/direct/): what may be signed, how it is signed, the in-memory journal, the cost bound,
// and the miner list. The SDK and the chain are not involved; signing uses known vectors.
import { ed25519 } from '@noble/curves/ed25519.js';
import { blake2b } from '@noble/hashes/blake2.js';
import { afterEach, describe, expect, it } from 'vitest';
import { GENESIS } from '../src/lib/flop/chain';
import { worstCaseTurnPlanck } from '../src/lib/flop/direct/cost';
import { AccountLock, MemorySpendJournal } from '../src/lib/flop/direct/journal';
import { DEFAULT_MINER, findMiner, LISTED_MINERS } from '../src/lib/flop/direct/miners';
import { refuseChannelCall, SpendGuard, type ChannelCall } from '../src/lib/flop/direct/policy';
import { channelSigner, signingMessage, type SignerPayload } from '../src/lib/flop/direct/signer';
import { ss58Decode } from '../src/lib/flop/identity';
import { NETWORK, NETWORKS } from '../src/lib/flop/network';
import { identityFromSeed } from './helpers';

const hex = (s: string) => Uint8Array.from(s.replace(/^0x/, '').match(/../g) ?? [], (h) => parseInt(h, 16));
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const MINER = '0x' + 'ab'.repeat(32);
const CHANNEL = '0x' + 'c1'.repeat(32);
const LIMITS = { miner: MINER, maxChannel: 1000n, budget: 1500n };

describe('direct: what may be signed', () => {
  const open = (o: Partial<ChannelCall> = {}): ChannelCall => ({
    section: 'computeChannel',
    method: 'forceOpen',
    miner: MINER,
    channel: CHANNEL,
    escrow: 10n,
    ...o,
  });

  it('allows a force open to the chosen miner within the cap', () => {
    expect(refuseChannelCall(open(), LIMITS)).toBeNull();
    expect(refuseChannelCall(open({ escrow: 1000n }), LIMITS)).toBeNull();
    expect(refuseChannelCall(open({ miner: MINER.toUpperCase().replace('0X', '0x') }), LIMITS)).toBeNull();
  });

  it('refuses another miner, a missing or too large escrow, and a missing channel id', () => {
    expect(refuseChannelCall(open({ miner: '0x' + 'cd'.repeat(32) }), LIMITS)).toMatch(/another miner/);
    expect(refuseChannelCall(open({ miner: undefined }), LIMITS)).toMatch(/another miner/);
    expect(refuseChannelCall(open({ escrow: 1001n }), LIMITS)).toMatch(/above the cap/);
    expect(refuseChannelCall(open({ escrow: undefined }), LIMITS)).toMatch(/no escrow/);
    expect(refuseChannelCall(open({ escrow: 0n }), LIMITS)).toMatch(/no escrow/);
    expect(refuseChannelCall(open({ channel: undefined }), LIMITS)).toMatch(/no channel id/);
  });

  it('opens each channel once and holds the chat budget across opens', () => {
    const g = new SpendGuard(LIMITS);
    g.record(open({ escrow: 950n }));
    expect(g.refuse(open())).toMatch(/reopens/);
    const second = '0x' + 'c2'.repeat(32);
    expect(g.refuse(open({ channel: second, escrow: 551n }))).toMatch(/budget/);
    expect(g.refuse(open({ channel: second, escrow: 550n }))).toBeNull();
  });

  it('refuses every other call: the other opens, top-ups, refunds, settlements, transfers', () => {
    for (const [section, method] of [
      ['computeChannel', 'openChannel'],
      ['computeChannel', 'openChannelWithOffer'],
      ['computeChannel', 'openChannelWithProfiledOffer'],
      ['computeChannel', 'topUpEscrow'],
      ['computeChannel', 'expireForceOpen'],
      ['computeChannel', 'timeout'],
      ['computeChannel', 'forceSettle'],
      ['computeChannel', 'forceAck'],
      ['computeChannel', 'openDispute'],
      ['balances', 'transferKeepAlive'],
      ['system', 'remark'],
    ] as const) {
      expect(
        refuseChannelCall({ section, method, miner: MINER, channel: CHANNEL, escrow: 1n, additional: 1n }, LIMITS),
      ).not.toBeNull();
    }
  });
});

describe('direct: signing', () => {
  // RFC 8032 section 7.1, test 1.
  const seed = hex('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60');
  const id = identityFromSeed(seed);
  const ACCOUNT_ID = ('0x' + Array.from(id.publicKey, (b) => b.toString(16).padStart(2, '0')).join('')).toLowerCase();
  const payload = (o: Partial<SignerPayload> = {}): SignerPayload => ({
    address: id.address,
    genesisHash: GENESIS,
    method: '0x01',
    version: 4,
    ...o,
  });

  it('uses the RFC 8032 key (known public key)', () => {
    expect(toHex(id.publicKey)).toBe('d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a');
  });

  it('signs payloads up to 256 bytes as they are, and longer ones as their blake2b-256 digest', () => {
    const short = new Uint8Array(256).fill(1);
    expect(signingMessage(short)).toBe(short);
    // Known value: blake2b-256("abc").
    expect(toHex(blake2b(new TextEncoder().encode('abc'), { dkLen: 32 }))).toBe(
      'bddd813c634239723171ef3fee98579b94964e3bb1cb3e427262c8c068d52319',
    );
    const long = new Uint8Array(257).fill(1);
    expect(toHex(signingMessage(long))).toBe(toHex(blake2b(long, { dkLen: 32 })));
  });

  const make = (o: { live?: () => boolean; call?: ChannelCall; bytes?: Uint8Array } = {}) =>
    channelSigner({
      address: id.address,
      accountId: ACCOUNT_ID,
      tx: { mode: 'key', sign: (m) => Promise.resolve(id.sign(m)) },
      live: o.live ?? (() => true),
      codec: {
        decodeCall: () =>
          o.call ?? { section: 'computeChannel', method: 'forceOpen', miner: MINER, channel: CHANNEL, escrow: 1n },
        signingBytes: () => o.bytes ?? new Uint8Array([1, 2, 3]),
      },
      limits: LIMITS,
    });

  it('returns 0x00 (Ed25519) and a signature that verifies over the signing message', async () => {
    const bytes = new Uint8Array(300).fill(9);
    const s = make({ bytes });
    const { signature, id: n } = await s.account.signer.signPayload(payload());
    expect(n).toBe(1);
    expect(signature.slice(0, 4)).toBe('0x00');
    const sig = hex(signature.slice(4));
    expect(sig).toHaveLength(64);
    expect(ed25519.verify(sig, blake2b(bytes, { dkLen: 32 }), id.publicKey)).toBe(true);
    expect(s.signed).toEqual(['computeChannel.forceOpen']);
    // The same channel cannot be opened twice.
    await expect(s.account.signer.signPayload(payload())).rejects.toThrow(/reopens/);
  });

  it('refuses a payload with a tip', async () => {
    await expect(make().account.signer.signPayload(payload({ tip: '0x01' }))).rejects.toThrow(/tip/);
    await expect(make().account.signer.signPayload(payload({ tip: 0 }))).resolves.toBeDefined();
  });

  it('refuses after the login ends, on another chain, for another account, and for a refused call', async () => {
    await expect(make({ live: () => false }).account.signer.signPayload(payload())).rejects.toThrow(/login has ended/);
    await expect(make().account.signer.signPayload(payload({ genesisHash: '0x' + '00'.repeat(32) }))).rejects.toThrow(
      new RegExp(`not FLOP ${NETWORK.id}`),
    );
    const other = identityFromSeed(new Uint8Array(32).fill(3));
    await expect(make().account.signer.signPayload(payload({ address: other.address }))).rejects.toThrow(
      /another account/,
    );
    const s = make({ call: { section: 'computeChannel', method: 'timeout' } });
    await expect(s.account.signer.signPayload(payload())).rejects.toThrow(/not allowed/);
    expect(s.signed).toEqual([]);
  });

  it('does not hand out a signature when the login ended while signing', async () => {
    let live = true;
    const s = channelSigner({
      address: id.address,
      accountId: ACCOUNT_ID,
      tx: {
        mode: 'key',
        sign: (m) => {
          live = false;
          return Promise.resolve(id.sign(m));
        },
      },
      live: () => live,
      codec: {
        decodeCall: () => ({
          section: 'computeChannel',
          method: 'forceOpen',
          miner: MINER,
          channel: CHANNEL,
          escrow: 1n,
        }),
        signingBytes: () => new Uint8Array([1]),
      },
      limits: LIMITS,
    });
    await expect(s.account.signer.signPayload(payload())).rejects.toThrow(/login has ended/);
    expect(s.signed).toEqual([]);
  });

  describe('with a wallet', () => {
    const SR = `0x01${'ab'.repeat(64)}` as const;
    const wallet = (o: {
      sign?: (
        p: Readonly<Record<string, unknown>>,
      ) => Promise<{ id: number; signature: `0x${string}`; signedTransaction?: string }>;
      prepare?: () => Promise<void>;
    }) =>
      channelSigner({
        address: id.address,
        accountId: ACCOUNT_ID,
        tx: {
          mode: 'wallet',
          source: 'talisman',
          signPayload: o.sign ?? (() => Promise.resolve({ id: 7, signature: SR })),
          ensureMetadata: () => Promise.resolve(),
        },
        prepare: o.prepare,
        live: () => true,
        codec: {
          decodeCall: () => ({
            section: 'computeChannel',
            method: 'forceOpen',
            miner: MINER,
            channel: CHANNEL,
            escrow: 1n,
          }),
          signingBytes: () => {
            throw new Error('a wallet signs the payload itself');
          },
        },
        limits: LIMITS,
      });

    it("hands the wallet the payload that was checked, once the chain's metadata was offered, and returns its signature as is", async () => {
      const seen: unknown[] = [];
      const order: string[] = [];
      const s = wallet({
        prepare: () => {
          order.push('prepare');
          return Promise.resolve();
        },
        sign: (p) => {
          order.push('sign');
          seen.push(p);
          return Promise.resolve({ id: 7, signature: SR });
        },
      });
      const p = payload();
      const r = await s.account.signer.signPayload(p);
      expect(r).toEqual({ id: 1, signature: SR });
      expect(order).toEqual(['prepare', 'sign']);
      expect(seen[0]).toEqual(p);
      expect(Object.isFrozen(seen[0])).toBe(true);
    });

    it('frees the amount when the wallet refuses, so the same open can be tried again', async () => {
      let refuse = true;
      const s = wallet({
        sign: () => (refuse ? Promise.reject(new Error('Cancelled')) : Promise.resolve({ id: 1, signature: SR })),
      });
      await expect(s.account.signer.signPayload(payload())).rejects.toThrow(/Cancelled/);
      refuse = false;
      await expect(s.account.signer.signPayload(payload())).resolves.toMatchObject({ signature: SR });
      expect(s.signed).toEqual(['computeChannel.forceOpen']);
    });

    it('refuses a signature of another kind (ECDSA) and a transaction the wallet changed', async () => {
      const ecdsa = wallet({ sign: () => Promise.resolve({ id: 1, signature: `0x02${'cd'.repeat(65)}` }) });
      await expect(ecdsa.account.signer.signPayload(payload())).rejects.toThrow(/unexpected signature/);
      const changed = wallet({ sign: () => Promise.resolve({ id: 1, signature: SR, signedTransaction: '0x99' }) });
      await expect(changed.account.signer.signPayload(payload())).rejects.toThrow(/changed the transaction/);
      // Refused before it counted: the same open can be signed again within the caps
      await expect(changed.account.signer.signPayload(payload())).rejects.toThrow(/changed the transaction/);
      expect(changed.signed).toEqual([]);
    });
  });
});

describe('direct: in-memory spend journal', () => {
  const entry = (txHash: string, amount = '10') => ({
    kind: 'open' as const,
    genesis: GENESIS,
    owner: 'owner',
    signer: 'owner',
    channel: '0xc1',
    accountNonce: '0',
    amount,
    txHash,
    eraBirth: '1',
    eraPeriod: '64',
  });
  const journals: MemorySpendJournal[] = [];
  afterEach(async () => {
    for (const j of journals.splice(0)) await j.release();
  });
  const journal = async () => {
    const j = new MemorySpendJournal(GENESIS, 'owner');
    journals.push(j);
    await j.acquire();
    return j;
  };

  it('lets one journal per account spend at a time', async () => {
    const a = await journal();
    const b = new MemorySpendJournal(GENESIS, 'owner');
    await expect(b.acquire()).rejects.toMatchObject({ code: 'JOURNAL_LOCKED' });
    const other = new MemorySpendJournal(GENESIS, 'someone-else');
    await other.acquire();
    await other.release();
    await a.release();
    await b.acquire();
    await b.release();
  });

  it('lets the journals of one page share the account lock, and keeps other holders out', async () => {
    const lock = new AccountLock(GENESIS, 'owner');
    const a = new MemorySpendJournal(GENESIS, 'owner', lock);
    const b = new MemorySpendJournal(GENESIS, 'owner', lock);
    await a.acquire();
    await b.acquire();
    const outsider = new MemorySpendJournal(GENESIS, 'owner');
    await expect(outsider.acquire()).rejects.toMatchObject({ code: 'JOURNAL_LOCKED' });
    await a.release();
    await expect(outsider.acquire()).rejects.toMatchObject({ code: 'JOURNAL_LOCKED' });
    await b.release();
    await outsider.acquire();
    await outsider.release();
    expect(() => new MemorySpendJournal(GENESIS, 'someone-else', lock)).toThrow();
  });

  it('keeps at most 1024 finished requests', async () => {
    const j = await journal();
    const record = {
      channel: '0xc1',
      miner: 'm',
      sessionSeed: '00',
      state: 'open' as const,
      escrow: '1',
      maxTurns: 1,
      turns: 0,
    };
    for (let i = 0; i < 1030; i++) await j.commitTurn(record, `r${i}`, i);
    const ids = Object.keys(j.state().requests);
    expect(ids).toHaveLength(1024);
    expect(ids[0]).toBe('r6');
  });

  it('refuses use before acquire and after release', async () => {
    const j = new MemorySpendJournal(GENESIS, 'owner');
    expect(() => j.state()).toThrow(/not acquired/);
    await j.acquire();
    await j.release();
    expect(() => j.state()).toThrow(/not acquired/);
  });

  it('debits on reserve, freezes the next spend until the first resolves, and keeps the lifetime debit', async () => {
    const j = await journal();
    await j.reserve(entry('0x1'), 100n);
    expect(j.state().debited).toBe('10');
    await expect(j.reserve(entry('0x2'), 100n)).rejects.toMatchObject({ code: 'SPENDING_FROZEN' });
    await j.resolve('0x1', 'failed', 'dropped');
    await j.reserve(entry('0x2'), 100n);
    await j.resolve('0x2', 'succeeded');
    expect(j.state().debited).toBe('20');
    await j.clearTerminal();
    expect(j.state().entries).toEqual([]);
    expect(j.state().debited).toBe('20');
  });

  it('refuses a debit past the budget, a repeated transaction, another owner and a non-positive amount', async () => {
    const j = await journal();
    await expect(j.reserve(entry('0x1', '101'), 100n)).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' });
    await j.reserve(entry('0x1'), 100n);
    await j.resolve('0x1', 'succeeded');
    await expect(j.reserve(entry('0x1'), 100n)).rejects.toThrow(/already journaled/);
    await expect(j.reserve({ ...entry('0x3'), owner: 'other' }, 100n)).rejects.toThrow(/another genesis or owner/);
    await expect(j.reserve(entry('0x4', '0'), 100n)).rejects.toThrow(/positive/);
    await expect(j.resolve('0x1', 'failed')).rejects.toThrow(/already succeeded/);
    await j.resolve('0x1', 'succeeded');
  });

  it('keeps one record per channel and one result per request', async () => {
    const j = await journal();
    const record = {
      channel: '0xc1',
      miner: 'm',
      sessionSeed: '00',
      state: 'open' as const,
      escrow: '1',
      maxTurns: 1,
      turns: 0,
    };
    await j.putChannel(record);
    await j.putChannel({ ...record, turns: 1 });
    expect(j.state().channels).toHaveLength(1);
    await j.beginRequest('r1', '0xc1');
    await j.commitTurn({ ...record, turns: 2 }, 'r1', { ok: true });
    await expect(j.beginRequest('r1', '0xc1')).rejects.toThrow(/already done/);
    await j.beginRequest('r2', '0xc1');
    await j.dropRequest('r2');
    expect(Object.keys(j.state().requests)).toEqual(['r1']);
    await j.putChannel({ ...record, state: 'closed' });
    await j.clearTerminal();
    expect(j.state().channels).toEqual([]);
  });

  it('hands out copies, so callers cannot change the journal behind its back', async () => {
    const j = await journal();
    j.state().entries.push({ ...entry('0x9'), status: 'pending' });
    expect(j.state().entries).toEqual([]);
  });
});

describe('direct: worst-case turn cost', () => {
  const input = {
    basePerTurn: 1n,
    pricePerGn: 1n,
    gflopsPerToken: 17n,
    contextTokens: 8192,
    envelopeBytes: 100,
    maxTokens: 64,
  };

  it('is BasePerTurn plus gflopsPerToken times (prompt bound + max tokens)', () => {
    expect(worstCaseTurnPlanck(input)).toBe(1n + 17n * (100n + 64n));
  });

  it("charges the channel's price per G_n on top of BasePerTurn (SDK 0.10.0, runtime 1014035)", () => {
    expect(worstCaseTurnPlanck({ ...input, pricePerGn: 1_000n })).toBe(1n + 1_000n * 17n * (100n + 64n));
    expect(() => worstCaseTurnPlanck({ ...input, pricePerGn: 0n })).toThrow();
  });

  it('bounds the prompt by the context length', () => {
    expect(worstCaseTurnPlanck({ ...input, envelopeBytes: 50_000 })).toBe(1n + 17n * (8192n + 64n));
  });

  it('rejects inputs that would make a meaningless bound', () => {
    expect(() => worstCaseTurnPlanck({ ...input, maxTokens: 0 })).toThrow();
    expect(() => worstCaseTurnPlanck({ ...input, contextTokens: 0 })).toThrow();
    expect(() => worstCaseTurnPlanck({ ...input, gflopsPerToken: 0n })).toThrow();
  });
});

describe('direct: listed miners', () => {
  it('has a default, unique ids, and public keys that match the addresses (on every network profile)', () => {
    expect(DEFAULT_MINER).toBe(LISTED_MINERS[0]);
    const all = Object.values(NETWORKS).flatMap((n) => n.miners);
    for (const n of Object.values(NETWORKS)) expect(new Set(n.miners.map((m) => m.id)).size).toBe(n.miners.length);
    for (const m of all) {
      expect('0x' + toHex(ss58Decode(m.address))).toBe(m.publicKey);
      expect(m.endpoint).toMatch(/^https:\/\/[a-z0-9.-]+$/);
      if (LISTED_MINERS.includes(m)) expect(findMiner(m.id)).toBe(m);
      // No model is pinned: it is read from the miner's signed proof before every channel
      expect('model' in m).toBe(false);
    }
  });

  it('discloses that the author is involved in running the default miner', () => {
    expect(NETWORKS.devnet.miners[0]?.authorInvolved).toBe(true);
    if (DEFAULT_MINER) expect(DEFAULT_MINER.authorInvolved).toBe(true);
  });
});
