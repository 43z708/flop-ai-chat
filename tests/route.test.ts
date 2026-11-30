import { describe, expect, it } from 'vitest';
import type { ListedMiner } from '../src/lib/flop/direct/miners';
import { NETWORKS } from '../src/lib/flop/network';
import { chooseMiner, loadOf, rankMiners, type MinerLoad } from '../src/lib/flop/direct/route';

// A fixture: the devnet profile's miner (the active network may list none yet)
const base = NETWORKS.devnet.miners[0]!;
// Model sizes come from the models the miners serve now (pool.ts reads them), not from the list
const SIZES = new Map<string, number>();
const miner = (id: string, paramsBillion: number): ListedMiner => {
  SIZES.set(id, paramsBillion);
  return { ...base, id };
};
const rank = (...a: [ListedMiner[], ReadonlyMap<string, MinerLoad>, ReadonlySet<string>?]) =>
  rankMiners(a[0], a[1], a[2], SIZES);
const choose = (
  ...a: [Parameters<typeof chooseMiner>[0], ListedMiner[], ReadonlyMap<string, MinerLoad>, ReadonlySet<string>?]
) => chooseMiner(a[0], a[1], a[2], a[3], SIZES);
const open = (seatsFree: number, seatsTotal = 8): MinerLoad => ({ seatsFree, seatsTotal });

describe('loadOf', () => {
  it('counts seats as free / rate and total as cap / rate', () => {
    expect(loadOf({ cap: 495_922n, rate: 61_990n, free: 3n * 61_990n + 5n, fits: true })).toEqual({
      seatsFree: 3,
      seatsTotal: 8,
    });
  });
  it('marks a miner whose next channel does not fit as full', () => {
    expect(loadOf({ cap: 100n, rate: 50n, free: 10n, fits: false })).toEqual({
      seatsFree: 0,
      seatsTotal: 2,
      blocked: 'full',
    });
  });
  it('gives a miner with no rate one seat (its channel reserves the whole cap)', () => {
    expect(loadOf({ cap: 100n, rate: 0n, free: 100n, fits: true })).toEqual({ seatsFree: 1, seatsTotal: 1 });
  });
  it('blocks a miner with no live cap', () => {
    expect(loadOf({ cap: 0n, rate: 0n, free: 0n, fits: false, reason: 'no_cap' }).blocked).toBe('no_cap');
  });
});

describe('rankMiners', () => {
  const a = miner('a', 8);
  const b = miner('b', 27);
  const c = miner('c', 27);
  it('puts more free seats first, then the larger model, then list order', () => {
    const loads = new Map([
      ['a', open(5)],
      ['b', open(3)],
      ['c', open(3)],
    ]);
    expect(rank([a, b, c], loads).map((m) => m.id)).toEqual(['a', 'b', 'c']);
    loads.set('a', open(3));
    expect(rank([a, b, c], loads).map((m) => m.id)).toEqual(['b', 'c', 'a']);
  });
  it('puts blocked, unread and recently failed miners last', () => {
    const loads = new Map<string, MinerLoad>([
      ['a', open(1)],
      ['b', { seatsFree: 0, seatsTotal: 8, blocked: 'full' }],
    ]);
    expect(rank([b, c, a], loads).map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect(
      rank(
        [a, b],
        new Map([
          ['a', open(5)],
          ['b', open(1)],
        ]),
        new Set(['a']),
      ).map((m) => m.id),
    ).toEqual(['b', 'a']);
  });
});

describe('chooseMiner', () => {
  const a = miner('a', 8);
  const b = miner('b', 27);
  it('routes automatically to the best open miner', () => {
    const r = choose(
      'auto',
      [a, b],
      new Map([
        ['a', open(2)],
        ['b', open(2)],
      ]),
    );
    expect('miner' in r && r.miner?.id).toBe('b');
  });
  it('says busy when no miner has a seat', () => {
    expect(choose('auto', [a], new Map([['a', open(0)]]))).toEqual({ busy: 'all' });
  });
  it('uses a picked miner only while it has a seat', () => {
    const loads = new Map([
      ['a', open(0)],
      ['b', open(4)],
    ]);
    expect(choose('b', [a, b], loads)).toEqual({ miner: b });
    expect(choose('a', [a, b], loads)).toEqual({ busy: 'picked', miner: a });
    expect(choose('gone', [a, b], loads)).toEqual({ busy: 'picked' });
  });
  it('still uses a recently failed miner when it is the only open one', () => {
    const r = choose(
      'auto',
      [a, b],
      new Map([
        ['a', open(1)],
        ['b', open(0)],
      ]),
      new Set(['a']),
    );
    expect(r).toEqual({ miner: a });
  });
});
