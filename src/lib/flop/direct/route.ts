// Which listed miner a new channel goes to (docs/architecture.md, "Choosing the miner for a channel").
// Phase 1 (only Omakase's miners are listed): automatic routing takes the miner with the most free seats, then the
// larger model, then list order. The user can also pick one miner. Pure, so it is tested alone.
// A seat is one channel's capacity reservation: `free / rate` from the chain (SDK readMinerCapacity). The chain may
// not count every channel, so seats are a guide, shown as such.
import type { ListedMiner } from './miners';

/** What automatic routing and the picker need to know about one miner. */
export interface MinerLoad {
  /** Seats a new channel can still take now. */
  seatsFree: number;
  /** Seats in total (`cap / rate`). 0 when the miner has no live cap. */
  seatsTotal: number;
  /** Why a new channel cannot go there now; undefined when it can. */
  blocked?: 'full' | 'no_cap' | 'unreachable';
}

/** 'auto' or a listed miner's id. */
export type MinerChoice = 'auto' | (string & {});

/** The part of the SDK's MinerCapacity this module reads. */
export interface CapacityReading {
  cap: bigint;
  rate: bigint;
  free: bigint;
  fits: boolean;
  reason?: string;
}

/** Seats from a capacity reading. A miner whose rate is unset reserves its whole cap, so it has one seat. */
export function loadOf(c: CapacityReading): MinerLoad {
  if (c.cap <= 0n || c.reason === 'no_cap') return { seatsFree: 0, seatsTotal: 0, blocked: 'no_cap' };
  const rate = c.rate > 0n ? c.rate : c.cap;
  const total = Number(c.cap / rate);
  const free = c.fits ? Number(c.free / rate) : 0;
  return { seatsFree: Math.max(0, Math.min(free, total)), seatsTotal: total, ...(c.fits ? {} : { blocked: 'full' }) };
}

/**
 * Miners a new channel may go to, best first: not blocked, then more free seats, then the larger model, then list
 * order. `avoid` holds miners that just failed for this user (they are tried last, never dropped, so a lone miner
 * can still be retried by hand).
 */
export function rankMiners(
  miners: readonly ListedMiner[],
  loads: ReadonlyMap<string, MinerLoad>,
  avoid: ReadonlySet<string> = new Set(),
  /** Model size per miner (billions of parameters), from the models the miners serve now */
  sizes: ReadonlyMap<string, number> = new Map(),
): ListedMiner[] {
  const order = new Map(miners.map((m, i) => [m.id, i]));
  const score = (m: ListedMiner) => {
    const l = loads.get(m.id);
    return {
      open: l !== undefined && l.blocked === undefined && l.seatsFree > 0 ? 1 : 0,
      fresh: avoid.has(m.id) ? 0 : 1,
      seats: l?.seatsFree ?? 0,
      size: sizes.get(m.id) ?? 0,
      index: order.get(m.id) ?? 0,
    };
  };
  return [...miners].sort((a, b) => {
    const x = score(a);
    const y = score(b);
    return y.open - x.open || y.fresh - x.fresh || y.seats - x.seats || y.size - x.size || x.index - y.index;
  });
}

/**
 * The miner for the next channel, or why there is none. A picked miner is used only if it can take a channel;
 * automatic routing takes the best open one.
 */
export function chooseMiner(
  choice: MinerChoice,
  miners: readonly ListedMiner[],
  loads: ReadonlyMap<string, MinerLoad>,
  avoid: ReadonlySet<string> = new Set(),
  sizes: ReadonlyMap<string, number> = new Map(),
): { miner: ListedMiner } | { busy: 'all' | 'picked'; miner?: ListedMiner } {
  const open = (m: ListedMiner) => {
    const l = loads.get(m.id);
    return l !== undefined && l.blocked === undefined && l.seatsFree > 0;
  };
  if (choice !== 'auto') {
    const picked = miners.find((m) => m.id === choice);
    if (!picked) return { busy: 'picked' };
    return open(picked) ? { miner: picked } : { busy: 'picked', miner: picked };
  }
  const best = rankMiners(miners, loads, avoid, sizes).find(open);
  return best ? { miner: best } : { busy: 'all' };
}
