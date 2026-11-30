// Every direct channel is a force open (no miner-signed offer, acked by the miner): its escrow and the caps that
// follow from it.
import { describe, expect, it } from 'vitest';
import {
  BUDGET_CHANNELS,
  CHANNEL_TURNS,
  directCaps,
  forceEscrow,
  worstCaseTurnPlanck,
} from '../src/lib/flop/direct/cost';

// Devnet on 2026-11-24: MinForceOpenEscrowForFailedAck
const FLOOR = 50_000_000_000_000_000n;

describe('forceEscrow', () => {
  it("is the chain's floor when the turns' tariff is below it (as on devnet)", () => {
    // Qwen3-14B (30 GFLOP a token), 8192-token context: 10 worst-case turns are far below the floor
    const turn = worstCaseTurnPlanck({
      basePerTurn: 1n,
      pricePerGn: 1n,
      gflopsPerToken: 30n,
      contextTokens: 8192,
      envelopeBytes: 8192,
      maxTokens: 1024,
    });
    expect(forceEscrow({ turns: CHANNEL_TURNS, turnPlanck: turn, floorPlanck: FLOOR })).toBe(FLOOR);
  });

  it("is the turns' tariff plus 25 %, rounded up, when that is above the floor", () => {
    expect(forceEscrow({ turns: 4n, turnPlanck: 100n, floorPlanck: 0n })).toBe(500n);
    expect(forceEscrow({ turns: 3n, turnPlanck: 1n, floorPlanck: 0n })).toBe(4n);
  });

  it('refuses inputs with no escrow', () => {
    expect(() => forceEscrow({ turns: 0n, turnPlanck: 1n, floorPlanck: FLOOR })).toThrow();
    expect(() => forceEscrow({ turns: 1n, turnPlanck: 0n, floorPlanck: FLOOR })).toThrow();
    expect(() => forceEscrow({ turns: 1n, turnPlanck: 1n, floorPlanck: -1n })).toThrow();
  });
});

describe('directCaps with a force open', () => {
  const base = { basePerTurn: 1n, pricePerGn: 1n, gflopsPerToken: 17n, contextTokens: 8192, maxTokens: 1024 };

  it('lets one channel lock the floor and the page BUDGET_CHANNELS of them', () => {
    const c = directCaps({ ...base, forceFloorPlanck: FLOOR });
    expect(c.turnPlanck).toBe(1n + 17n * (8192n + 1024n));
    expect(c.maxChannelPlanck).toBe(FLOOR);
    expect(c.budgetPlanck).toBe(FLOOR * BUDGET_CHANNELS);
    // One FLOP for the whole page, about 1/20 of one bare open's floor before 2026-11-24 (1.15 FLOP)
    expect(c.budgetPlanck).toBe(10n ** 18n);
  });

  it('raises the escrow above the floor when the market price makes the turns cost more (testnet prices)', () => {
    const c = directCaps({ ...base, pricePerGn: 10n ** 12n, forceFloorPlanck: FLOOR });
    expect(c.turnPlanck).toBe(1n + 10n ** 12n * 17n * (8192n + 1024n));
    expect(c.maxChannelPlanck).toBe((c.turnPlanck * CHANNEL_TURNS * 125n + 99n) / 100n);
    expect(c.maxChannelPlanck).toBeGreaterThan(FLOOR);
  });

  it('locks about 0.07 FLOP, not 7, at the price testnet charged on 2026-11-30', () => {
    // Qwen3-14B, 20 billion planck per G_n: with 1,024 turns this was 7.077888 FLOP (a channel seen on chain)
    const c = directCaps({ ...base, pricePerGn: 20_000_000_000n, gflopsPerToken: 30n, forceFloorPlanck: FLOOR });
    expect(c.maxChannelPlanck).toBe(69_120_000_000_000_013n);
    expect((c.turnPlanck * 1024n * 125n) / 100n).toBe(7_077_888_000_000_001_280n);
  });

  it("follows the turns' tariff when the floor is lower", () => {
    const c = directCaps({ ...base, forceFloorPlanck: 0n });
    expect(c.maxChannelPlanck).toBe((c.turnPlanck * CHANNEL_TURNS * 125n + 99n) / 100n);
  });
});
