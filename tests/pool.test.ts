// The page's direct-chat engine (src/lib/flop/direct/pool.ts) with the chain and the SDK replaced: which miner a
// channel goes to, when a channel closes, that a message never waits for a settlement, and how a settlement the SDK
// gave up on is read from the chain.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DirectCloseReport } from '../src/lib/flop/direct/engine';
import type * as Miners from '../src/lib/flop/direct/miners';

const h = vi.hoisted(() => ({
  capacity: new Map<string, { cap: bigint; rate: bigint; free: bigint; fits: boolean }>(),
  opened: [] as Array<{ miner: string; spentBefore: bigint | undefined }>,
  /** The next turn finds its channel spent (force.ts ChannelSpentError: nothing was sent) */
  spent: false,
  /** The first turn finds its fresh channel spent */
  spentFresh: false,
  /** The account's free balance (planck) */
  balance: 10n ** 20n,
  closes: [] as Array<(r: DirectCloseReport) => void>,
  failTurn: false,
  failWith: 'miner down',
  chain: [] as Array<boolean | undefined>,
  /** The model each miner serves now (absent: its proof cannot be read) */
  models: new Map<string, { slug: string; size: number }>(),
  /** maxChannelPlanck of the current tariff */
  channelCap: 100n,
}));

vi.mock('../src/lib/flop/session', () => ({ isLive: () => true }));
vi.mock('../src/lib/flop/direct/engine', () => ({
  connectChain: () => Promise.resolve({ sdk: {}, api: { disconnect: () => Promise.resolve() } }),
  WINDOW_SECONDS: 1200,
  TURN_TIMEOUT_SECONDS: 300,
  freeBalanceOf: () => Promise.resolve(h.balance),
  tariffFor: () => ({ caps: { turnPlanck: 1n, maxChannelPlanck: h.channelCap, budgetPlanck: 1000n } }),
  readServedModel: (_link: unknown, m: { id: string }) => {
    const x = h.models.get(m.id);
    return x
      ? Promise.resolve({ identity: { requestedSlug: x.slug }, paramsBillion: x.size, gflopsPerToken: 17n })
      : Promise.reject(new Error('no proof'));
  },
  readCapacities: (_link: unknown, miners: Array<{ id: string }>) =>
    Promise.resolve(new Map(miners.filter((m) => h.capacity.has(m.id)).map((m) => [m.id, h.capacity.get(m.id)!]))),
  settledOnChain: () => Promise.resolve(h.chain.shift()),
  openDirectChat: async (o: { miner: { id: string }; model: { identity: unknown }; spentBefore?: bigint }) => {
    const { ChannelSpentError } = await import('../src/lib/flop/direct/force');
    h.opened.push({ miner: o.miner.id, spentBefore: o.spentBefore });
    const model = o.model;
    let turns = 0;
    return Promise.resolve({
      model,
      debited: () => 10n,
      turns: () => turns,
      turn: () => {
        if (h.spentFresh && turns === 0) return Promise.reject(new ChannelSpentError('allowance'));
        if (h.spent && turns > 0) {
          h.spent = false;
          return Promise.reject(new ChannelSpentError('window too short for another turn'));
        }
        if (h.failTurn) return Promise.reject(new Error(h.failWith));
        turns += 1;
        return Promise.resolve({ text: 'ok', finishReason: 'stop' });
      },
      close: () => new Promise<DirectCloseReport>((r) => h.closes.push(r)),
    });
  },
}));
vi.mock('../src/lib/flop/direct/miners', async (orig) => {
  const real = await orig<typeof Miners>();
  const { NETWORKS } = await import('../src/lib/flop/network');
  const base = NETWORKS.devnet.miners[0]!;
  return {
    ...real,
    LISTED_MINERS: [
      { ...base, id: 'small' },
      { ...base, id: 'large' },
    ],
  };
});

const { CHANNEL_MAX_AGE_MS, DirectPool, MinersBusyError, TURNS_PER_CHANNEL } =
  await import('../src/lib/flop/direct/pool');
const session = { address: '5owner' } as never;
const seats = (n: number) => ({ cap: 800n, rate: 100n, free: BigInt(n) * 100n, fits: n > 0 });
const say = (pool: Awaited<ReturnType<typeof DirectPool.connect>>, choice = 'auto') =>
  pool.turn([{ role: 'user', content: 'hi' }], { choice, maxTokens: 16 });

beforeEach(() => {
  h.spentFresh = false;
  h.capacity.clear();
  h.spent = false;
  h.balance = 10n ** 20n;
  h.opened.length = 0;
  h.closes.length = 0;
  h.failTurn = false;
  h.failWith = 'miner down';
  h.chain.length = 0;
  h.models.clear();
  h.channelCap = 100n;
  h.models.set('small', { slug: 'qwen/qwen3-8b', size: 8 });
  h.models.set('large', { slug: 'big/model-27b', size: 27 });
});

