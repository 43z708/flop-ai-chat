// Miners a browser can reach for a direct session (docs/architecture.md, "Which miners are listed" and "Default miner
// and disclosure"). The list is the active network's (network.ts): a miner is listed only when its operator runs a browser
// endpoint that passes the check in docs/flop/direct-session.md ("Miners a browser can call").
// Facts and dates for each entry are in docs/flop/direct-session.md. The model is not listed: it is read at run time. Which miner a message goes to is decided by
// route.ts (automatic by default; the user can pick one). Phase 1 lists only Omakase's miners.
import { NETWORK, type ProfileMiner } from '../network';

/**
 * The model identity the miner's enclave signs (`/session/info-proof`). Not pinned here: the model a miner serves can
 * change at any time, so it is read from a fresh proof before every channel (engine.ts readServedModel), and the SDK
 * checks it against the chain's model registry and the proof again before paying.
 */
export interface ModelIdentity {
  requestedSlug: string;
  registryModel: string;
  registryVersion: string;
  /** 0x hex, 32 bytes. */
  modelHash: string;
  precision: number;
  decodePolicyHash: string;
  measuredRoot: string;
  backendModelName: string;
}

export type ListedMiner = ProfileMiner;

export const LISTED_MINERS: readonly ListedMiner[] = NETWORK.miners;

/**
 * The default choice: Omakase's miner (disclosed on screen; the author is involved in running it). Undefined while the
 * network lists no miner (testnet before its first miners): the direct-payment step then says so and opens nothing.
 */
export const DEFAULT_MINER: ListedMiner | undefined = LISTED_MINERS[0];

export const findMiner = (id: string): ListedMiner | undefined => LISTED_MINERS.find((m) => m.id === id);

/** A model as a miner serves it now: the identity its enclave signed, and what the chain's model registry says. */
export interface ServedModel {
  identity: ModelIdentity;
  /** `paramsBillion` in the registry (0 if absent). Automatic routing prefers larger models. */
  paramsBillion: number;
  /** `gflopsPerToken` in the registry: the tariff per token. */
  gflopsPerToken: bigint;
  /** Planck per G_n a channel opened now would pin (the model's market price; 1 on a runtime without channel prices). */
  pricePerGn: bigint;
  /** The enclave key (0x hex, 32 bytes) in the same proof: the miner must prove it before a channel is paid for. */
  enclaveKey: string;
}
