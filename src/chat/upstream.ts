// The current state on the FLOP side (shown before login and before receiving credits).
// Policy (docs/verification.md, docs/flop/endpoints.md 2026-11-16):
// - Rely only on the explicit answer of offer. /health does not match availability, so it is not used.
// - A timeout or network failure means "unknown", never "stopped". Stale answers revert to unknown.
// - offer is subject to the per-IP enroll rate limit (OpenAPI offer: 429 "Enrollment rate limit for this client IP").
//   Read it only when the screen that shows it asks, not periodically, and not for users who already received credits.
// - The model list (/v1/models) is anonymous and not rate-limited like enroll. It is read only once a screen that shows it has asked
//   (ensure({ models: true })), and its answer is set apart from offer's.
import type { LiveModel, OfferResult } from '../lib/flop/gateway';

/** Answers older than this are treated as "unknown" */
export const OFFER_STALE_MS = 5 * 60_000;
/** Interval during which "check again" cannot be pressed repeatedly */
export const RECHECK_COOLDOWN_MS = 30_000;

export type ToolsOffer = OfferResult | { kind: 'checking'; at?: number };

/** The models some miner serves now. unknown: could not be read (never taken to mean "none") */
export type LiveModels =
  { kind: 'checking' } | { kind: 'listed'; models: LiveModel[]; at: number } | { kind: 'unknown'; at: number };

export interface Upstream {
  tools: ToolsOffer;
  models: LiveModels;
  /** When the user presses it. Does not read within RECHECK_COOLDOWN_MS of the previous check */
  recheck: () => void;
  /** When a screen that shows it appears. Reads if not yet read or the answer is stale. models: that screen also shows the model list */
  ensure: (opts?: { models?: boolean }) => void;
  /** Time the last answer was received. The button counts the seconds until "check again" can be pressed by itself */
  lastAt?: number;
}

/** Revert stale answers (available, refused) to unknown. checking is left as is */
export function effectiveOffer(o: ToolsOffer, now: number): ToolsOffer {
  if (o.kind === 'checking' || o.kind === 'unknown') return o;
  return now - o.at > OFFER_STALE_MS ? { kind: 'unknown', at: o.at } : o;
}

/** Seconds until "check again" can be pressed (0 when it can be pressed) */
export function recheckWait(lastAt: number | undefined, now: number): number {
  return lastAt === undefined ? 0 : Math.max(0, Math.ceil((RECHECK_COOLDOWN_MS - (now - lastAt)) / 1_000));
}
