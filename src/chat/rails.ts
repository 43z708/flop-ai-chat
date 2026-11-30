// The list of payment methods and which ones are usable now. The UI always shows both and renders the unusable one as not pressable.
// - allowance: FLOP gateway (broker) credits. Free on devnet; closed on a network whose credits the site has not checked yet
//   (network.ts `credits`; testnet since 2026-11-26).
// - wallet: a direct session with a listed miner, paid from the $FLOP in the user's account (the user's key signs the
//   channel opens; src/chat/wallet.ts, hooks/useWalletRail.ts; docs/architecture.md, "Direct sessions with a chosen miner").
import { NETWORK } from '../lib/flop/network';
import type { PaymentSource } from './payment';

export interface PaymentMethod {
  source: PaymentSource;
  available: boolean;
}

/** Display order. Paying a miner directly comes first and is the default (decided 2026-11-24) */
export const PAYMENT_METHODS: readonly PaymentMethod[] = [
  // Stays usable with no miner listed: its steps still get $FLOP from the faucet, and say that no miner is there yet
  { source: 'wallet', available: true },
  { source: 'allowance', available: NETWORK.credits },
];

/** The method to start with: the one picked last (prefs.ts) if it is usable, else the first usable one. */
export const startSource = (
  picked: PaymentSource | undefined,
  methods: readonly PaymentMethod[] = PAYMENT_METHODS,
): PaymentSource =>
  methods.find((m) => m.available && m.source === picked)?.source ??
  (methods.find((m) => m.available) ?? methods[0])?.source ??
  'wallet';
