// What the screen knows about the last failed send, from facts it measured itself (nothing here is stored).
import type { SendFailure } from './payment';

/** What a re-read of the remaining credits says, compared with the amount before the send. */
export type CreditsCheck =
  /** Same amount as before the send */
  | { kind: 'same'; at: number }
  /** Less than before: the amount that went (a plain number of the same unit as the bar) */
  | { kind: 'less'; at: number; spent: number }
  /** Before or after could not be read, or the amount went up (nothing we can say) */
  | { kind: 'unknown'; at: number };

/**
 * Compare the remaining credits before the send with the amount read after the failure. Both must be known; an amount that
 * went up is not something this screen can explain, so it is 'unknown' (we never claim "not used" without a measurement).
 */
export function creditsCheck(before: number | undefined, after: number | undefined, at: number): CreditsCheck {
  if (before === undefined || after === undefined) return { kind: 'unknown', at };
  if (after === before) return { kind: 'same', at };
  if (after < before) return { kind: 'less', at, spent: before - after };
  return { kind: 'unknown', at };
}

/** The last failed send as the screen shows it: the failure, when, and what the credits looked like. Memory only. */
export interface FailureView {
  failure: SendFailure;
  at: number;
  credits: CreditsCheck;
  /** What was re-read: the gateway credits, or the wallet balance (paying a miner directly also pays network fees) */
  measured: 'credits' | 'balance';
  /** The text that was sent and failed */
  text: string;
  /** Whether it was put back into the input (it is not when something else was already typed there) */
  restored: boolean;
}

/** Recent results seen in this browser only (memory only): the last send FLOP refused, and the last answer that came back. */
export interface RecentResult {
  refusedAt: number | null;
  answeredAt: number | null;
}