describe('DirectPool', () => {
  it('reads the model before every channel, answers with it, and reports a change once', async () => {
    h.capacity.set('small', seats(3));
    const changes: string[] = [];
    const holder: { pool?: Awaited<ReturnType<typeof DirectPool.connect>> } = {};
    const pool = await DirectPool.connect({
      session,
      onChange: () => {
        const c = holder.pool?.status().modelChange;
        if (c && !changes.includes(c.to)) changes.push(c.to);
      },
    });
    holder.pool = pool;
    await pool.caps();
    const first = await say(pool, 'small');
    expect(first.model).toBe('qwen/qwen3-8b');
    expect(pool.status().models).toMatchObject({ small: 'qwen/qwen3-8b' });
    pool.closeActive();
    // The miner switched its model between channels: no error, the next channel uses the new one
    h.models.set('small', { slug: 'qwen/qwen3-14b', size: 14 });
    const second = await say(pool, 'small');
    expect(second.model).toBe('qwen/qwen3-14b');
    expect(pool.status().modelChange).toMatchObject({ minerId: 'small', from: 'qwen/qwen3-8b', to: 'qwen/qwen3-14b' });
    expect(changes).toEqual(['qwen/qwen3-14b']);
    pool.dispose();
  });

  it('refuses to open, signing nothing, when a changed model would need higher caps than the ones on screen', async () => {
    h.capacity.set('small', seats(3));
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    h.channelCap = 500n;
    await expect(say(pool, 'small')).rejects.toMatchObject({ code: 'CAPS_CHANGED' });
    expect(h.opened).toHaveLength(0);
    // Still refused until the new caps are read for the screen; then the next send opens
    await expect(say(pool, 'small')).rejects.toMatchObject({ code: 'CAPS_CHANGED' });
    expect((await pool.caps()).maxChannelPlanck).toBe(500n);
    expect((await say(pool, 'small')).miner.id).toBe('small');
    pool.dispose();
  });

  it('closes a channel that cannot take the message and sends it on a new one', async () => {
    h.capacity.set('small', seats(3));
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    await say(pool, 'small');
    h.spent = true;
    expect((await say(pool, 'small')).text).toBe('ok');
    expect(h.opened).toHaveLength(2);
    expect(h.closes).toHaveLength(1);
    pool.dispose();
  });

  it('does not open a second channel when a fresh one cannot take the message', async () => {
    h.capacity.set('small', seats(3));
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    h.spentFresh = true;
    await expect(say(pool, 'small')).rejects.toMatchObject({ code: 'CHANNEL_SPENT' });
    expect(h.opened).toHaveLength(1);
    pool.dispose();
  });

  it('signs no open when the balance cannot fund the deposit and its fees', async () => {
    h.capacity.set('small', seats(3));
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    h.balance = 10n;
    await expect(say(pool, 'small')).rejects.toMatchObject({ code: 'FUNDS_SHORT' });
    expect(h.opened).toHaveLength(0);
    pool.dispose();
  });

  it('closes a channel before its window is too short for a turn, and opens the next', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      h.capacity.set('small', seats(3));
      const pool = await DirectPool.connect({ session, onChange: () => undefined });
      await pool.caps();
      await say(pool, 'small');
      vi.setSystemTime(Date.now() + CHANNEL_MAX_AGE_MS - 1000);
      await say(pool, 'small');
      expect(h.opened).toHaveLength(1);
      vi.setSystemTime(Date.now() + 2000);
      await say(pool, 'small');
      expect(h.opened).toHaveLength(2);
      expect(h.closes).toHaveLength(1);
      pool.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips a miner whose model cannot be read, without opening a channel to it', async () => {
    h.capacity.set('small', seats(3));
    h.capacity.set('large', seats(5));
    h.models.delete('large');
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    expect((await say(pool)).miner.id).toBe('small');
    await expect(say(pool, 'large')).rejects.toMatchObject({ which: 'picked' });
    expect(h.opened.map((o) => o.miner)).toEqual(['small']);
    pool.dispose();
  });

  it('shows a miner that gave no proof as unreachable, whatever seats the chain counts', async () => {
    h.capacity.set('small', seats(3));
    h.capacity.set('large', seats(5));
    h.models.delete('large');
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    const loads = await pool.loads();
    expect(loads.get('large')).toMatchObject({ seatsFree: 0, blocked: 'unreachable' });
    expect(loads.get('small')).toMatchObject({ seatsFree: 3 });
    pool.dispose();
  });

  it('routes to the most free seats, then the larger model', async () => {
    h.capacity.set('small', seats(3));
    h.capacity.set('large', seats(3));
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    expect((await say(pool)).miner.id).toBe('large');
    pool.dispose();
  });

  it('refuses at once, without opening, when no miner has a seat', async () => {
    h.capacity.set('small', seats(0));
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    await expect(say(pool)).rejects.toBeInstanceOf(MinersBusyError);
    await expect(say(pool, 'small')).rejects.toMatchObject({ which: 'picked' });
    expect(h.opened).toHaveLength(0);
  });

  it(`closes a channel after ${String(TURNS_PER_CHANNEL)} answers and opens the next without waiting for its settlement`, async () => {
    h.capacity.set('large', seats(5));
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    for (let i = 0; i < TURNS_PER_CHANNEL; i++) await say(pool);
    expect(h.closes).toHaveLength(1);
    expect(pool.status().settling).toBe(1);
    // The settlement is still running; the next message goes on a new channel, and the budget counts both
    await say(pool);
    expect(h.opened).toEqual([
      { miner: 'large', spentBefore: 0n },
      { miner: 'large', spentBefore: 10n },
    ]);
    pool.dispose();
  });

  it('closes the open channel when the user picks another miner', async () => {
    h.capacity.set('small', seats(5));
    h.capacity.set('large', seats(5));
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    await say(pool);
    await say(pool, 'small');
    expect(h.opened.map((o) => o.miner)).toEqual(['large', 'small']);
    expect(h.closes).toHaveLength(1);
    pool.dispose();
  });

  it('sends the next channel elsewhere after a miner fails its first answer', async () => {
    h.capacity.set('small', seats(1));
    h.capacity.set('large', seats(5));
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    h.failTurn = true;
    await expect(say(pool)).rejects.toThrow('miner down');
    h.failTurn = false;
    expect((await say(pool)).miner.id).toBe('small');
    pool.dispose();
  });

  it('keeps using the miner when the chain, not the miner, was too slow to sign', async () => {
    h.capacity.set('small', seats(1));
    h.capacity.set('large', seats(5));
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    h.failTurn = true;
    h.failWith = "the RPC node's finalized head is 30.7 s old (limit 16 s, a quarter of the 64-block spend era)";
    await expect(say(pool)).rejects.toThrow('30.7 s old');
    h.failTurn = false;
    expect((await say(pool)).miner.id).toBe('large');
    pool.dispose();
  });

  it('reads the chain for a settlement the SDK gave up on', async () => {
    vi.useFakeTimers();
    try {
      h.capacity.set('large', seats(5));
      let status = '';
      const pool = await DirectPool.connect({
        session,
        onChange: () => (status = pool.status().last?.status ?? ''),
      });
      await pool.caps();
      await say(pool);
      pool.closeActive();
      h.chain.push(false, true);
      h.closes[0]!({
        debited: 10n,
        unresolved: 0,
        orphaned: 1,
        channels: [{ id: '0x01', state: 'orphaned', turns: 1, endBlock: '100' }],
      });
      await vi.advanceTimersByTimeAsync(11_000);
      expect(status).toBe('settled');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows a channel with no answer as not settled (its escrow waits for the timeout refund)', async () => {
    h.capacity.set('large', seats(5));
    let status = '';
    const pool = await DirectPool.connect({ session, onChange: () => (status = pool.status().last?.status ?? '') });
    await pool.caps();
    h.failTurn = true;
    await expect(say(pool)).rejects.toThrow();
    h.closes[0]!({ debited: 10n, unresolved: 0, orphaned: 1, channels: [{ id: '0x02', state: 'orphaned', turns: 0 }] });
    await vi.waitFor(() => expect(status).toBe('unsettled'));
  });

  it('runs two messages sent at once one after the other, on one channel', async () => {
    h.capacity.set('large', seats(5));
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    await Promise.all([say(pool), say(pool)]);
    expect(h.opened).toHaveLength(1);
    pool.dispose();
  });

  it('opens nothing after dispose, even for a message already queued', async () => {
    h.capacity.set('large', seats(5));
    const pool = await DirectPool.connect({ session, onChange: () => undefined });
    await pool.caps();
    const queued = say(pool);
    pool.dispose();
    await expect(queued).rejects.toThrow('ended');
    expect(h.opened).toHaveLength(0);
  });

  it('counts what earlier engines on the page spent against the page budget', async () => {
    h.capacity.set('large', seats(5));
    const pool = await DirectPool.connect({ session, spentBefore: 40n, onChange: () => undefined });
    await pool.caps();
    await say(pool);
    expect(h.opened[0]?.spentBefore).toBe(40n);
    expect(pool.spent()).toBe(50n);
    pool.dispose();
  });
});
