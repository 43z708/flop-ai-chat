// What the direct-session signer may sign (docs/architecture.md, "Direct sessions with a chosen miner", Keys).
// Only the one call a direct chat makes (force.ts): `force_open` to the chosen miner. It also holds the caps itself, so
// they hold even if the SDK misbehaves: each open's escrow and the total over the chat's life. Amounts count when
// signed, not when included, so a dropped transaction still uses up its share (the safe side). No top-up, refund,
// timeout or settlement is signed: the miner submits the cooperative settlement. Pure, so it is tested alone.

/** A decoded call, reduced to what the guard checks. Accounts and channel ids are lowercase 0x hex. */
export interface ChannelCall {
  section: string;
  method: string;
  /** The opens: `miner` (the offer opens: `offer.miner`). */
  miner?: string;
  /** The opens: the channel id it creates (`channel_id(genesis, agent, miner, nonce)`). Other calls: `channelId`. */
  channel?: string;
  /** The opens: `escrow`. */
  escrow?: bigint;
  /** `topUpEscrow`: `additional` (refused). */
  additional?: bigint;
}

export interface SignLimits {
  /** Lowercase 0x hex public key of the chosen miner. */
  miner: string;
  /** Largest escrow one channel may hold (planck). */
  maxChannel: bigint;
  /** Most the chat may lock over its life: every open (planck). */
  budget: bigint;
}

/** The only call signed: a force open naming the miner (the miner binds its enclave key with `force_ack`). */
const OPENS = new Set(['forceOpen']);

export class SpendGuard {
  private spent = 0n;
  /** Escrow signed per channel this guard let open (each is opened once). */
  private readonly channels = new Map<string, bigint>();

  constructor(private readonly limits: SignLimits) {}

  /** Why the call is refused, or null when it may be signed. Does not record anything. */
  refuse(call: ChannelCall): string | null {
    const l = this.limits;
    const name = `${call.section}.${call.method}`;
    if (call.section !== 'computeChannel') return `not a channel call: ${name}`;
    if (OPENS.has(call.method)) {
      if (call.miner?.toLowerCase() !== l.miner.toLowerCase()) return `${name} is for another miner`;
      if (!call.channel) return `${name} has no channel id`;
      if (this.channels.has(call.channel.toLowerCase())) return `${name} reopens a channel`;
      if (call.escrow === undefined || call.escrow <= 0n) return `${name} has no escrow`;
      if (call.escrow > l.maxChannel) return `${name} escrow is above the cap`;
      if (this.spent + call.escrow > l.budget) return `${name} would pass the chat's budget`;
      return null;
    }
    return `not allowed: ${name}`;
  }

  /** Count a call that was signed. Call only after `refuse` returned null for it. */
  record(call: ChannelCall): void {
    const channel = call.channel?.toLowerCase();
    if (!channel) return;
    const amount = OPENS.has(call.method) ? (call.escrow ?? 0n) : 0n;
    this.spent += amount;
    this.channels.set(channel, (this.channels.get(channel) ?? 0n) + amount);
  }

  /** Undo `record` for a call that ended up not signed (a wallet refused it). */
  release(call: ChannelCall): void {
    const channel = call.channel?.toLowerCase();
    if (!channel) return;
    const amount = OPENS.has(call.method) ? (call.escrow ?? 0n) : 0n;
    this.spent -= amount;
    const left = (this.channels.get(channel) ?? 0n) - amount;
    if (left > 0n) this.channels.set(channel, left);
    else this.channels.delete(channel);
  }
}

/** One-shot check without history (a fresh guard). */
export const refuseChannelCall = (call: ChannelCall, limits: SignLimits): string | null =>
  new SpendGuard(limits).refuse(call);
