// The worst-case tariff of one turn, checked before every turn (force.ts), and the escrow of a force open.
// The pallet charges `BasePerTurn` plus the channel's price per G_n (pinned at the open from the model's market price on
// a runtime with per-channel prices, 1 planck otherwise; SDK 0.10.0 channel-price.js), and G_n is the model's `gflopsPerToken` times the tokens
// read and written (docs/flop/direct-session.md). Prompt tokens are bounded by the envelope's bytes and by the miner's
// context length. Pure, so the bound is tested alone.

export interface TurnCostInput {
  basePerTurn: bigint;
  /** Planck per G_n: the model's market price a channel opened now would pin (1 on devnet's runtime 1014034). */
  pricePerGn: bigint;
  gflopsPerToken: bigint;
  /** The miner's context length (prompt plus completion tokens). */
  contextTokens: number;
  /** Bytes of the encoded chat-turn envelope: one token is at least one byte. */
  envelopeBytes: number;
  maxTokens: number;
}

/** The most G_n one turn can meter: the model's `gflopsPerToken` times the most tokens read and written. */
export function worstCaseTurnGn(i: Omit<TurnCostInput, 'basePerTurn' | 'pricePerGn'>): bigint {
  if (!Number.isSafeInteger(i.maxTokens) || i.maxTokens <= 0) throw new Error('maxTokens must be a positive integer');
  if (!Number.isSafeInteger(i.contextTokens) || i.contextTokens <= 0) throw new Error('contextTokens must be positive');
  if (i.gflopsPerToken <= 0n) throw new Error('gflopsPerToken must be positive');
  const prompt = BigInt(Math.min(i.envelopeBytes, i.contextTokens));
  return i.gflopsPerToken * (prompt + BigInt(i.maxTokens));
}

/** The tariff of a turn of `gn` G_n at `pricePerGn` (the SDK's forceSettlePayable for one turn). */
export function turnTariff(basePerTurn: bigint, gn: bigint, pricePerGn: bigint): bigint {
  if (pricePerGn <= 0n) throw new Error('pricePerGn must be positive');
  return basePerTurn + pricePerGn * gn;
}

export function worstCaseTurnPlanck(i: TurnCostInput): bigint {
  return turnTariff(i.basePerTurn, worstCaseTurnGn(i), i.pricePerGn);
}

/** Escrow limits of a direct chat (planck). Cooperative settlement pays out the whole escrow (nothing comes back), so these are the most it can cost. */
export interface DirectCaps {
  /** The escrow of one channel: a force open locks it once, and there are no top-ups. */
  maxChannelPlanck: bigint;
  /** Most the page may lock over its life, across every channel. */
  budgetPlanck: bigint;
  /** The worst case of one turn at the miner's full context. */
  turnPlanck: bigint;
}

/**
 * Answers per channel (pool.ts closes it after them); the escrow covers this many worst-case turns. Not the SLA's turn
 * limit (1,024): nothing comes back at settlement, and at testnet's price (20 billion planck per G_n, read on
 * 2026-11-30) 1,024 turns locked 7.08 FLOP for one channel.
 */
export const CHANNEL_TURNS = 10n;
/** The worst-case tariff of the turns is raised by this much (%). */
export const ESCROW_MARGIN_PCT = 25n;
/** The page may open this many channels over its life (pool.ts closes one after 10 answers). */
export const BUDGET_CHANNELS = 20n;

/**
 * The escrow of a force open: the worst-case tariff of `turns` turns plus ESCROW_MARGIN_PCT, but at least the chain's
 * `MinForceOpenEscrowForFailedAck` (0.05 FLOP). Testnet's price puts 10 turns of Qwen3-14B a little above it (about 0.07 FLOP on 2026-11-30).
 * A force settle would pay only the verified turns' tariff, but the cooperative close pays out the whole escrow.
 */
export function forceEscrow(i: { turns: bigint; turnPlanck: bigint; floorPlanck: bigint }): bigint {
  if (i.turns <= 0n || i.turnPlanck <= 0n) throw new Error('turns and turnPlanck must be positive');
  if (i.floorPlanck < 0n) throw new Error('floorPlanck must not be negative');
  const tariff = (i.turns * i.turnPlanck * (100n + ESCROW_MARGIN_PCT) + 99n) / 100n;
  return tariff > i.floorPlanck ? tariff : i.floorPlanck;
}

/**
 * The caps follow the chain, not a fixed amount of FLOP: read the inputs at run time (`basePerTurn`,
 * the model's `gflopsPerToken` and market price, and `MinForceOpenEscrowForFailedAck`).
 */
export function directCaps(i: Omit<TurnCostInput, 'envelopeBytes'> & { forceFloorPlanck: bigint }): DirectCaps {
  const turn = worstCaseTurnPlanck({ ...i, envelopeBytes: i.contextTokens });
  const channel = forceEscrow({ turns: CHANNEL_TURNS, turnPlanck: turn, floorPlanck: i.forceFloorPlanck });
  return { turnPlanck: turn, maxChannelPlanck: channel, budgetPlanck: channel * BUDGET_CHANNELS };
}
